// AI 会话与动态测评：模型只产生候选，服务端重建最小输入并校验全部输出。
import type {
  AgentConversationPayload,
  AgentConversationResponse,
  DynamicAssessment,
  DynamicAssessmentPayload,
  DynamicAssessmentResponse,
  ModelFactInput,
} from '../src/core/aiTypes'
import type { AgentContextInput, AgentPlan, AgentPlanStep } from '../src/core/agentTypes'
import type { FactType } from '../src/core/types'
import { sanitizeFacts, sanitizeText, validateInterviewTurn } from '../src/core/aiGuardrails'
import { parseModelJson, type ModelCallResult } from './modelClient'
import type { HandlerDeps } from './handlers'

const MAX_AGENT_INPUT_CHARS = 18_000
const MAX_ASSESSMENT_INPUT_CHARS = 20_000
const FACT_TYPES = new Set<FactType>(['INTERNSHIP', 'EMPLOYMENT', 'PROJECT', 'ACADEMIC', 'RESEARCH', 'COMPETITION', 'SKILL', 'OTHER'])
const PARAM_TYPES = new Set(['string', 'number', 'string[]'])
const PERMISSIONS = new Set(['READ', 'PREPARE', 'NAVIGATE'])

// 共享 modelClient 的 Task 联合暂未扩展 assessment；调用方注入的实现负责该任务。
type AssessmentCallModel = (task: 'assessment', userJson: string) => Promise<ModelCallResult>

export interface AssessmentHandlerDeps extends HandlerDeps {
  // 由调用方决定，处理器不根据 mode 推断 provider。
  provider: DynamicAssessment['provider']
}

type JsonObject = Record<string, unknown>

function asObject(value: unknown): JsonObject | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : null
}

function cleanString(value: unknown, max: number): string | null {
  return typeof value === 'string' ? sanitizeText(value).slice(0, max) : null
}

function requiredString(value: unknown, max: number): string | null {
  const text = cleanString(value, max)
  return text?.trim() ? text.trim() : null
}

function serializedLength(value: unknown): number | null {
  try {
    const text = JSON.stringify(value)
    return typeof text === 'string' ? text.length : null
  } catch {
    return null
  }
}

export function rebuildFacts(raw: unknown): ModelFactInput[] | null {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) return null
  const facts: ModelFactInput[] = []
  for (const item of raw.slice(0, 12)) {
    const value = asObject(item)
    if (!value) return null
    const factId = requiredString(value.factId, 120)
    const title = requiredString(value.title, 200)
    const text = requiredString(value.text, 2000)
    const org = cleanString(value.org, 200)
    const dateRange = cleanString(value.dateRange, 100)
    if (!factId || !title || !text || org === null || dateRange === null) return null
    if (!FACT_TYPES.has(value.type as FactType)) return null
    if (typeof value.revision !== 'number' || !Number.isInteger(value.revision) || value.revision < 1) return null
    facts.push({ factId, revision: value.revision, type: value.type as FactType, title, org, dateRange, text })
  }
  return sanitizeFacts(facts)
}

