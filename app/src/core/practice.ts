// 模拟面试：本地规则为离线/演示降级方案；可选的 Mock AI / 真实 DeepSeek 每轮只发起一次请求。
// 不 sleep、不伪造思考延迟；模型只产出候选评价与追问，数据仍由用户确认保存。
import type { AppState, Application, Job, ResumeVersion } from './types'
import type { InterviewHistoryTurn, InterviewMode, InterviewTurnPayload } from './aiTypes'
import { analyzeJobMatch, resolveVersionFacts, type VersionFact } from './jobMatch'

export const PRACTICE_LABEL = '基础练习 · 不调用智能服务'
export const PRACTICE_STORAGE_KEY = 'offerpilot.practice.v1'
export const PRACTICE_MAX_TURNS = 5

export type PracticeProvider = 'RULE' | 'MOCK' | 'MODEL'
export type PracticeDifficulty = 'basic' | 'standard' | 'deep'
export type PracticeMode = 'hr' | 'business' | 'project'

export interface PracticeQuestion {
  id: string
  text: string
  focus: string
  factId?: string
  factRevision?: number
  source: 'RULE' | 'MOCK' | 'MODEL'
}

export interface PracticeCheck {
  label: string
  pass: boolean
  hint: string
}

export interface PracticeEvaluation {
  score: number
  checks: PracticeCheck[]
  issues: string[]
  summary: string
  strengths?: string[]
  knowledgeGaps?: string[]
  suggestions?: string[]
}

export interface PracticeAnswer {
  questionId: string
  text: string
  submittedAt: string
  evaluation: PracticeEvaluation
  provider?: PracticeProvider
}

export interface PracticeFeedback {
  overall: number
  summary: string
  items: { questionId: string; score: number; issues: string[] }[]
}

export interface PracticeReview {
  summary: string
  knowledgeGaps: string[]
  reviewOrder: string[]
  drills: { gap: string; question: string }[]
  source: 'LOCAL_FROM_FEEDBACK'
  generatedAt: string
}

export interface PracticeSession {
  sessionId: string
  applicationId: string
  jobId: string
  resumeVersionId: string
  mode: PracticeMode
  provider: PracticeProvider
  difficulty: PracticeDifficulty
  maxTurns: number
  questions: PracticeQuestion[]
  answers: PracticeAnswer[]
  feedback: PracticeFeedback
  knowledgeGaps: string[]
  review?: PracticeReview
  startedAt: string
  completedAt: string | null
  isDemo: boolean
}

export interface PracticeContext {
  application: Application
  job: Job
  version: ResumeVersion
  isDemo: boolean
}

export type PracticeContextResult =
  | { ok: true; context: PracticeContext }
  | { ok: false; error: string }

export const PRACTICE_MODES: { key: PracticeMode; label: string; focus: string }[] = [
  { key: 'business', label: '专业知识面试', focus: '岗位要求、专业知识与证据匹配' },
  { key: 'project', label: '项目经历深挖', focus: 'STAR、贡献边界与结果' },
  { key: 'hr', label: '综合模拟面试', focus: '动机、行为、表达与稳定性' },
]

export const PRACTICE_DIFFICULTIES: { key: PracticeDifficulty; label: string; focus: string }[] = [
  { key: 'basic', label: '基础', focus: '验证基本事实与表达' },
  { key: 'standard', label: '标准', focus: '接近常规面试强度' },
  { key: 'deep', label: '深度追问', focus: '要求反例、边界与取舍' },
]

export function practiceModeLabel(mode: PracticeMode): string {
  return PRACTICE_MODES.find(m => m.key === mode)?.label ?? mode
}

export function practiceDifficultyLabel(d: PracticeDifficulty): string {
  return PRACTICE_DIFFICULTIES.find(x => x.key === d)?.label ?? d
}

