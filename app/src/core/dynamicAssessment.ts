// 岗位专项测评的纯领域逻辑：最小输入、响应校验与本地确定性评分。
// 不发起请求，也不读写存储；固定原创练习题库不在此模块中。
import type { DynamicAssessment, DynamicAssessmentPayload, DynamicAssessmentResponse, DynamicExerciseQuestion, ModelFactInput } from './aiTypes'
import type { AppState, Application, Job, ResumeVersion } from './types'
import { sanitizeText } from './aiGuardrails'
import { resolveVersionFacts } from './jobMatch'
import { buildWeakTopicDigest } from './assessment'
import { exerciseStats } from './exercise'
import type { ExerciseAttempt } from './exercise'
import type { PracticeSession } from './practice'

export const DYNAMIC_ASSESSMENT_MAX_QUESTIONS = 5
export const DYNAMIC_ASSESSMENT_MAX_SETS_PER_SPACE = 12
const MAX_JD_LENGTH = 12000
const MAX_FACTS = 20
const MAX_WEAK_TOPICS = 12
const FACT_TYPES = new Set(['INTERNSHIP', 'EMPLOYMENT', 'PROJECT', 'ACADEMIC', 'RESEARCH', 'COMPETITION', 'SKILL', 'OTHER'])

export interface DynamicAssessmentSelection {
  applicationId?: string
  jobId?: string
  resumeVersionId?: string | null
}

export interface DynamicAssessmentContext {
  application: Application | null
  job: Job
  version: ResumeVersion | null
  isDemo: boolean
  payload: DynamicAssessmentPayload
}

export type DynamicAssessmentContextResult =
  | { ok: true; context: DynamicAssessmentContext }
  | { ok: false; error: string }

export type DynamicAssessmentValidation =
  | { ok: true; assessment: DynamicAssessment }
  | { ok: false; error: string }

export type DynamicAssessmentResponseValidation =
  | { ok: true; data: DynamicAssessmentResponse }
  | { ok: false; error: string }

function isObj(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function cleanText(v: unknown, max: number, multiline = false): string | null {
  if (typeof v !== 'string') return null
  const normalized = sanitizeText(v).replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ')
  const text = (multiline ? normalized.replace(/\n[ \t]+/g, '\n').replace(/\n{3,}/g, '\n\n') : normalized.replace(/\s+/g, ' ')).trim()
  if (!text) return null
  return text.slice(0, max)
}

function validId(v: unknown, max = 80): string | null {
  if (typeof v !== 'string' || !v.trim() || /[\u0000-\u001f\u007f]/.test(v)) return null
  return v.trim().slice(0, max)
}

function validTimestamp(v: unknown): string | null {
  return typeof v === 'string' && v.trim() && Number.isFinite(Date.parse(v)) ? v.trim().slice(0, 40) : null
}

function sameSpace(value: { isDemo?: boolean }, isDemo: boolean): boolean {
  return (value.isDemo === true) === isDemo
}

function frozenFactInput(version: ResumeVersion): ModelFactInput[] | null {
  if (!Array.isArray(version.contentSnapshot)) return null
  const facts: ModelFactInput[] = []
  for (const raw of version.contentSnapshot) {
    if (!isObj(raw)) return null
    const factId = validId(raw.factId, 40)
    const title = typeof raw.title === 'string' ? cleanText(raw.title, 300) ?? '' : null
    const org = typeof raw.org === 'string' ? cleanText(raw.org, 300) ?? '' : null
    const dateRange = typeof raw.dateRange === 'string' ? cleanText(raw.dateRange, 120) ?? '' : null
    const text = cleanText(raw.text, 4000)
    if (!factId || title === null || org === null || dateRange === null || !text || typeof raw.revision !== 'number'
      || !Number.isInteger(raw.revision) || raw.revision < 1 || !FACT_TYPES.has(String(raw.type))) return null
    facts.push({
      factId,
      revision: raw.revision,
      type: raw.type as ModelFactInput['type'],
      title,
      org,
      dateRange,
      text,
    })
  }
  return facts.slice(0, MAX_FACTS)
}

function normalizeWeakTopics(values: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const value of values) {
    if (typeof value !== 'string') continue
    const topic = sanitizeText(value).replace(/\s+/g, ' ').trim().slice(0, 120)
    const key = topic.normalize('NFKC').toLowerCase()
    if (!topic || seen.has(key)) continue
    seen.add(key)
    out.push(topic)
    if (out.length === MAX_WEAK_TOPICS) break
  }
  return out
}