// 与 handlers.ts 的 Agent 上下文重建口径一致：只保留稳定摘要字段。
function rebuildContext(raw: unknown): AgentContextInput | null {
  const value = asObject(raw)
  if (!value) return null
  const list = (input: unknown) => {
    if (input === undefined) return []
    return Array.isArray(input) ? input.slice(0, 200) : null
  }
  const jobsRaw = list(value.jobs)
  const applicationsRaw = list(value.applications)
  const versionsRaw = list(value.versions)
  const eventsRaw = list(value.events)
  if (!jobsRaw || !applicationsRaw || !versionsRaw || !eventsRaw) return null

  const jobs = jobsRaw.map(asObject).map(job => {
    if (!job) return null
    const id = requiredString(job.id, 120)
    const company = requiredString(job.company, 200)
    const title = requiredString(job.title, 200)
    return id && company && title ? { id, company, title } : null
  }).filter((job): job is NonNullable<typeof job> => job !== null)

  const applications = applicationsRaw.map(asObject).map(application => {
    if (!application) return null
    const id = requiredString(application.id, 120)
    const jobId = requiredString(application.jobId, 120)
    const stage = cleanString(application.stage, 100)
    const versionId = application.versionId === null ? null : requiredString(application.versionId, 120)
    return id && jobId && stage !== null && versionId !== null ? { id, jobId, stage, versionId } : null
  }).filter((application): application is NonNullable<typeof application> => application !== null)

  const versions = versionsRaw.map(asObject).map(version => {
    if (!version) return null
    const id = requiredString(version.id, 120)
    const name = requiredString(version.name, 200)
    const jobId = version.jobId === null ? null : requiredString(version.jobId, 120)
    return id && name && jobId !== null ? { id, name, jobId } : null
  }).filter((version): version is NonNullable<typeof version> => version !== null)

  const events = eventsRaw.map(asObject).map(event => {
    if (!event) return null
    const id = requiredString(event.id, 120)
    const type = requiredString(event.type, 100)
    const title = requiredString(event.title, 200)
    const startUtc = cleanString(event.startUtc, 100)
    const status = cleanString(event.status, 100)
    return id && type && title && startUtc && status ? { id, type, title, startUtc, status } : null
  }).filter((event): event is NonNullable<typeof event> => event !== null)

  let current: AgentContextInput['current']
  if (value.current !== undefined) {
    const rawCurrent = asObject(value.current)
    if (!rawCurrent) return null
    const jobId = rawCurrent.jobId === undefined ? undefined : requiredString(rawCurrent.jobId, 120)
    const resumeVersionId = rawCurrent.resumeVersionId === undefined ? undefined : requiredString(rawCurrent.resumeVersionId, 120)
    const applicationId = rawCurrent.applicationId === undefined ? undefined : requiredString(rawCurrent.applicationId, 120)
    if (jobId === null || resumeVersionId === null || applicationId === null) return null
    current = { jobId, resumeVersionId, applicationId }
  }
  return {
    module: cleanString(value.module, 100) ?? '',
    sub: cleanString(value.sub, 100) ?? '',
    current,
    jobs,
    applications,
    versions,
    events,
  }
}

function rebuildTools(raw: unknown): AgentConversationPayload['tools'] | null {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) return null
  const names = new Set<string>()
  const tools: AgentConversationPayload['tools'] = []
  for (const item of raw.slice(0, 24)) {
    const value = asObject(item)
    if (!value) return null
    const name = requiredString(value.name, 120)
    const permission = requiredString(value.permission, 30)
    const description = cleanString(value.description, 500)
    if (!name || !permission || !PERMISSIONS.has(permission) || description === null || names.has(name)) return null
    if (!Array.isArray(value.params)) return null
    const paramNames = new Set<string>()
    const params: AgentConversationPayload['tools'][number]['params'] = []
    for (const rawParam of value.params.slice(0, 12)) {
      const param = asObject(rawParam)
      if (!param) return null
      const paramName = requiredString(param.name, 80)
      const type = requiredString(param.type, 20)
      if (!paramName || !type || !PARAM_TYPES.has(type) || typeof param.required !== 'boolean' || paramNames.has(paramName)) return null
      paramNames.add(paramName)
      params.push({ name: paramName, type: type as 'string' | 'number' | 'string[]', required: param.required })
    }
    names.add(name)
    tools.push({ name, permission, description, params })
  }
  return tools
}

function rebuildHistory(raw: unknown): AgentConversationPayload['history'] | null {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) return null
  const history: AgentConversationPayload['history'] = []
  for (const item of raw.slice(-6)) {
    const value = asObject(item)
    if (!value) return null
    const content = requiredString(value.content, 2000)
    const createdAt = requiredString(value.createdAt, 100)
    if (!content || !createdAt || (value.role !== 'user' && value.role !== 'assistant')) return null
    history.push({ role: value.role, content, createdAt })
  }
  return history
}

