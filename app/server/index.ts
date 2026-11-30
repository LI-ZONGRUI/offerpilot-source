// 轻量 AI 服务端。仅监听 127.0.0.1；API Key 只在服务端环境变量。
// 真实调用默认关闭；首轮真实验收最多 5 次（失败与重试也计数），预算文件重启不清零。
import 'dotenv/config'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { makeRealClient, makeMockClient, type CallModel } from './modelClient'
import { handleResumeSuggestions, handleNoticeExtraction, handleParseAssist, handleAgentPlan, handleInterviewTurn, type HandlerDeps } from './handlers'
import { readRuntimeConfig, decideAiMode } from './runtimeConfig'
import { CallBudget } from './callBudget'
import { checkLocalRequest } from './requestGuard'
import { getJobSourceStatus, searchJobHunter } from './jobSource'
import type { AiStatus } from '../src/core/aiTypes'

const cfg = readRuntimeConfig()
const decision = decideAiMode(cfg)
const mode = decision.mode
const HOST = '127.0.0.1'
const PORT = cfg.port
const budget = new CallBudget(resolve(cfg.usageFile), cfg.maxTotalCalls)

const upstream = makeRealClient({
  baseUrl: cfg.apiBaseUrl,
  apiKey: cfg.apiKey,
  model: cfg.model,
  timeoutMs: cfg.timeoutMs,
  maxInputChars: cfg.maxInputChars,
  maxOutputTokens: cfg.maxOutputTokens,
})

const tokenUsage = {
  promptTokens: 0, completionTokens: 0, totalTokens: 0,
  cacheHitTokens: 0, cacheMissTokens: 0, callsWithUsage: 0,
}

function recordUsage(usage: { promptTokens: number; completionTokens: number; totalTokens: number; cacheHitTokens?: number; cacheMissTokens?: number }) {
  tokenUsage.promptTokens += usage.promptTokens
  tokenUsage.completionTokens += usage.completionTokens
  tokenUsage.totalTokens += usage.totalTokens
  tokenUsage.cacheHitTokens += usage.cacheHitTokens ?? 0
  tokenUsage.cacheMissTokens += usage.cacheMissTokens ?? 0
  tokenUsage.callsWithUsage++
  console.log(`[ai-server] usage prompt=${usage.promptTokens} completion=${usage.completionTokens} total=${usage.totalTokens} cacheHit=${usage.cacheHitTokens ?? 0} cacheMiss=${usage.cacheMissTokens ?? 0}`)
}

const callModel: CallModel = mode === 'real'
  ? async (task, userJson) => {
      if (!budget.tryReserve()) {
        const snap = budget.snapshot()
        return {
          ok: false, kind: 'budget',
          error: `首轮真实调用上限已用完（${snap.used}/${snap.limit}，含失败与重试）。需项目负责人明确扩额后才能继续。`,
        }
      }
      const result = await upstream(task, userJson)
      if (result.usage) recordUsage(result.usage)
      console.log(`[ai-server] modelCall task=${task} ok=${result.ok}${result.ok ? '' : ` kind=${result.kind}`} finish=${result.finishReason ?? 'n/a'}`)
      return result
    }
  : makeMockClient()

const deps: HandlerDeps = { mode, model: mode === 'real' ? cfg.model : null, callModel }

let callsUsedToday = 0
let day = new Date().toISOString().slice(0, 10)
function quotaOk(): boolean {
  const today = new Date().toISOString().slice(0, 10)
  if (today !== day) { day = today; callsUsedToday = 0 }
  return callsUsedToday < cfg.dailyLimit
}

function status(): AiStatus {
  const snap = budget.snapshot()
  return {
    mode, model: deps.model, callsUsedToday, dailyLimit: cfg.dailyLimit,
    realCallsUsed: snap.used,
    realCallsLimit: snap.limit,
    realCallsRemaining: snap.remaining,
    realTokenUsage: mode === 'real' ? { ...tokenUsage } : undefined,
    note: snap.loadError ? `${decision.note}；${snap.loadError}` : decision.note,
  }
}

function readBody(req: import('node:http').IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = ''
    req.on('data', c => { data += c; if (data.length > 200_000) { reject(new Error('body too large')); req.destroy() } })
    req.on('end', () => resolve(data))
    req.on('error', reject)
  })
}

const server = createServer(async (req, res) => {
  const send = (code: number, obj: unknown) => {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify(obj))
  }
  // 先过本地请求门：Host/Origin/Content-Type/路由非法时直接拒绝，不消耗任何调用额度。
  const guard = checkLocalRequest({ method: req.method, url: req.url, headers: req.headers })
  if (!guard.ok) return send(guard.status, { error: guard.error })
  const url = (req.url ?? '').split('?')[0]
  try {
    if (req.method === 'GET' && url === '/api/ai/status') return send(200, status())
    if (req.method === 'GET' && url === '/api/jobs/status') return send(200, await getJobSourceStatus())
    if (req.method === 'GET' && url === '/api/jobs/search') {
      const params = new URL(req.url ?? '/', 'http://127.0.0.1').searchParams
      try {
        return send(200, await searchJobHunter({
          keyword: params.get('keyword') ?? undefined,
          location: params.get('location') ?? undefined,
          source: params.get('source') ?? undefined,
          jobType: params.get('jobType') ?? undefined,
          page: params.get('page') ?? undefined,
          perPage: params.get('perPage') ?? undefined,
        }))
      } catch (e) {
        const message = e instanceof Error && e.message && e.name !== 'TypeError'
          ? e.message
          : 'JobHunter 本地服务不可用（请确认 127.0.0.1:5003 已启动）'
        return send(503, { error: message, note: '只读检索 JobHunter 本地服务失败；可改用手动导入 JD。' })
      }
    }
    if (req.method === 'POST') {
      if (!quotaOk()) return send(429, { error: `今日服务请求额度已用完（${cfg.dailyLimit} 次），明日重置或调整 AI_MAX_CALLS_PER_DAY。` })
      let body: Record<string, unknown>
      try {
        body = JSON.parse(await readBody(req) || '{}') as Record<string, unknown>
      } catch {
        return send(400, { error: '请求体必须是合法 JSON' })
      }
      // 仅在校验、解析、路由全部通过后才计数。
      callsUsedToday++
      if (url === '/api/ai/resume-suggestions') return send(200, await handleResumeSuggestions(body, deps))
      if (url === '/api/ai/notice-extract') return send(200, await handleNoticeExtraction(body, deps))
      if (url === '/api/ai/parse-assist') return send(200, await handleParseAssist(body, deps))
      if (url === '/api/ai/agent-plan') return send(200, await handleAgentPlan(body, deps))
      if (url === '/api/ai/interview-turn') return send(200, await handleInterviewTurn(body, deps))
    }
    send(404, { error: 'not found' })
  } catch (e) {
    // 不打印请求体与上游细节，避免敏感内容进日志
    console.error('[ai-server] request failed:', (e as Error).message)
    send(500, { error: '服务端处理失败' })
  }
})

server.listen(PORT, HOST, () => {
  console.log(`[ai-server] listening http://${HOST}:${PORT} · mode=${mode}${mode === 'real' ? ` · model=${cfg.model}` : ''} · realCallLimit=${cfg.maxTotalCalls} · dailyLimit=${cfg.dailyLimit}`)
})