export function practiceProviderLabel(provider: PracticeProvider): string {
  if (provider === 'MODEL') return '智能面试'
  if (provider === 'MOCK') return '示例对话 · 未调用模型'
  return '基础练习 · 本地规则'
}

export function practiceProviderNote(provider: PracticeProvider): string {
  if (provider === 'MODEL') return '每轮回答最多调用一次智能服务；返回内容为候选评价，不代表企业结论。'
  if (provider === 'MOCK') return '走完整流程，但由本地示例生成，不代表真实模型质量。'
  return '基础练习：不联网、不调用模型；评分是确定性检查。'
}

export interface PracticeProviderSummary {
  kind: 'single' | 'mixed' | 'unknown'
  label: string
  note: string
  tone: 'info' | 'warn' | 'muted'
  counts: Record<PracticeProvider, number>
  unknown: number
  total: number
}

// 会话来源只能由逐题真实 provider 汇总；不按模式、是否发过请求或首/末题推断。
export function summarizePracticeProviders(session: Pick<PracticeSession, 'answers'>): PracticeProviderSummary {
  const counts: Record<PracticeProvider, number> = { RULE: 0, MOCK: 0, MODEL: 0 }
  let unknown = 0
  for (const a of session.answers) {
    if (a.provider === 'RULE' || a.provider === 'MOCK' || a.provider === 'MODEL') counts[a.provider]++
    else unknown++
  }
  const total = session.answers.length
  if (!total) {
    return {
      kind: 'unknown', label: '未知来源', tone: 'muted',
      note: '尚无逐题来源记录，无法判定。',
      counts, unknown, total,
    }
  }
  const known = (['MODEL', 'MOCK', 'RULE'] as PracticeProvider[]).filter(p => counts[p] > 0)
  if (!unknown && known.length === 1) {
    const provider = known[0]
    return {
      kind: 'single', label: practiceProviderLabel(provider), tone: provider === 'MODEL' ? 'info' : provider === 'MOCK' ? 'warn' : 'muted',
      note: practiceProviderNote(provider), counts, unknown, total,
    }
  }
  if (!known.length) {
    return {
      kind: 'unknown', label: '未知来源', tone: 'muted',
      note: `${total} 题均缺少来源记录，无法判定。`,
      counts, unknown, total,
    }
  }
  const parts: string[] = []
  if (counts.MODEL) parts.push(`${counts.MODEL}/${total} 轮智能生成`)
  if (counts.MOCK) parts.push(`${counts.MOCK}/${total} 轮示例生成`)
  if (counts.RULE) parts.push(`${counts.RULE}/${total} 轮基础规则`)
  if (unknown) parts.push(`${unknown}/${total} 轮来源未知`)
  return {
    kind: 'mixed', label: `混合模式 · ${parts.join(' · ')}`,
    tone: counts.MODEL ? 'info' : counts.MOCK ? 'warn' : 'muted',
    note: '按每题实际来源统计；基础规则与示例生成不计为智能服务。',
    counts, unknown, total,
  }
}

export function practiceAnswerProviderLabel(provider?: PracticeProvider): string {
  return provider ? practiceProviderLabel(provider) : '未知来源'
}

export function practiceModeToInterviewMode(mode: PracticeMode): InterviewMode {
  if (mode === 'business') return 'knowledge'
  if (mode === 'project') return 'project'
  return 'mixed'
}

