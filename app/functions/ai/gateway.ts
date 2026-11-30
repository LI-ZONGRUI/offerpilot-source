import { handleAgentConversation, handleDynamicAssessment } from '../../server/aiExperienceHandlers.ts'
import { handleInterviewTurn, handleResumeSuggestions } from '../../server/handlers.ts'
import { isOfficialDeepSeekBaseUrl, makeMockClient, makeRealClient, modelInputBytes, type CallModel, type ModelCallResult } from '../../server/modelClient.ts'
import { requireUser, UserContextError } from '../auth.mjs'
import { DatabaseQuotaStore } from './quotaDb.ts'
import {
  GLOBAL_BUDGET_MICROS, TRIAL_REQUEST_LIMIT, QuotaError, claimTrial, finishRequest,
  readQuota, reserveRequest, setModelAuthorization, type AiModule, type QuotaStore,
} from './quota.ts'
import type { AiMode } from '../../src/core/aiTypes.ts'

const MAX_BODY_BYTES = 24_000
const MAX_INPUT_BYTES = 30_000
const MAX_INPUT_TOKENS = 32_768
const MAX_OUTPUT_TOKENS = 1_600
const MIN_INPUT_PRICE_MICROS = 2_200_000
const MIN_OUTPUT_PRICE_MICROS = 8_800_000
const MODULES = new Set<AiModule>(['agent', 'resume', 'assessment', 'interview'])

type Env = Record<string, string | undefined>
export interface GatewayDeps {
  store: QuotaStore
  env: Env
  fetchImpl?: typeof fetch
}

interface RealConfig { mode: 'real'; model: string; call: CallModel; reserveMicros: number }
interface ConfigResult { mode: AiMode; model: string | null; note: string; real?: RealConfig }

function positiveInteger(value: string | undefined): number | null {
  if (!value || !/^\d+$/.test(value)) return null
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null
}

function pricingIsFresh(value: string | undefined): boolean {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const verifiedAt = Date.parse(`${value}T00:00:00Z`)
  const now = Date.now()
  return Number.isFinite(verifiedAt) && verifiedAt <= now && now - verifiedAt <= 30 * 86_400_000
}

export function resolveModelConfig(env: Env, fetchImpl?: typeof fetch): ConfigResult {
  if (env.AI_REAL_CALLS_ENABLED !== 'true') {
    return { mode: 'mock', model: 'mock', note: '受保护预览：Mock 模式，不调用外部模型、不消耗真实模型额度。' }
  }
  const baseUrl = env.AI_API_BASE_URL ?? 'https://api.deepseek.com'
  const apiKey = env.AI_API_KEY
  const model = env.AI_MODEL
  const inputPrice = positiveInteger(env.AI_INPUT_PRICE_MICROS_PER_MILLION)
  const outputPrice = positiveInteger(env.AI_OUTPUT_PRICE_MICROS_PER_MILLION)
  if (!apiKey || model !== 'deepseek-flash' || !isOfficialDeepSeekBaseUrl(baseUrl)
    || env.AI_PRICE_CURRENCY !== 'CNY' || !pricingIsFresh(env.AI_PRICING_VERIFIED_AT)
    || inputPrice === null || outputPrice === null
    || inputPrice < MIN_INPUT_PRICE_MICROS || outputPrice < MIN_OUTPUT_PRICE_MICROS) {
    return { mode: 'unavailable', model: null, note: '真实模型未完整配置、人民币价格未在 30 天内核验或价格无效，已禁止供应商调用。' }
  }
  const reserveMicros = Math.ceil(MAX_INPUT_TOKENS / 1_000_000 * inputPrice) + Math.ceil(MAX_OUTPUT_TOKENS / 1_000_000 * outputPrice)
  if (!Number.isSafeInteger(reserveMicros) || reserveMicros <= 0 || reserveMicros > GLOBAL_BUDGET_MICROS) {
    return { mode: 'unavailable', model: null, note: '单次最坏费用预留超过总预算或配置无效，已禁止供应商调用。' }
  }
  return {
    mode: 'real', model,
    note: '真实模型已启用；每次调用前原子预留最坏费用，总预留上限人民币 10 元。',
    real: {
      mode: 'real', model, reserveMicros,
      call: makeRealClient({ baseUrl, apiKey, model, timeoutMs: 30_000, maxInputChars: 20_000, maxInputBytes: MAX_INPUT_BYTES, maxOutputTokens: MAX_OUTPUT_TOKENS }, fetchImpl),
    },
  }
}

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } })
}

