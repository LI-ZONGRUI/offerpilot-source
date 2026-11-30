// 阶段03：AI 请求处理器（纯函数，callModel 可注入，便于离线测试）。
// 业务数据写入永远在前端经用户确认；服务端只产出候选。
import type { AiMode, ModelFactInput, SuggestionResponse, NoticeExtractionResponse, ParseAssistResponse, InterviewTurnResponse, InterviewHistoryTurn, InterviewMode, InterviewDifficulty } from '../src/core/aiTypes'
import type { AgentPlan, AgentPlanResponse } from '../src/core/agentTypes'
import { sanitizeFacts, sanitizeText, guardSuggestions, cleanQuestions, validateNoticeExtraction, validateParseAssist, validateInterviewTurn } from '../src/core/aiGuardrails'
import { parseModelJson, type CallModel } from './modelClient'
import { rebuildFacts } from './aiExperienceHandlers'

export interface HandlerDeps {
  mode: AiMode
  model: string | null
  callModel: CallModel
}

function guardResumeOrder(raw: unknown, authorized: ModelFactInput[]): { order: string[]; rejected: { suggestionId: string; reason: string }[] } {
  const byId = new Map(authorized.map(fact => [fact.factId, fact]))
  const seen = new Set<string>()
  const order: string[] = []
  const rejected: { suggestionId: string; reason: string }[] = []
  if (raw === undefined) return { order, rejected }
  if (!Array.isArray(raw)) return { order, rejected: [{ suggestionId: '(order)', reason: '结构排序输出不是数组' }] }
  for (const factId of raw.slice(0, 12)) {
    if (typeof factId !== 'string' || !byId.has(factId)) {
      rejected.push({ suggestionId: '(order)', reason: '结构排序包含未授权或不存在的 factId' })
    } else if (!seen.has(factId)) {
      seen.add(factId)
      order.push(factId)
    }
  }
  return { order, rejected }
}

export async function handleResumeSuggestions(
  input: { jd?: unknown; facts?: unknown; selectedFactIds?: unknown; lang?: unknown },
  deps: HandlerDeps,
): Promise<SuggestionResponse & { error?: string }> {
  const base = { mode: deps.mode, model: deps.model, suggestions: [], order: [], questions: [], rejected: [] }
  const rebuilt = rebuildFacts(input.facts)
  if (rebuilt === null) return { ...base, error: '简历事实格式非法或超过上限' }
  if (input.selectedFactIds !== undefined && !Array.isArray(input.selectedFactIds)) {
    return { ...base, error: '已选事实列表格式非法' }
  }
  const selectedIds = (input.selectedFactIds as unknown[] | undefined)
    ?.filter((id): id is string => typeof id === 'string' && id.length <= 120)
    ?? rebuilt.map(fact => fact.factId)
  const factById = new Map(rebuilt.map(fact => [fact.factId, fact]))
  const facts = [...new Set(selectedIds)].flatMap(id => {
    const fact = factById.get(id)
    return fact ? [fact] : []
  })
  if (!facts.length) return { ...base, error: '没有已授权且勾选的简历事实可供改写' }
  const sanitized = sanitizeFacts(facts)
  const jd = typeof input.jd === 'string' ? sanitizeText(input.jd).slice(0, 8000) : ''
  const userJson = JSON.stringify({ jd, facts: sanitized, currentOrder: sanitized.map(fact => fact.factId), lang: input.lang === 'en' ? 'en' : 'zh' })
  const r = await deps.callModel('resume', userJson)
  if (!r.ok) return { ...base, error: r.error }
  const parsed = parseModelJson(r.content)
  if (!parsed.ok) return { ...base, error: parsed.error }
  const obj = parsed.value as { suggestions?: unknown; order?: unknown; questions?: unknown }
  const { accepted, rejected } = guardSuggestions(obj.suggestions, sanitized, jd)
  const orderResult = guardResumeOrder(obj.order, sanitized)
  return {
    ...base,
    suggestions: accepted,
    order: orderResult.order,
    questions: cleanQuestions(obj.questions),
    rejected: [...rejected, ...orderResult.rejected],
  }
}

export async function handleNoticeExtraction(
  input: { rawText?: unknown },
  deps: HandlerDeps,
): Promise<NoticeExtractionResponse> {
  const base = { mode: deps.mode, model: deps.model, extraction: null, questions: [] }
  const rawText = typeof input.rawText === 'string' ? input.rawText.slice(0, 6000) : ''
  if (!rawText.trim()) return { ...base, error: '通知文本为空' }
  // 只脱敏发送给模型的副本；调用方本地保存的原文不受影响。
  const r = await deps.callModel('notice', JSON.stringify({ rawText: sanitizeText(rawText) }))
  if (!r.ok) return { ...base, error: r.error }
  const parsed = parseModelJson(r.content)
  if (!parsed.ok) return { ...base, error: parsed.error }
  const v = validateNoticeExtraction(parsed.value)
  return { ...base, extraction: v.extraction, questions: v.questions, error: v.error }
}