export function validatePracticeContext(
  state: Pick<AppState, 'jobs' | 'versions' | 'applications'>,
  input: { applicationId: string; jobId?: string; resumeVersionId?: string },
): PracticeContextResult {
  const application = state.applications.find(a => a.id === input.applicationId)
  if (!application) return { ok: false, error: `找不到申请 ${input.applicationId}。` }
  if (!application.resumeVersionId) return { ok: false, error: '这条申请没有绑定简历版本，不能开始模拟面试。' }
  if (input.jobId && input.jobId !== application.jobId) {
    return { ok: false, error: `申请 ${application.id} 绑定岗位 ${application.jobId}，与传入岗位 ${input.jobId} 不一致。` }
  }
  if (input.resumeVersionId && input.resumeVersionId !== application.resumeVersionId) {
    return { ok: false, error: `申请 ${application.id} 绑定版本 ${application.resumeVersionId}，与传入版本 ${input.resumeVersionId} 不一致。` }
  }
  const job = state.jobs.find(j => j.id === application.jobId)
  if (!job) return { ok: false, error: `申请绑定的岗位 ${application.jobId} 已不存在。` }
  const version = state.versions.find(v => v.id === application.resumeVersionId)
  if (!version) return { ok: false, error: `申请绑定的简历版本 ${application.resumeVersionId} 已不存在。` }
  if (version.jobId !== job.id) {
    return { ok: false, error: `跨岗位版本：版本 ${version.id} 绑定 ${version.jobId ?? '母版'}，申请岗位为 ${job.id}；请先绑定该岗位的定制版本。` }
  }
  const flags = [application.isDemo === true, job.isDemo === true, version.isDemo === true]
  if (flags.some(Boolean) && !flags.every(Boolean)) {
    return { ok: false, error: '申请、岗位与版本的演示身份不一致，已拒绝开始练习；请先检查数据来源。' }
  }
  return {
    ok: true,
    context: { application, job, version, isDemo: flags.every(Boolean) },
  }
}

const PROJECT_FACT_PRIORITY: Record<string, number> = {
  PROJECT: 0, RESEARCH: 1, INTERNSHIP: 2, EMPLOYMENT: 3,
}

// 项目深挖只从项目/科研/实习/工作中选项，绝不把教育经历当成项目。
function projectCandidates(facts: VersionFact[]): VersionFact[] {
  return facts
    .filter(f => f.type in PROJECT_FACT_PRIORITY)
    .sort((a, b) => PROJECT_FACT_PRIORITY[a.type] - PROJECT_FACT_PRIORITY[b.type])
}

function primaryFact(facts: VersionFact[], mode: PracticeMode): VersionFact | undefined {
  if (mode === 'project') return projectCandidates(facts)[0]
  if (mode === 'business') {
    return facts.find(f => f.type === 'INTERNSHIP' || f.type === 'EMPLOYMENT')
      ?? projectCandidates(facts)[0]
      ?? facts[0]
  }
  return facts[0]
}

function secondaryFact(facts: VersionFact[], primary: VersionFact | undefined, mode: PracticeMode): VersionFact | undefined {
  const pool = mode === 'project' ? projectCandidates(facts) : facts
  if (mode === 'project') {
    const focused = pool.filter(f => f.type === 'PROJECT' || f.type === 'RESEARCH')
    if (focused.length > 1) return focused.find(f => f.factId !== primary?.factId) ?? primary
    return primary
  }
  return pool.find(f => f.factId !== primary?.factId) ?? primary
}

function questionForFact(id: string, text: string, focus: string, fact: VersionFact): PracticeQuestion {
  return { id, text, focus, factId: fact.factId, factRevision: fact.revision, source: 'RULE' }
}