function rebuildObservations(raw: unknown, tools: AgentConversationPayload['tools']): AgentConversationPayload['observations'] | null {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) return null
  const names = new Set(tools.map(tool => tool.name))
  const observations: AgentConversationPayload['observations'] = []
  for (const item of raw.slice(-8)) {
    const value = asObject(item)
    if (!value) return null
    const tool = requiredString(value.tool, 120)
    const summary = requiredString(value.summary, 1000)
    if (!tool || !names.has(tool) || !summary || typeof value.ok !== 'boolean') return null
    let bullets: string[] | undefined
    if (value.bullets !== undefined) {
      if (!Array.isArray(value.bullets)) return null
      const cleaned: string[] = []
      for (const rawBullet of value.bullets.slice(0, 8)) {
        const bullet = requiredString(rawBullet, 300)
        if (!bullet) return null
        cleaned.push(bullet)
      }
      bullets = cleaned
    }
    observations.push({ tool, ok: value.ok, summary, bullets })
  }
  return observations
}

function rebuildQuestions(raw: unknown): string[] | null {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) return null
  return raw.slice(0, 5).map(question => requiredString(question, 300)).filter((question): question is string => question !== null)
}

function rebuildPlanArgs(
  raw: unknown,
  tool: AgentConversationPayload['tools'][number],
): Record<string, unknown> | null {
  const value = asObject(raw)
  if (!value) return null
  const allowed = new Set(tool.params.map(param => param.name))
  if (Object.keys(value).some(key => !allowed.has(key))) return null
  const args: Record<string, unknown> = {}
  for (const param of tool.params) {
    const input = value[param.name]
    if (input === undefined) {
      if (param.required) return null
      continue
    }
    if (param.type === 'string') {
      const text = cleanString(input, 1000)
      if (text === null) return null
      args[param.name] = text
    } else if (param.type === 'number') {
      if (typeof input !== 'number' || !Number.isFinite(input)) return null
      args[param.name] = input
    } else {
      if (!Array.isArray(input) || input.some(item => typeof item !== 'string')) return null
      args[param.name] = input.map(item => sanitizeText(item).slice(0, 300))
    }
  }
  return args
}

function rebuildPlan(raw: unknown, tools: AgentConversationPayload['tools']): AgentPlan | null {
  if (raw === undefined || raw === null) return null
  const value = asObject(raw)
  if (!value || !Array.isArray(value.steps) || value.steps.length > 4) return null
  const intent = requiredString(value.intent, 200)
  if (!intent) return null
  const supplied = new Map(tools.map(tool => [tool.name, tool]))
  const steps: AgentPlanStep[] = []
  for (const item of value.steps) {
    const step = asObject(item)
    if (!step) return null
    const toolName = requiredString(step.tool, 120)
    const tool = toolName ? supplied.get(toolName) : undefined
    if (!tool) return null
    const args = rebuildPlanArgs(step.args === undefined ? {} : step.args, tool)
    if (!args) return null
    const reason = step.reason === undefined ? undefined : cleanString(step.reason, 300)
    if (reason === null) return null
    steps.push({ tool: tool.name as AgentPlanStep['tool'], args, reason })
  }
  const clarification = value.clarification === undefined ? undefined : cleanString(value.clarification, 500)
  const refused = value.refused === undefined ? undefined : cleanString(value.refused, 500)
  if (clarification === null || refused === null) return null
  if (!steps.length && !clarification && !refused) return null

  let choices: AgentPlan['choices']
  if (value.choices !== undefined) {
    if (!Array.isArray(value.choices) || value.choices.length > 4) return null
    const cleanedChoices: NonNullable<AgentPlan['choices']> = []
    for (const item of value.choices) {
      const choice = asObject(item)
      if (!choice) return null
      const label = requiredString(choice.label, 120)
      const choiceValue = requiredString(choice.value, 300)
      const description = choice.description === undefined ? undefined : cleanString(choice.description, 300)
      if (!label || !choiceValue || description === null) return null
      cleanedChoices.push({ label, value: choiceValue, description })
    }
    choices = cleanedChoices
  }
  return { intent, steps, clarification, refused, choices }
}