// 申请必须绑定同岗位、同空间的冻结版本；未投递岗位可显式选择版本，或只发送 JD。
export function buildDynamicAssessmentContext(
  state: Pick<AppState, 'jobs' | 'versions' | 'applications'>,
  selection: DynamicAssessmentSelection,
  opts: { isDemo: boolean; weakTopics?: readonly string[] },
): DynamicAssessmentContextResult {
  if (!selection.applicationId && !selection.jobId) return { ok: false, error: '请先选择一条实际申请或一个岗位。' }
  let application: Application | null = null
  let job: Job | undefined
  if (selection.applicationId) {
    application = state.applications.find(a => a.id === selection.applicationId) ?? null
    if (!application) return { ok: false, error: '找不到所选申请，请刷新后重新选择。' }
    if (!sameSpace(application, opts.isDemo)) return { ok: false, error: '所选申请不属于当前演示/个人空间。' }
    job = state.jobs.find(j => j.id === application!.jobId)
    if (!job) return { ok: false, error: '申请绑定的岗位已不存在。' }
    if (selection.jobId && selection.jobId !== job.id) return { ok: false, error: '所选申请与岗位不一致。' }
    if (!application.resumeVersionId) return { ok: false, error: '该申请尚未绑定冻结简历版本，请先完成定制简历。' }
    if (selection.resumeVersionId && selection.resumeVersionId !== application.resumeVersionId) {
      return { ok: false, error: '必须使用申请绑定的简历版本，不能替换为其他版本。' }
    }
  } else {
    job = state.jobs.find(j => j.id === selection.jobId)
    if (!job) return { ok: false, error: '找不到所选岗位，请刷新后重新选择。' }
  }
  if (!sameSpace(job, opts.isDemo)) return { ok: false, error: '所选岗位不属于当前演示/个人空间。' }

  let version: ResumeVersion | null = null
  const versionId = application?.resumeVersionId ?? selection.resumeVersionId ?? null
  if (versionId) {
    version = state.versions.find(v => v.id === versionId) ?? null
    if (!version) return { ok: false, error: '绑定的简历版本已不存在。' }
    if (!sameSpace(version, opts.isDemo)) return { ok: false, error: '简历版本不属于当前演示/个人空间。' }
    if (version.jobId !== job.id) return { ok: false, error: '简历版本与岗位不一致，请选择该岗位的冻结版本。' }
  }

  const company = cleanText(job.company, 200)
  const title = cleanText(job.title, 200)
  const jd = cleanText(job.jdOriginal, MAX_JD_LENGTH, true)
  if (!company || !title) return { ok: false, error: '岗位缺少公司或职位名称，暂时不能生成。' }
  if (!jd) return { ok: false, error: '该岗位没有 JD 文本，请先补充岗位描述。' }

  let facts: ModelFactInput[] = []
  if (version) {
    const normalized = frozenFactInput(version)
    if (!normalized) return { ok: false, error: '冻结简历版本的事实结构不完整，未发送任何当前资料。' }
    // 与模拟面试一致：冻结快照 + 同 factId@revision 的已审核表达；绝不回查当前 ProfileFact。
    facts = resolveVersionFacts(version).slice(0, MAX_FACTS).map(f => ({
      factId: f.factId,
      revision: f.revision,
      type: f.type,
      title: sanitizeText(f.title).trim().slice(0, 300),
      org: sanitizeText(f.org).trim().slice(0, 300),
      dateRange: sanitizeText(f.dateRange).trim().slice(0, 120),
      text: sanitizeText(f.text).trim().slice(0, 4000),
    }))
  }

  return {
    ok: true,
    context: {
      application,
      job,
      version,
      isDemo: opts.isDemo,
      payload: {
        job: { id: job.id, company, title },
        jd,
        facts,
        weakTopics: normalizeWeakTopics(opts.weakTopics ?? []),
      },
    },
  }
}