export function buildPracticeQuestions(job: Job, version: ResumeVersion, mode: PracticeMode): PracticeQuestion[] {
  const facts = resolveVersionFacts(version)
  const match = analyzeJobMatch(job, version)
  const primary = primaryFact(facts, mode)
  const secondary = secondaryFact(facts, primary, mode)
  const gap = [...match.missing, ...match.partial][0]
  const gapEvidence = gap?.evidence[0]
  const questions: PracticeQuestion[] = [
    {
      id: 'q1',
      text: `请用 2 分钟介绍自己，并说明为什么申请 ${job.company} 的 ${job.title}。`,
      focus: '动机、岗位理解与表达结构',
      source: 'RULE',
    },
  ]

  if (mode === 'business' && gap) {
    questions.push({
      id: 'q2',
      text: `JD 要求「${gap.text}」。你的版本里${gap.level === 'MISSING' ? '没有直接证据' : '只有部分证据'}。请诚实说明你能做到什么、还缺什么、准备如何补齐。`,
      focus: '岗位缺口与诚实边界',
      ...(gapEvidence ? { factId: gapEvidence.factId, factRevision: gapEvidence.revision } : {}),
      source: 'RULE',
    })
  } else if (primary) {
    const prompt = mode === 'project'
      ? `你在「${primary.title}」中具体负责什么？请按 STAR 说明背景、你的独立动作与结果。`
      : `请讲一段你最有代表性的经历「${primary.title}」，重点说明你独立做了什么、结果如何。`
    questions.push(questionForFact('q2', prompt, mode === 'project' ? '项目贡献与 STAR' : '代表经历与个人贡献', primary))
  } else {
    questions.push({ id: 'q2', text: `你为什么认为自己能胜任 ${job.title}？请用一条可核对经历说明。`, focus: '岗位胜任力', source: 'RULE' })
  }

  if (primary) {
    questions.push(questionForFact(
      'q3',
      `「${primary.title}」的结果如何衡量？基线、样本、口径和验证方式分别是什么？没有数据请直接说明。`,
      '量化结果与数据口径',
      primary,
    ))
  } else {
    questions.push({ id: 'q3', text: '你做过的事情里，哪一个结果最可验证？请给出基线和结果。', focus: '量化结果', source: 'RULE' })
  }

  if (gap && mode !== 'business') {
    questions.push({
      id: 'q4',
      text: `岗位要求「${gap.text}」在你的版本中${gap.level === 'MISSING' ? '没有直接证据' : '证据不完整'}。如果面试官追问，你会如何诚实回答并给出补齐计划？`,
      focus: '缺口诚实度与学习计划',
      ...(gapEvidence ? { factId: gapEvidence.factId, factRevision: gapEvidence.revision } : {}),
      source: 'RULE',
    })
  } else if (secondary) {
    questions.push(questionForFact(
      'q4',
      `如果面试官追问「${secondary.title}」中最难的一项决策，你会怎么讲？请说明备选方案和取舍。`,
      '决策质量与取舍',
      secondary,
    ))
  } else {
    questions.push({ id: 'q4', text: '讲一次你和团队意见不一致的经历，你如何推动结论？', focus: '协作与判断', source: 'RULE' })
  }

  if (secondary) {
    questions.push(questionForFact(
      'q5',
      `如果重新做一次「${secondary.title}」，你会保留什么、砍掉什么？为什么？`,
      '复盘能力与岗位迁移',
      secondary,
    ))
  } else {
    questions.push({ id: 'q5', text: `如果入职 ${job.company}，你前 30 天会优先验证什么？`, focus: '岗位理解与计划', source: 'RULE' })
  }

  return questions
}