// 未来计划用词：编号、日期、时长属于日程安排，不是过往成果，不做数字事实核验。
const FORWARD_PLAN_RE = /(?:建议|可以先|优先|安排|计划|今天|明天|后天|本周|下周|接下来|下一步|待办|提醒|预计|将要|将会|准备|需要)/
// 明确的过往经历标记；出现时即使是“今天完成了…”也照常核验数字。
const PAST_EXPERIENCE_RE = /(?:曾|已经|(?<![不])已|(?<![为解除])了|(?<!通)过|过去|之前|以往|去年|上月|上个月|期间|经历|经验|成果|业绩|成效|表现|的(?:实习|工作|项目|经历|岗位|研究|任职|论文|比赛))/

// 日期里的 01 与正文里的 1 指同一天，比对前统一去掉整数前导零。
function normalizeNumberToken(token: string): string {
  const percent = token.endsWith('%')
  const body = percent ? token.slice(0, -1) : token
  const [int, frac] = body.split('.')
  const stripped = int.replace(/^0+(?=\d)/, '')
  return `${frac === undefined ? stripped : `${stripped}.${frac}`}${percent ? '%' : ''}`
}

function hasUnsupportedExperienceClaim(reply: string, input: AgentConversationPayload): boolean {
  const claimCorpus = [
    ...input.facts.map(fact => `${fact.title} ${fact.org} ${fact.dateRange} ${fact.text}`),
    input.text,
    ...input.history.flatMap(turn => [turn.content]),
    ...input.observations.flatMap(observation => [observation.summary, ...(observation.bullets ?? [])]),
  ].join('\n')
  // 申请、日程与版本是用户自己的授权上下文：模型引用其中的日期/数量不算新增事实。
  // 这些字段只用于数字比对，不并入机构经历语料，避免把“投递过”误当成“任职于”。
  const numberCorpus = `${claimCorpus}\n${JSON.stringify(input.context)}`.normalize('NFKC')
  const corpusNumbers = new Set((numberCorpus.match(/\d+(?:\.\d+)?%?/g) ?? []).map(normalizeNumberToken))
  const personalAction = /(?:我|本人|我的)[^。！？\n]{0,100}(?:负责|参与|完成|主导|推动|实现|提升|降低|减少|增加|获得|发表|申请|实习|工作|任职|入职|加入|就职|供职|担任|做过|从事)/
  // 复用面试经历护栏，按句检查，避免长回复截断后绕过机构/个人经历核验。
  return reply.split(/(?<=[。！？\n])/).some(rawSentence => {
    const checked = validateInterviewTurn({
      evaluation: { score: 0, summary: rawSentence, strengths: [], issues: [], knowledgeGaps: [], suggestions: [] },
      nextQuestion: null,
      shouldEnd: true,
    }, { facts: input.facts, corpus: claimCorpus, claimCorpus, turn: 1, maxTurns: 1 })
    if (checked.error) return true
    if (!personalAction.test(rawSentence)) return false
    if (FORWARD_PLAN_RE.test(rawSentence) && !PAST_EXPERIENCE_RE.test(rawSentence)) return false
    // 去掉“1. 2. 3.”列表序号，避免把编号当成成果数字。
    const sentence = rawSentence.replace(/(^|[\s：:；;，,。])\d{1,2}[.、)．](?!\d)\s*/g, '$1')
    const normalized = sentence.normalize('NFKC')
    const numbers = normalized.match(/\d+(?:\.\d+)?%?/g) ?? []
    const quantities = normalized.match(/[零一二三四五六七八九十百千万亿两]+(?:成|倍|万元|亿元|万|亿|个|次|人|份|项|家|条|年|月|天|小时|分钟|元|公里|米|岁)/g) ?? []
    return numbers.some(value => !corpusNumbers.has(normalizeNumberToken(value))) || quantities.some(value => !numberCorpus.includes(value))
  })
}