function readString(v: unknown): string | null {
  return typeof v === 'string' ? v.slice(0, 200) : null
}

// 服务端按白名单重建 Agent 上下文，防止前端夹带联系方式/事实正文/通知原文等敏感字段。
function rebuildAgentContext(raw: unknown): Record<string, unknown> {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
  const list = (v: unknown) => Array.isArray(v) ? v.slice(0, 200) : []
  const obj = (v: unknown) => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {}
  return {
    jobs: list(src.jobs).map(obj).map(j => ({ id: readString(j.id), company: readString(j.company), title: readString(j.title) })).filter(j => j.id && j.company && j.title),
    applications: list(src.applications).map(obj).map(a => ({ id: readString(a.id), jobId: readString(a.jobId), stage: readString(a.stage), versionId: readString(a.versionId) })).filter(a => a.id && a.jobId),
    versions: list(src.versions).map(obj).map(v => ({ id: readString(v.id), name: readString(v.name), jobId: readString(v.jobId) })).filter(v => v.id && v.name),
    events: list(src.events).map(obj).map(e => ({ id: readString(e.id), type: readString(e.type), title: readString(e.title), startUtc: readString(e.startUtc), status: readString(e.status) })).filter(e => e.id && e.type),
  }
}

export async function handleAgentPlan(
  input: { text?: unknown; context?: unknown; tools?: unknown },
  deps: HandlerDeps,
): Promise<AgentPlanResponse> {
  const base: AgentPlanResponse = { mode: deps.mode, model: deps.model, plan: null }
  const text = typeof input.text === 'string' ? sanitizeText(input.text).slice(0, 2000) : ''
  if (!text.trim()) return { ...base, error: '指令为空' }
  // 原始请求体超限直接拒绝，避免用白名单裁剪掩盖超大/异常上下文。
  if (JSON.stringify({ text: input.text, context: input.context, tools: input.tools }).length > 12000) {
    return { ...base, error: '上下文超过上限，请缩短指令' }
  }
  const context = rebuildAgentContext(input.context)
  const tools = Array.isArray(input.tools) ? input.tools.slice(0, 24) : []
  const payload = JSON.stringify({ text, context, tools })
  if (payload.length > 12000) return { ...base, error: '上下文超过上限，请缩短指令' }
  const r = await deps.callModel('agent', payload)
  if (!r.ok) return { ...base, error: r.error }
  const parsed = parseModelJson(r.content)
  if (!parsed.ok) return { ...base, error: parsed.error }
  const obj = parsed.value as Record<string, unknown>
  if (!obj || typeof obj !== 'object' || !Array.isArray(obj.steps) || obj.steps.length > 4) {
    return { ...base, error: '模型计划结构非法（steps 缺失或超过 4 步）' }
  }
  const steps: AgentPlan['steps'] = []
  for (const s of obj.steps) {
    if (!s || typeof s !== 'object' || Array.isArray(s)) return { ...base, error: '模型计划包含非法步骤' }
    const step = s as Record<string, unknown>
    if (typeof step.tool !== 'string' || !step.tool) return { ...base, error: '模型计划步骤缺少工具名' }
    const args = step.args === undefined ? {} : step.args
    if (!args || typeof args !== 'object' || Array.isArray(args)) return { ...base, error: '模型计划步骤参数必须是对象' }
    steps.push({
      tool: step.tool as AgentPlan['steps'][number]['tool'],
      args: args as Record<string, unknown>,
      reason: typeof step.reason === 'string' ? step.reason.slice(0, 300) : undefined,
    })
  }
  const clarification = typeof obj.clarification === 'string' ? obj.clarification.slice(0, 500) : undefined
  const refused = typeof obj.refused === 'string' ? obj.refused.slice(0, 500) : undefined
  if (!steps.length && !clarification && !refused) return { ...base, error: '模型计划没有任何可执行步骤或追问' }
  return { ...base, plan: { intent: typeof obj.intent === 'string' ? obj.intent.slice(0, 200) : 'MODEL_PLAN', steps, clarification, refused } }
}

export async function handleParseAssist(
  input: { items?: unknown },
  deps: HandlerDeps,
): Promise<ParseAssistResponse> {
  const base = { mode: deps.mode, model: deps.model, items: [] }
  const texts = Array.isArray(input.items)
    ? (input.items as unknown[]).filter((x): x is string => typeof x === 'string' && x.trim().length > 0).slice(0, 20)
    : []
  if (!texts.length) return { ...base, error: '没有待归类内容' }
  const r = await deps.callModel('parse', JSON.stringify({ items: texts.map(t => ({ text: sanitizeText(t).slice(0, 1000) })) }))
  if (!r.ok) return { ...base, error: r.error }
  const parsed = parseModelJson(r.content)
  if (!parsed.ok) return { ...base, error: parsed.error }
  const obj = parsed.value as { items?: unknown }
  return { ...base, items: validateParseAssist(obj.items, texts.map(t => sanitizeText(t).slice(0, 1000))) }
}