export function evaluatePracticeAnswer(question: PracticeQuestion, rawAnswer: string): PracticeEvaluation {
  const answer = rawAnswer.trim()
  const length = answer.length
  const structure = STRUCTURE_RE.test(answer)
  const numbers = /\d/.test(answer)
  const ownership = OWNER_RE.test(answer)
  const boundary = BOUNDARY_RE.test(answer)
  const remediation = REMEDIATION_RE.test(answer)
  const honesty = HONESTY_RE.test(answer)
  const hasGapLanguage = GAP_QUESTION_RE.test(question.text)
  // 说了边界/补齐计划与直接说“不知道”同等有效，不要求用户复述关键词。
  const gapHandled = honesty || boundary || remediation

  let score = 45
  if (structure) score += 15
  if (numbers) score += 12
  if (ownership) score += 10
  if (gapHandled) score += 5
  if (remediation) score += 3
  if (length >= 120) score += 8
  if (length < 30) score -= 12
  score = Math.round(Math.min(95, Math.max(25, score)))

  const checks: PracticeCheck[] = [
    { label: '结构', pass: structure, hint: '用背景-任务-行动-结果组织，避免流水账。' },
    { label: '数字/口径', pass: numbers, hint: '给出基线、样本、周期或结果；没有数据要如实说明。' },
    { label: '个人贡献', pass: ownership, hint: '明确你独立负责的动作和决策，不用“我们”包住所有工作。' },
    {
      label: hasGapLanguage ? '诚实边界' : '诚实与反思',
      pass: gapHandled || (hasGapLanguage && numbers),
      hint: '不会的不要编；说明已知边界和补齐路径。',
    },
  ]
  const issues: string[] = []
  if (!structure) issues.push('缺少清晰的背景-任务-行动-结果结构。')
  if (!numbers) issues.push('没有数字、基线或口径，结果不可验证。')
  if (!ownership) issues.push('个人贡献边界不清，听不出哪些是你独立做的。')
  if (hasGapLanguage && !gapHandled && !numbers) issues.push('面对岗位缺口时没有说明边界或补齐计划。')
  if (length < 30) issues.push('回答过短，信息量不足以支撑判断。')
  if (!issues.length) issues.push('这一题的可核对信息较完整；面试前再核对数字口径即可。')

  const summary = score >= 75
    ? '结构、证据和边界都较完整，可以进入口头压测。'
    : score >= 55
      ? '有可用素材，但还需要补数字、个人贡献或结构。'
      : '目前更像概述，建议先用 STAR 重写一条事实证据。'

  const knowledgeGaps: string[] = []
  if (!structure) knowledgeGaps.push('STAR 结构完整性')
  if (!numbers) knowledgeGaps.push('量化结果与指标口径')
  if (!ownership) knowledgeGaps.push('个人贡献边界')
  if (hasGapLanguage && !gapHandled) knowledgeGaps.push('岗位缺口与补齐计划')
  if (length < 30) knowledgeGaps.push('表达完整度')

  return { score, checks, issues, summary, knowledgeGaps }
}

export function buildPracticeFeedback(answers: PracticeAnswer[]): PracticeFeedback {
  if (!answers.length) return { overall: 0, summary: '尚未提交回答。', items: [] }
  const items = answers.map(a => ({ questionId: a.questionId, score: a.evaluation.score, issues: a.evaluation.issues }))
  const overall = Math.round(items.reduce((sum, i) => sum + i.score, 0) / items.length)
  const summary = overall >= 75
    ? '整体回答有结构、有证据；下一步是控制时长并准备追问。'
    : overall >= 55
      ? '整体可用，但数字与个人贡献仍是最容易失分的两项。'
      : '整体偏概述；建议先回到简历诊断，把每条证据补到可追问。'
  return { overall, summary, items }
}