export async function handleAgentConversation(
  input: AgentConversationPayload,
  deps: HandlerDeps,
): Promise<AgentConversationResponse> {
  const base: AgentConversationResponse = { mode: deps.mode, model: deps.model, reply: '', plan: null, questions: [] }
  const source = asObject(input)
  if (!source) return { ...base, error: '会话请求格式非法' }
  const rawLength = serializedLength(input)
  if (rawLength === null) return { ...base, error: '会话上下文格式非法' }
  if (rawLength > MAX_AGENT_INPUT_CHARS) return { ...base, error: '会话上下文超过上限，请缩短输入' }

  const text = requiredString(source.text, 2000)
  const context = rebuildContext(source.context)
  const tools = rebuildTools(source.tools)
  const facts = rebuildFacts(source.facts)
  if (!text) return { ...base, error: '会话消息为空' }
  if (!context) return { ...base, error: '会话上下文格式非法' }
  if (!tools) return { ...base, error: '工具目录格式非法' }
  if (!facts) return { ...base, error: '授权事实格式非法' }
  const history = rebuildHistory(source.history)
  const observations = rebuildObservations(source.observations, tools)
  if (!history) return { ...base, error: '会话历史格式非法' }
  if (!observations) return { ...base, error: '工具观察结果格式非法' }

  const payload: AgentConversationPayload = { text, context, tools, history, observations, facts }
  if (source.job !== undefined) {
    const rawJob = asObject(source.job)
    const id = rawJob ? requiredString(rawJob.id, 120) : null
    const company = rawJob ? requiredString(rawJob.company, 200) : null
    const title = rawJob ? requiredString(rawJob.title, 200) : null
    const jd = rawJob ? cleanString(rawJob.jd, 6000) : null
    if (!rawJob || !id || !company || !title || jd === null) return { ...base, error: '当前岗位上下文格式非法' }
    payload.job = { id, company, title, jd }
  }
  const userJson = JSON.stringify(payload)
  if (userJson.length > MAX_AGENT_INPUT_CHARS) return { ...base, error: '会话上下文超过上限，请缩短输入' }

  let result: ModelCallResult
  try {
    result = await deps.callModel('conversation', userJson)
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && 'status' in error) throw error
    return { ...base, error: '模型调用失败，请稍后重试' }
  }
  if (!result.ok) return { ...base, error: '模型调用失败，请稍后重试' }
  const parsed = parseModelJson(result.content)
  if (!parsed.ok) return { ...base, error: '模型输出不是有效 JSON' }
  const value = asObject(parsed.value)
  if (!value) return { ...base, error: '模型回复结构非法' }
  const reply = requiredString(value.reply, 4000)
  if (!reply) return { ...base, error: '模型回复为空' }
  // 计划是可选的执行指令，不是回复本身。结构或工具参数不合法的计划一律不执行，
  // 但不丢弃已通过事实护栏的文本答复；questions 同理降级为空数组。
  const plan = rebuildPlan(value.plan, tools)
  const questions = rebuildQuestions(value.questions) ?? []
  if (hasUnsupportedExperienceClaim(reply, payload)) return { ...base, error: '回复包含缺乏已授权事实支持的经历描述' }
  return { ...base, reply, plan, questions }
}