function clampInt(v: unknown, fallback: number, min: number, max: number): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? Math.floor(v) : fallback
  return Math.min(max, Math.max(min, n))
}

function readHistory(raw: unknown): InterviewHistoryTurn[] {
  if (!Array.isArray(raw)) return []
  return raw.slice(-5).map(item => {
    const h = item && typeof item === 'object' && !Array.isArray(item) ? item as Record<string, unknown> : {}
    return {
      question: typeof h.question === 'string' ? sanitizeText(h.question).slice(0, 1000) : '',
      answer: typeof h.answer === 'string' ? sanitizeText(h.answer).slice(0, 3000) : '',
      score: typeof h.score === 'number' && Number.isFinite(h.score) ? Math.round(Math.min(100, Math.max(0, h.score))) : null,
      summary: typeof h.summary === 'string' ? sanitizeText(h.summary).slice(0, 600) : '',
      knowledgeGaps: Array.isArray(h.knowledgeGaps)
        ? h.knowledgeGaps.filter((g): g is string => typeof g === 'string' && !!g.trim()).slice(0, 6).map(g => sanitizeText(g).slice(0, 120))
        : [],
    }
  }).filter(h => h.question && h.answer)
}

// 每轮回答只发起一次模型请求；上下文白名单重建，联系方式等无关资料不发送。
export async function handleInterviewTurn(
  input: {
    job?: unknown; jd?: unknown; facts?: unknown; mode?: unknown; difficulty?: unknown
    question?: unknown; answer?: unknown; turn?: unknown; maxTurns?: unknown; history?: unknown
  },
  deps: HandlerDeps,
): Promise<InterviewTurnResponse> {
  const base: InterviewTurnResponse = {
    mode: deps.mode, model: deps.model, evaluation: null, nextQuestion: null, shouldEnd: false,
  }
  const jobRaw = input.job && typeof input.job === 'object' && !Array.isArray(input.job) ? input.job as Record<string, unknown> : {}
  const job = {
    company: typeof jobRaw.company === 'string' ? jobRaw.company.slice(0, 100) : '',
    title: typeof jobRaw.title === 'string' ? jobRaw.title.slice(0, 100) : '',
  }
  if (!job.title) return { ...base, error: '缺少目标岗位名称' }
  const answer = typeof input.answer === 'string' ? input.answer.trim() : ''
  const question = typeof input.question === 'string' ? input.question.trim() : ''
  if (!answer) return { ...base, error: '回答为空，未发送模型请求' }
  if (!question) return { ...base, error: '缺少当前面试问题' }
  const maxTurns = clampInt(input.maxTurns, 5, 1, 9)
  const turn = clampInt(input.turn, 1, 1, maxTurns)
  const mode: InterviewMode = input.mode === 'knowledge' || input.mode === 'project' ? input.mode : 'mixed'
  const difficulty: InterviewDifficulty = input.difficulty === 'basic' || input.difficulty === 'deep' ? input.difficulty : 'standard'
  const facts = rebuildFacts(input.facts)
  if (facts === null) return { ...base, error: '简历事实格式非法或超过上限' }
  const sanitized = sanitizeFacts(facts)
  const jd = sanitizeText(typeof input.jd === 'string' ? input.jd.slice(0, 3000) : '')
  const history = readHistory(input.history)
  const payload = {
    job,
    jd,
    facts: sanitized,
    mode,
    difficulty,
    question: sanitizeText(question).slice(0, 1000),
    answer: sanitizeText(answer).slice(0, 3000),
    turn,
    maxTurns,
    history,
  }
  const userJson = JSON.stringify(payload)
  if (userJson.length > 20000) return { ...base, error: '面试上下文超过上限，请缩短回答或减少历史' }
  const r = await deps.callModel('interview', userJson)
  if (!r.ok) return { ...base, error: r.error }
  const parsed = parseModelJson(r.content)
  if (!parsed.ok) return { ...base, error: parsed.error }
  const corpus = [
    job.company, job.title, jd,
    ...sanitized.map(f => `${f.title} ${f.org} ${f.text}`),
    payload.answer,
    ...history.flatMap(h => [h.question, h.answer]),
  ].join('\n')
  // 个人事实只用简历快照与用户本轮/历史自述核验；JD 与岗位名不能证明用户经历。
  const claimCorpus = [
    ...sanitized.map(f => `${f.title} ${f.org} ${f.dateRange} ${f.text}`),
    payload.answer,
    ...history.flatMap(h => [h.question, h.answer]),
  ].join('\n')
  const v = validateInterviewTurn(parsed.value, { facts: sanitized, corpus, claimCorpus, turn, maxTurns })
  if (v.error) return { ...base, error: v.error }
  return { ...base, evaluation: v.evaluation, nextQuestion: v.nextQuestion, shouldEnd: v.shouldEnd }
}