// 练习记录没有 applicationId 的错题只按空间汇总，不伪装成某个申请的薄弱点。
export function buildDynamicAssessmentWeakTopics(
  sessions: readonly PracticeSession[],
  attempts: readonly ExerciseAttempt[],
  opts: { isDemo: boolean; applicationId?: string; jobId?: string; jobs: Job[] },
): string[] {
  const relevant = sessions.filter(s => s.isDemo === opts.isDemo
    && (!opts.applicationId || s.applicationId === opts.applicationId)
    && (!opts.jobId || s.jobId === opts.jobId))
  const digest = buildWeakTopicDigest(relevant, {
    jobs: opts.jobs,
    ...(opts.applicationId ? { applicationId: opts.applicationId } : {}),
    isDemo: opts.isDemo,
  })
  const counts = new Map(digest.topics.map(t => [t.gap, t.count]))
  const spaceAttempts = attempts.filter(a => a.isDemo === opts.isDemo)
  for (const { tag, count } of exerciseStats(spaceAttempts).wrongTags) {
    counts.set(tag, (counts.get(tag) ?? 0) + count)
  }
  return normalizeWeakTopics([...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([topic]) => topic))
}

function normalizeQuestion(v: unknown): DynamicExerciseQuestion | null {
  if (!isObj(v)) return null
  const id = validId(v.id, 120)
  const prompt = cleanText(v.prompt, 1200)
  const explanation = cleanText(v.explanation, 2000)
  const tag = cleanText(v.tag, 80)
  if (!id || !prompt || !explanation || !tag || !Array.isArray(v.options)
    || v.options.length !== 4
    || typeof v.answerIndex !== 'number' || !Number.isInteger(v.answerIndex)
    || v.answerIndex < 0 || v.answerIndex >= v.options.length) return null
  const options: string[] = []
  const seen = new Set<string>()
  for (const raw of v.options) {
    const option = cleanText(raw, 400)
    if (!option) return null
    const key = option.normalize('NFKC').toLowerCase()
    if (seen.has(key)) return null
    seen.add(key)
    options.push(option)
  }
  return { id, prompt, options, answerIndex: v.answerIndex, explanation, tag }
}

export function validateDynamicAssessment(v: unknown, expected?: DynamicAssessmentPayload): DynamicAssessmentValidation {
  if (!isObj(v)) return { ok: false, error: '生成的测评结构不完整。' }
  const assessmentId = validId(v.assessmentId)
  const jobId = validId(v.jobId, 40)
  const company = cleanText(v.company, 200)
  const title = cleanText(v.title, 200)
  const generatedAt = validTimestamp(v.generatedAt)
  if (!assessmentId || !jobId || !company || !title || !generatedAt) return { ok: false, error: '生成的测评缺少有效标识、岗位或时间。' }
  if (v.provider !== 'ai' && v.provider !== 'mock') return { ok: false, error: '生成的测评来源标识无效。' }
  if (v.model !== null && typeof v.model !== 'string') return { ok: false, error: '生成的测评模型标识无效。' }
  if (!Array.isArray(v.questions) || v.questions.length !== DYNAMIC_ASSESSMENT_MAX_QUESTIONS) {
    return { ok: false, error: `生成的题目数量必须恰好为 ${DYNAMIC_ASSESSMENT_MAX_QUESTIONS} 题。` }
  }
  const questions = v.questions.map(normalizeQuestion)
  if (questions.some(q => !q)) return { ok: false, error: '生成题目存在空选项、重复选项或无效答案。' }
  const normalizedQuestions = questions as DynamicExerciseQuestion[]
  if (new Set(normalizedQuestions.map(q => q.id)).size !== normalizedQuestions.length) {
    return { ok: false, error: '生成题目存在重复编号。' }
  }
  if (expected && (jobId !== expected.job.id || company !== expected.job.company || title !== expected.job.title)) {
    return { ok: false, error: '生成结果与所选岗位不一致，已拒绝保存。' }
  }
  return {
    ok: true,
    assessment: {
      assessmentId, jobId, company, title, generatedAt,
      provider: v.provider,
      model: typeof v.model === 'string' ? v.model.slice(0, 120) : null,
      questions: normalizedQuestions,
    },
  }
}