function rebuildAssessmentQuestions(raw: unknown, assessmentId: string): DynamicAssessment['questions'] | null {
  if (!Array.isArray(raw) || raw.length !== 5) return null
  const questions: DynamicAssessment['questions'] = []
  for (const [index, item] of raw.entries()) {
    const value = asObject(item)
    if (!value) return null
    const prompt = requiredString(value.prompt, 1000)
    const explanation = requiredString(value.explanation, 1200)
    const tag = requiredString(value.tag, 120)
    if (!prompt || !explanation || !tag || !Array.isArray(value.options) || value.options.length !== 4) return null
    const options = value.options.map(option => requiredString(option, 500))
    if (options.some(option => option === null) || new Set(options).size !== 4) return null
    if (typeof value.answerIndex !== 'number' || !Number.isInteger(value.answerIndex) || value.answerIndex < 0 || value.answerIndex > 3) return null
    questions.push({
      id: `${assessmentId}-q${index + 1}`,
      prompt,
      options: options as string[],
      answerIndex: value.answerIndex,
      explanation,
      tag,
    })
  }
  return questions
}

export async function handleDynamicAssessment(
  input: DynamicAssessmentPayload,
  deps: AssessmentHandlerDeps,
): Promise<DynamicAssessmentResponse> {
  const base: DynamicAssessmentResponse = { mode: deps.mode, model: deps.model, assessment: null }
  const source = asObject(input)
  if (!source) return { ...base, error: '测评请求格式非法' }
  const rawLength = serializedLength(input)
  if (rawLength === null) return { ...base, error: '测评上下文格式非法' }
  if (rawLength > MAX_ASSESSMENT_INPUT_CHARS) return { ...base, error: '测评上下文超过上限，请缩短输入' }

  const rawJob = asObject(source.job)
  const job = rawJob ? {
    id: requiredString(rawJob.id, 120),
    company: requiredString(rawJob.company, 200),
    title: requiredString(rawJob.title, 200),
  } : null
  const jd = requiredString(source.jd, 8000)
  const facts = rebuildFacts(source.facts)
  if (!job?.id || !job.company || !job.title) return { ...base, error: '目标岗位信息不完整' }
  if (!jd) return { ...base, error: '岗位 JD 为空' }
  if (!facts) return { ...base, error: '授权事实格式非法' }
  if (source.weakTopics !== undefined && !Array.isArray(source.weakTopics)) return { ...base, error: '薄弱知识点格式非法' }
  const weakTopics = (source.weakTopics ?? []).slice(0, 12).map(topic => requiredString(topic, 120))
  if (weakTopics.some(topic => topic === null)) return { ...base, error: '薄弱知识点格式非法' }
  const topics = [...new Set(weakTopics as string[])]

  const userJson = JSON.stringify({ job, jd, facts, weakTopics: topics })
  if (userJson.length > MAX_ASSESSMENT_INPUT_CHARS) return { ...base, error: '测评上下文超过上限，请缩短输入' }
  const callModel = deps.callModel as unknown as AssessmentCallModel
  let result: ModelCallResult
  try {
    result = await callModel('assessment', userJson)
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && 'status' in error) throw error
    return { ...base, error: '模型调用失败，请稍后重试' }
  }
  if (!result.ok) return { ...base, error: '模型调用失败，请稍后重试' }
  const parsed = parseModelJson(result.content)
  if (!parsed.ok) return { ...base, error: '模型输出不是有效 JSON' }
  const value = asObject(parsed.value)
  if (!value) return { ...base, error: '模型测评结构非法' }
  const assessmentId = `assessment-${crypto.randomUUID()}`
  const questions = rebuildAssessmentQuestions(value.questions, assessmentId)
  if (!questions) return { ...base, error: '模型测评题目不完整或格式非法' }
  return {
    ...base,
    assessment: {
      assessmentId,
      jobId: job.id,
      company: job.company,
      title: job.title,
      generatedAt: new Date().toISOString(),
      provider: deps.provider,
      model: deps.model,
      questions,
    },
  }
}