async function hash(value: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

function quotaView(value: Awaited<ReturnType<typeof readQuota>>) {
  return {
    eligible: !value.claimed,
    claimed: value.claimed,
    used: value.used,
    remaining: value.remaining,
    requestLimit: TRIAL_REQUEST_LIMIT,
    globalReservedCny: value.globalReservedMicros / 1_000_000,
    globalBudgetCny: GLOBAL_BUDGET_MICROS / 1_000_000,
    modelAuthorized: value.modelAuthorized,
  }
}

function safeError(error: unknown): Response {
  if (error instanceof QuotaError) return json({ error: error.message, code: error.code }, error.status)
  if (error instanceof UserContextError) return json({ error: error.message, code: error.code }, error.status)
  return json({ error: '智能服务暂不可用，基础求职功能不受影响。', code: 'ai_unavailable' }, 503)
}

function evidenceFor(result: ModelCallResult) {
  return {
    provider: 'deepseek' as const,
    httpStatus: result.httpStatus,
    promptTokens: result.usage?.promptTokens,
    completionTokens: result.usage?.completionTokens,
    cacheHitTokens: result.usage?.cacheHitTokens,
    cacheMissTokens: result.usage?.cacheMissTokens,
    finishReason: result.finishReason,
  }
}

export function createAiHandler(deps: GatewayDeps) {
  const config = resolveModelConfig(deps.env, deps.fetchImpl)
  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url)
    const path = url.pathname
    const isStatus = path.endsWith('/api/ai/status')
    if (isStatus ? request.method !== 'GET' : request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405)
    if (!isStatus) {
      const contentType = request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase()
      const origin = request.headers.get('origin')
      const fetchSite = request.headers.get('sec-fetch-site')
      if (contentType !== 'application/json') return json({ error: '仅支持 application/json' }, 415)
      if ((origin && origin !== url.origin) || (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none')) {
        return json({ error: '不允许跨站请求' }, 403)
      }
    }
    if (isStatus) {
      return json({ mode: config.mode, model: config.model, callsUsedToday: null, dailyLimit: null, quotaScope: 'shared_one_time_trial', note: config.note })
    }
    try {
      if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY_BYTES) return json({ error: '请求体超过上限' }, 413)
      const user = requireUser(request)
      const userId = await hash(`${user.site_id}:${user.user_id}`)
      if (path.endsWith('/api/ai/trial/claim')) {
        await claimTrial(deps.store, userId)
        return json({ mode: config.mode, model: config.model, quota: quotaView(await readQuota(deps.store, userId)) })
      }
      if (path.endsWith('/api/ai/quota')) return json({ mode: config.mode, model: config.model, quota: quotaView(await readQuota(deps.store, userId)) })
      if (path.endsWith('/api/ai/consent')) {
        const raw = await request.text()
        if (new TextEncoder().encode(raw).length > MAX_BODY_BYTES) return json({ error: '请求体超过上限' }, 413)
        let body: { authorized?: unknown }
        try { body = JSON.parse(raw) as { authorized?: unknown } } catch { return json({ error: '请求体不是有效 JSON' }, 400) }
        if (typeof body.authorized !== 'boolean') return json({ error: '授权状态无效' }, 400)
        const user = await setModelAuthorization(deps.store, userId, body.authorized)
        return json({ modelAuthorized: !!user.modelAuthorizedAt, authorizedAt: user.modelAuthorizedAt })
      }
      if (!['/api/ai/agent', '/api/ai/resume', '/api/ai/assessment', '/api/ai/interview'].some(route => path.endsWith(route))) {
        return json({ error: 'not_found' }, 404)
      }
      if (config.mode === 'unavailable') return json({ mode: config.mode, model: null, error: config.note }, 503)
      const raw = await request.text()
      if (new TextEncoder().encode(raw).length > MAX_BODY_BYTES) return json({ error: '请求体超过上限' }, 413)
      let body: Record<string, unknown>
      try { body = JSON.parse(raw) as Record<string, unknown> } catch { return json({ error: '请求体不是有效 JSON' }, 400) }
      if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ error: '请求体格式非法' }, 400)
      const module = body.module as AiModule
      const requestId = body.requestId
      if (!MODULES.has(module) || typeof requestId !== 'string' || !/^[A-Za-z0-9_-]{8,80}$/.test(requestId)) {
        return json({ error: '模块或请求编号无效' }, 400)
      }
      const routeModule: AiModule = path.endsWith('/api/ai/agent')
        ? 'agent'
        : path.endsWith('/api/ai/resume')
          ? 'resume'
          : path.endsWith('/api/ai/assessment')
            ? 'assessment'
            : 'interview'
      if (module !== routeModule) return json({ error: '请求模块与路由不一致' }, 400)
      await claimTrial(deps.store, userId)
      const before = await readQuota(deps.store, userId)
      if (config.mode === 'real' && !before.modelAuthorized) return json({ error: '请先独立授权后续模型出站上下文；可随时撤回。', code: 'consent_required' }, 403)

      const fingerprint = await hash(JSON.stringify({ module, body }))
      const guardedCall: CallModel = async (task, userJson) => {
        if (modelInputBytes(task, userJson) > MAX_INPUT_BYTES) {
          return { ok: false, kind: 'input', error: `输入超过保守上限（${MAX_INPUT_BYTES} bytes），未发送模型请求` }
        }
        if (config.mode === 'mock') return makeMockClient()(task, userJson)
        const real = config.real!
        const reservation = await reserveRequest(deps.store, userId, requestId, fingerprint, module, real.reserveMicros, true)
        if (reservation.kind !== 'reserved') {
          throw new QuotaError('idempotency_in_progress', 409, '该请求已处理或正在处理，不会重复调用模型。')
        }
        try {
          const result = await real.call(task, userJson)
          await finishRequest(deps.store, userId, requestId, result.ok ? 'completed' : 'failed', evidenceFor(result))
          return result
        } catch (error) {
          await finishRequest(deps.store, userId, requestId, 'failed', { provider: 'deepseek' }).catch(() => {})
          throw error
        }
      }
      const handlerDeps = { mode: config.mode, model: config.model, callModel: guardedCall }
      let result: object
      if (routeModule === 'agent') result = await handleAgentConversation(body as never, handlerDeps)
      else if (routeModule === 'resume') result = await handleResumeSuggestions(body, handlerDeps)
      else if (routeModule === 'assessment') result = await handleDynamicAssessment(body as never, { ...handlerDeps, provider: config.mode === 'real' ? 'ai' : 'mock' })
      else result = await handleInterviewTurn(body, handlerDeps)
      const quota = quotaView(await readQuota(deps.store, userId))
      return json({ ...result, requestId, module, quota })
    } catch (error) {
      return safeError(error)
    }
  }
}

declare const Deno: { env: { toObject(): Env } }

export async function createDatabaseAiHandler(request: Request): Promise<Response> {
  const backendPath = './_qoder/backend.mjs'
  const backend = await import(backendPath) as { createDatabaseClient(): unknown }
  return createAiHandler({ store: new DatabaseQuotaStore(backend.createDatabaseClient()), env: Deno.env.toObject() })(request)
}