export function validateDynamicAssessmentResponse(v: unknown, expected?: DynamicAssessmentPayload): DynamicAssessmentResponseValidation {
  if (!isObj(v) || (v.mode !== 'real' && v.mode !== 'mock' && v.mode !== 'unavailable')) {
    return { ok: false, error: '智能服务返回了无法识别的测评结果。' }
  }
  if (v.model !== null && typeof v.model !== 'string') return { ok: false, error: '智能服务返回的模型标识无效。' }
  if (v.assessment === null) {
    const error = typeof v.error === 'string' && v.error.trim() ? v.error.trim().slice(0, 500) : undefined
    return { ok: true, data: { mode: v.mode, model: typeof v.model === 'string' ? v.model.slice(0, 120) : null, assessment: null, ...(error ? { error } : {}) } }
  }
  const checked = validateDynamicAssessment(v.assessment, expected)
  if (!checked.ok) return checked
  if ((v.mode === 'mock') !== (checked.assessment.provider === 'mock')) {
    return { ok: false, error: '智能服务返回的来源模式与测评标识不一致。' }
  }
  if (v.mode === 'unavailable') return { ok: false, error: '智能服务当前不可用，未保存任何测评。' }
  return {
    ok: true,
    data: {
      mode: v.mode,
      model: typeof v.model === 'string' ? v.model.slice(0, 120) : null,
      assessment: checked.assessment,
      ...(typeof v.error === 'string' && v.error.trim() ? { error: v.error.trim().slice(0, 500) } : {}),
    },
  }
}

export interface DynamicAssessmentAnswer {
  questionId: string
  selectedIndex: number | null
}

export interface DynamicAssessmentGrade {
  answers: DynamicAssessmentAnswer[]
  total: number
  correctCount: number
  score: number
  wrongQuestionIds: string[]
  wrongTags: string[]
  completedAt: string
}

// 只按题目 answerIndex 评分；缺失、未知题号、小数与越界选项都计为未答/错误。
export function gradeDynamicAssessment(
  assessment: DynamicAssessment,
  responses: Readonly<Record<string, number | null>>,
  completedAt: string,
): DynamicAssessmentGrade {
  if (!validTimestamp(completedAt)) throw new Error('评分时间无效。')
  const answers = assessment.questions.map(question => {
    const raw = responses[question.id]
    const selectedIndex = typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 && raw < question.options.length
      ? raw
      : null
    return { questionId: question.id, selectedIndex, correct: selectedIndex === question.answerIndex, tag: question.tag }
  })
  const correctCount = answers.filter(a => a.correct).length
  const publicAnswers: DynamicAssessmentAnswer[] = answers.map(a => ({ questionId: a.questionId, selectedIndex: a.selectedIndex }))
  return {
    answers: publicAnswers,
    total: answers.length,
    correctCount,
    score: answers.length ? Math.round(correctCount / answers.length * 100) : 0,
    wrongQuestionIds: answers.filter(a => !a.correct).map(a => a.questionId),
    wrongTags: [...new Set(answers.filter(a => !a.correct).map(a => a.tag))],
    completedAt,
  }
}
