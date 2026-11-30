// 阶段03：前端 AI 客户端。只调用本机服务端 /api/ai/*；API Key 永不经过前端。
import type { AiStatus, ResumeSuggestionPayload, SuggestionResponse, NoticeExtractionResponse, ParseAssistResponse, InterviewTurnPayload, InterviewTurnResponse, AiTrialResponse, AiConsentResponse, AiGatewayMeta, AgentConversationPayload, AgentConversationResponse, DynamicAssessmentPayload, DynamicAssessmentResponse } from './aiTypes'
import type { AgentContextInput, AgentPlanResponse } from './agentTypes'

export type AiCallResult<T> = { ok: true; data: T } | { ok: false; error: string }

const GATEWAY = import.meta.env.VITE_AI_GATEWAY === 'functions'
// Qoder Sites 把 Edge Function 挂在 /functions/v1/app 下；开发环境仍由 Vite 代理 /api。
const AI_BASE = import.meta.env.DEV ? '' : '/functions/v1/app'

async function post<T>(path: string, body: unknown): Promise<AiCallResult<T>> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 40000)
  try {
    const resp = await fetch(`${AI_BASE}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    })
    if (resp.status === 429) {
      const d = await resp.json().catch(() => ({})) as { error?: string }
      return { ok: false, error: d.error ?? '调用额度已用完' }
    }
    if (!resp.ok) {
      const d = await resp.json().catch(() => ({})) as { error?: string }
      return { ok: false, error: d.error ?? '智能服务暂时异常，可继续使用基础功能。' }
    }
    const data = await resp.json() as T & { error?: string }
    if (data && typeof data === 'object' && 'error' in data && data.error) return { ok: false, error: String(data.error) }
    return { ok: true, data }
  } catch (e) {
    if ((e as Error).name === 'AbortError') return { ok: false, error: '智能服务响应超时，可继续使用基础功能。' }
    return { ok: false, error: '智能服务暂不可用，可继续使用基础功能。' }
  } finally {
    clearTimeout(timer)
  }
}

export async function getAiStatus(): Promise<AiStatus | null> {
  try {
    const resp = await fetch(`${AI_BASE}/api/ai/status`)
    if (!resp.ok) return null
    const status = await resp.json() as AiStatus
    // 生产构建不把 Mock 模板当成可用 AI：公网未开放真实模型时统一显示不可用，
    // 避免匿名访客把本地模板回复误认为模型结果。开发预览仍保留 Mock 以便联调。
    if (!import.meta.env.DEV && status.mode === 'mock') {
      return { ...status, mode: 'unavailable', model: null, note: '公网未开放智能模型调用，基础求职功能不受影响。' }
    }
    return status
  } catch {
    return null
  }
}

export function requestResumeSuggestions(payload: ResumeSuggestionPayload, meta: AiGatewayMeta, requestId: string) {
  return post<SuggestionResponse & AiGatewayMeta>('/api/ai/resume', { ...payload, ...meta, requestId })
}

export function requestNoticeExtraction(rawText: string) {
  return post<NoticeExtractionResponse>('/api/ai/notice-extract', { rawText })
}

export function requestParseAssist(items: string[]) {
  return post<ParseAssistResponse>('/api/ai/parse-assist', { items })
}

// 一次调用只处理一轮回答；服务端保证最多一次模型请求，失败不自动重试。
export function requestInterviewTurn(payload: InterviewTurnPayload, meta?: AiGatewayMeta, requestId?: string) {
  return GATEWAY
    ? post<InterviewTurnResponse & AiGatewayMeta>('/api/ai/interview', { ...payload, ...meta, requestId })
    : post<InterviewTurnResponse & Partial<AiGatewayMeta>>('/api/ai/interview-turn', payload)
}

export function requestAgentConversation(payload: AgentConversationPayload, meta: AiGatewayMeta, requestId: string) {
  return post<AgentConversationResponse & AiGatewayMeta>('/api/ai/agent', { ...payload, ...meta, requestId })
}

export function requestDynamicAssessment(payload: DynamicAssessmentPayload, meta: AiGatewayMeta, requestId: string) {
  return post<DynamicAssessmentResponse & AiGatewayMeta>('/api/ai/assessment', { ...payload, ...meta, requestId })
}

export async function claimAiTrial(): Promise<AiCallResult<AiTrialResponse>> {
  return post('/api/ai/trial/claim', {})
}

export async function getAiQuota(): Promise<AiCallResult<AiTrialResponse>> {
  return post('/api/ai/quota', {})
}

export async function setAiConsent(authorized: boolean): Promise<AiCallResult<AiConsentResponse>> {
  return post('/api/ai/consent', { authorized })
}

export function requestAgentPlan(
  text: string,
  context: AgentContextInput,
  tools: { name: string; permission: string; description: string; params: { name: string; type: string; required: boolean }[] }[],
) {
  return post<AgentPlanResponse>('/api/ai/agent-plan', { text, context, tools })
}