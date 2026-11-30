// 模拟面试练习数据使用独立命名空间，不进入核心 AppState，也不触发 demo/personal 迁移。
// v2 在原结构上增加 provider / difficulty / 知识薄弱点 / 复习；v1 旧记录在读取时安全迁移。
import {
  PRACTICE_STORAGE_KEY,
  PRACTICE_MAX_TURNS,
  buildPracticeFeedback,
  type PracticeAnswer,
  type PracticeCheck,
  type PracticeDifficulty,
  type PracticeEvaluation,
  type PracticeFeedback,
  type PracticeMode,
  type PracticeProvider,
  type PracticeQuestion,
  type PracticeReview,
  type PracticeSession,
} from './practice'

export interface PracticeStoreRead {
  ok: boolean
  sessions: PracticeSession[]
  error?: string
}

interface PracticeStoreData {
  version: 2
  sessions: PracticeSession[]
}

const STORE_VERSION = 2

function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

function isObj(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function str(v: unknown, max = 4000): string | null {
  return typeof v === 'string' ? v.slice(0, max) : null
}

function strList(v: unknown, max = 8, maxLen = 240): string[] {
  if (!Array.isArray(v)) return []
  return v.filter((x): x is string => typeof x === 'string' && !!x.trim()).slice(0, max).map(x => x.trim().slice(0, maxLen))
}

function normalizeMode(v: unknown): PracticeMode | null {
  return v === 'hr' || v === 'business' || v === 'project' ? v : null
}

function normalizeProvider(v: unknown): PracticeProvider {
  return v === 'MOCK' || v === 'MODEL' ? v : 'RULE'
}

function normalizeDifficulty(v: unknown): PracticeDifficulty {
  return v === 'basic' || v === 'deep' ? v : 'standard'
}

function normalizeQuestion(v: unknown): PracticeQuestion | null {
  if (!isObj(v)) return null
  const id = str(v.id, 40)
  const text = str(v.text, 1000)
  const focus = str(v.focus, 200)
  if (!id || !text || focus === null) return null
  const source = v.source === 'MOCK' || v.source === 'MODEL' ? v.source : 'RULE'
  const q: PracticeQuestion = { id, text, focus, source }
  if (str(v.factId, 40)) q.factId = str(v.factId, 40)!
  if (typeof v.factRevision === 'number' && Number.isFinite(v.factRevision)) q.factRevision = v.factRevision
  return q
}

function normalizeCheck(v: unknown): PracticeCheck | null {
  if (!isObj(v)) return null
  if (typeof v.label !== 'string' || typeof v.pass !== 'boolean' || typeof v.hint !== 'string') return null
  return { label: v.label.slice(0, 40), pass: v.pass, hint: v.hint.slice(0, 200) }
}

function normalizeEvaluation(v: unknown): PracticeEvaluation | null {
  if (!isObj(v)) return null
  if (typeof v.score !== 'number' || !Number.isFinite(v.score) || typeof v.summary !== 'string') return null
  if (!Array.isArray(v.issues)) return null
  const checks = Array.isArray(v.checks) ? v.checks.map(normalizeCheck).filter((x): x is PracticeCheck => !!x) : []
  const evaluation: PracticeEvaluation = {
    score: Math.round(Math.min(100, Math.max(0, v.score))),
    checks,
    issues: strList(v.issues, 8),
    summary: v.summary.slice(0, 600),
  }
  if (Array.isArray(v.strengths)) evaluation.strengths = strList(v.strengths, 6)
  if (Array.isArray(v.knowledgeGaps)) evaluation.knowledgeGaps = strList(v.knowledgeGaps, 8, 120)
  if (Array.isArray(v.suggestions)) evaluation.suggestions = strList(v.suggestions, 8)
  return evaluation
}

function normalizeAnswer(v: unknown, legacyVersion?: number): PracticeAnswer | null {
  if (!isObj(v)) return null
  const questionId = str(v.questionId, 40)
  const text = str(v.text, 6000)
  const submittedAt = str(v.submittedAt, 40)
  const evaluation = normalizeEvaluation(v.evaluation)
  if (!questionId || text === null || !submittedAt || !evaluation) return null
  // v1 只有本地规则；v2 缺少逐题 provider 时保留缺失，展示为“未知来源”，不推断为真实模型。
  const provider = v.provider === 'RULE' || v.provider === 'MOCK' || v.provider === 'MODEL'
    ? v.provider
    : legacyVersion === 1 ? 'RULE' : undefined
  return { questionId, text, submittedAt, evaluation, ...(provider ? { provider } : {}) }
}

function normalizeFeedback(v: unknown, answers: PracticeAnswer[]): PracticeFeedback {
  if (!isObj(v) || typeof v.overall !== 'number' || typeof v.summary !== 'string' || !Array.isArray(v.items)) {
    return buildPracticeFeedback(answers)
  }
  const items = v.items.filter(isObj).map(item => ({
    questionId: str(item.questionId, 40) ?? '',
    score: typeof item.score === 'number' && Number.isFinite(item.score) ? item.score : 0,
    issues: strList(item.issues, 8),
  })).filter(i => i.questionId)
  return { overall: Math.round(Math.min(100, Math.max(0, v.overall))), summary: v.summary.slice(0, 600), items }
}

function normalizeReview(v: unknown): PracticeReview | undefined {
  if (!isObj(v)) return undefined
  if (typeof v.summary !== 'string' || !Array.isArray(v.knowledgeGaps) || !Array.isArray(v.reviewOrder) || !Array.isArray(v.drills)) return undefined
  const drills = v.drills.filter(isObj).map(d => ({
    gap: str(d.gap, 120) ?? '',
    question: str(d.question, 500) ?? '',
  })).filter(d => d.gap && d.question)
  return {
    summary: v.summary.slice(0, 800),
    knowledgeGaps: strList(v.knowledgeGaps, 20, 120),
    reviewOrder: strList(v.reviewOrder, 20, 120),
    drills,
    source: 'LOCAL_FROM_FEEDBACK',
    generatedAt: str(v.generatedAt, 40) ?? new Date(0).toISOString(),
  }
}

// 兼容 v1 -> v2：缺失字段补默认值；结构性损坏返回 null，由读取方拒绝写入。
export function normalizePracticeSession(v: unknown, opts: { legacyVersion?: number } = {}): PracticeSession | null {
  if (!isObj(v)) return null
  const sessionId = str(v.sessionId, 80)
  const applicationId = str(v.applicationId, 40)
  const jobId = str(v.jobId, 40)
  const resumeVersionId = str(v.resumeVersionId, 40)
  const startedAt = str(v.startedAt, 40)
  const mode = normalizeMode(v.mode)
  if (!sessionId || !applicationId || !jobId || !resumeVersionId || !startedAt || !mode) return null
  if (!Array.isArray(v.questions) || !Array.isArray(v.answers)) return null
  if (typeof v.isDemo !== 'boolean') return null
  if (v.completedAt !== null && typeof v.completedAt !== 'string') return null

  const questions = v.questions.map(normalizeQuestion)
  if (!questions.length || questions.some(q => !q)) return null
  const qs = questions as PracticeQuestion[]
  const answers = v.answers.map(a => normalizeAnswer(a, opts.legacyVersion))
  if (answers.some(a => !a)) return null
  const as = answers as PracticeAnswer[]

  const maxTurnsRaw = typeof v.maxTurns === 'number' && Number.isFinite(v.maxTurns) ? Math.floor(v.maxTurns) : qs.length
  const maxTurns = Math.min(9, Math.max(1, maxTurnsRaw || PRACTICE_MAX_TURNS))
  const gaps = Array.isArray(v.knowledgeGaps)
    ? strList(v.knowledgeGaps, 20, 120)
    : strList(as.flatMap(a => a.evaluation.knowledgeGaps ?? []), 20, 120)
  const session: PracticeSession = {
    sessionId,
    applicationId,
    jobId,
    resumeVersionId,
    mode,
    provider: normalizeProvider(v.provider),
    difficulty: normalizeDifficulty(v.difficulty),
    maxTurns,
    questions: qs,
    answers: as,
    feedback: normalizeFeedback(v.feedback, as),
    knowledgeGaps: gaps,
    startedAt,
    completedAt: v.completedAt ?? null,
    isDemo: v.isDemo,
  }
  const review = normalizeReview(v.review)
  if (review) session.review = review
  return session
}

export function loadPracticeSessions(): PracticeStoreRead {
  const s = storage()
  if (!s) return { ok: false, sessions: [], error: '浏览器存储不可用，练习记录无法读取。' }
  let raw: string | null
  try {
    raw = s.getItem(PRACTICE_STORAGE_KEY)
  } catch {
    return { ok: false, sessions: [], error: '读取练习存储失败。' }
  }
  if (!raw) return { ok: true, sessions: [] }
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!isObj(parsed)) return { ok: false, sessions: [], error: '练习存储格式不兼容，已停止写入以免覆盖原数据。' }
    // 只接受已知版本，未知版本不猜测、不覆盖。
    if (parsed.version !== 1 && parsed.version !== 2) {
      return { ok: false, sessions: [], error: '练习存储版本不兼容，已停止写入以免覆盖原数据。' }
    }
    if (!Array.isArray(parsed.sessions)) {
      return { ok: false, sessions: [], error: '练习存储版本不兼容，已停止写入以免覆盖原数据。' }
    }
    const version = parsed.version
    const sessions = parsed.sessions.map(v => normalizePracticeSession(v, { legacyVersion: version }))
    if (sessions.some(x => !x)) {
      return { ok: false, sessions: [], error: '练习存储中存在损坏会话，已停止写入以免覆盖原数据。' }
    }
    return { ok: true, sessions: sessions as PracticeSession[] }
  } catch {
    return { ok: false, sessions: [], error: '练习存储不是合法 JSON，已停止写入以免覆盖原数据。' }
  }
}

export function savePracticeSession(session: PracticeSession): { ok: boolean; error?: string } {
  const normalized = normalizePracticeSession(session)
  if (!normalized) return { ok: false, error: '会话结构不完整，未写入练习存储。' }
  const s = storage()
  if (!s) return { ok: false, error: '浏览器存储不可用，练习记录未保存。' }
  const current = loadPracticeSessions()
  if (!current.ok) return { ok: false, error: current.error }
  const next = [normalized, ...current.sessions.filter(x => x.sessionId !== normalized.sessionId)].slice(0, 40)
  try {
    s.setItem(PRACTICE_STORAGE_KEY, JSON.stringify({ version: STORE_VERSION, sessions: next } satisfies PracticeStoreData))
    return { ok: true }
  } catch {
    return { ok: false, error: '写入练习存储失败。' }
  }
}

export function practiceSessionSummary(session: PracticeSession): string {
  const answered = session.answers.length
  const total = session.maxTurns
  if (!answered) return `未开始回答 · 0/${total}`
  return `${session.feedback.overall} 分 · ${answered}/${total} 题${session.completedAt ? ' · 已完成' : ' · 进行中'}`
}