export function createPracticeSession(input: {
  context: PracticeContext
  mode: PracticeMode
  questions: PracticeQuestion[]
  provider?: PracticeProvider
  difficulty?: PracticeDifficulty
  maxTurns?: number
  now?: string
}): PracticeSession {
  const now = input.now ?? new Date().toISOString()
  const sessionId = `practice-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  return {
    sessionId,
    applicationId: input.context.application.id,
    jobId: input.context.job.id,
    resumeVersionId: input.context.version.id,
    mode: input.mode,
    provider: input.provider ?? 'RULE',
    difficulty: input.difficulty ?? 'standard',
    maxTurns: input.maxTurns ?? Math.max(1, input.questions.length || PRACTICE_MAX_TURNS),
    questions: input.questions,
    answers: [],
    feedback: buildPracticeFeedback([]),
    knowledgeGaps: [],
    startedAt: now,
    completedAt: null,
    isDemo: input.context.isDemo,
  }
}

function mergeGaps(previous: string[], next: unknown): string[] {
  if (!Array.isArray(next)) return previous
  const seen = new Set(previous)
  const out = [...previous]
  for (const g of next) {
    if (typeof g !== 'string') continue
    const text = g.trim().slice(0, 120)
    if (!text || seen.has(text)) continue
    seen.add(text)
    out.push(text)
  }
  return out.slice(0, 20)
}

export function appendPracticeAnswer(
  session: PracticeSession,
  input: { questionId: string; text: string; now?: string },
): PracticeSession {
  const now = input.now ?? new Date().toISOString()
  const question = session.questions.find(q => q.id === input.questionId)
  const evaluation = evaluatePracticeAnswer(
    question ?? { id: input.questionId, text: '', focus: '', source: 'RULE' },
    input.text,
  )
  const answers = [
    ...session.answers.filter(a => a.questionId !== input.questionId),
    { questionId: input.questionId, text: input.text.trim(), submittedAt: now, evaluation, provider: 'RULE' as const },
  ]
  const completedAt = answers.length >= session.maxTurns ? now : null
  return {
    ...session,
    answers,
    feedback: buildPracticeFeedback(answers),
    knowledgeGaps: mergeGaps(session.knowledgeGaps, evaluation.knowledgeGaps),
    completedAt,
  }
}

export interface InterviewTurnApplyInput {
  questionId: string
  text: string
  provider: PracticeProvider
  evaluation: PracticeEvaluation
  nextQuestion?: PracticeQuestion | null
  shouldEnd?: boolean
  now?: string
}

// 应用一轮 AI/Mock 评价与追问：仍然只写入独立的 practice 数据，不触碰 ProfileFact/ResumeVersion/Application。
export function applyInterviewTurn(session: PracticeSession, input: InterviewTurnApplyInput): PracticeSession {
  const now = input.now ?? new Date().toISOString()
  const answers: PracticeAnswer[] = [
    ...session.answers.filter(a => a.questionId !== input.questionId),
    {
      questionId: input.questionId,
      text: input.text.trim(),
      submittedAt: now,
      evaluation: { ...input.evaluation, checks: input.evaluation.checks ?? [] },
      provider: input.provider,
    },
  ]
  const questions = [...session.questions]
  if (input.nextQuestion && answers.length < session.maxTurns && !questions.some(q => q.id === input.nextQuestion!.id)) {
    questions.push({ ...input.nextQuestion, id: `q${questions.length + 1}` })
  }
  const completedAt = input.shouldEnd || answers.length >= session.maxTurns ? now : null
  return {
    ...session,
    questions,
    answers,
    feedback: buildPracticeFeedback(answers),
    knowledgeGaps: mergeGaps(session.knowledgeGaps, input.evaluation.knowledgeGaps),
    completedAt,
  }
}

export function buildInterviewTurnPayload(
  session: PracticeSession,
  job: Job,
  version: ResumeVersion,
  input: { question: string; answer: string },
): InterviewTurnPayload {
  const facts = resolveVersionFacts(version).map(f => ({
    factId: f.factId, revision: f.revision, type: f.type,
    title: f.title, org: f.org, dateRange: f.dateRange, text: f.text,
  }))
  const history: InterviewHistoryTurn[] = session.answers.slice(-5).map(a => {
    const q = session.questions.find(x => x.id === a.questionId)
    return {
      question: q?.text ?? '',
      answer: a.text,
      score: a.evaluation.score,
      summary: a.evaluation.summary,
      knowledgeGaps: a.evaluation.knowledgeGaps ?? [],
    }
  }).filter(h => h.question && h.answer)
  return {
    job: { company: job.company, title: job.title },
    jd: job.jdOriginal,
    facts,
    mode: practiceModeToInterviewMode(session.mode),
    difficulty: session.difficulty,
    question: input.question,
    answer: input.answer,
    turn: session.answers.length + 1,
    maxTurns: session.maxTurns,
    history,
  }
}

function drillForGap(gap: string, jobTitle?: string): string {
  const target = jobTitle ? ` ${jobTitle} ` : '目标岗位'
  if (gap === '量化结果与指标口径') return '选一条最相关的经历，补齐基线、样本、统计口径和结果；没有数据就写 [待补充] 与获取方式。'
  if (gap === '个人贡献边界') return '用“我负责/我决定/我推动”重写一条经历，逐句区分团队成果与个人动作。'
  if (gap === '岗位缺口与补齐计划') return `针对${target}要求的缺口，先说明已知边界，再给一个可验证的补齐动作与时间点。`
  if (gap === 'STAR 结构完整性') return '用背景-任务-行动-结果四句话复述同一段经历，控制在 90 秒内。'
  if (gap === '表达完整度') return '把回答扩成“目标-动作-结果-复盘”四段，每段至少一句可核对信息。'
  if (gap === '项目细节与证据') return '对照版本快照，挑一个项目讲清技术/方法、你的独立动作和可验证结果。'
  if (gap === '岗位专业深度') return `围绕${target}的 JD 要求，准备一个原理、一个适用边界和一个反例。`
  return `针对「${gap}」准备一个具体案例，并说明它与${target}要求的关系。`
}

export function buildPracticeReview(session: PracticeSession, opts: { job?: Job; now?: string } = {}): PracticeReview {
  const now = opts.now ?? new Date().toISOString()
  const gaps = session.knowledgeGaps.length
    ? session.knowledgeGaps
    : mergeGaps([], session.answers.flatMap(a => a.evaluation.knowledgeGaps ?? []))
  const counts = new Map<string, number>()
  for (const a of session.answers) {
    for (const g of a.evaluation.knowledgeGaps ?? []) counts.set(g, (counts.get(g) ?? 0) + 1)
  }
  const reviewOrder = [...gaps].sort((a, b) => (counts.get(b) ?? 0) - (counts.get(a) ?? 0))
  const drills = reviewOrder.slice(0, 6).map(gap => ({ gap, question: drillForGap(gap, opts.job?.title) }))
  const answered = session.answers.length
  const summary = answered
    ? `${session.feedback.summary} 本次共 ${answered} 题，识别 ${gaps.length} 个薄弱知识点；复习清单由已有逐题反馈本地汇总，未额外调用智能服务。`
    : '尚未提交回答，暂无复习总结。'
  return {
    summary,
    knowledgeGaps: gaps,
    reviewOrder,
    drills,
    source: 'LOCAL_FROM_FEEDBACK',
    generatedAt: now,
  }
}

export function endPracticeSession(session: PracticeSession, opts: { job?: Job; now?: string } = {}): PracticeSession {
  const now = opts.now ?? new Date().toISOString()
  const completed = { ...session, completedAt: session.completedAt ?? now }
  return { ...completed, review: buildPracticeReview(completed, { job: opts.job, now }) }
}

const STRUCTURE_RE = /(背景|情境|任务|行动|结果|首先|其次|最后|因为|所以|第一|第二|S[：:]|T[：:]|A[：:]|R[：:])/
const OWNER_RE = /(我负责|我主导|我推动|我设计|我搭建|我分析|我完成|我参与|我牵头|我发起|我提出|我决策|我协调|我落地|我实现|我撰写|独立负责|个人负责|独立完成|我独立|由我|亲自)/
const BOUNDARY_RE = /(边界|分工|取舍|范围|不是我|不负责|无法|做不到|不会|尚未|还没有|没接触|没做过|能力不足|风险|限制|局限)/
const REMEDIATION_RE = /(计划|接下来|后续|补齐|补足|学习|报名|练习|请教|复盘|验证|先做|分阶段|尽快)/
const HONESTY_RE = /(记不清|没有统计|没有埋点|不确定|待确认|不了解|没做过|缺少|不足|没有数据)/
const GAP_QUESTION_RE = /(缺口|不足|没有直接证据|补齐|学习计划|缺什么|能力边界|诚实边界|追问|如何补齐)/