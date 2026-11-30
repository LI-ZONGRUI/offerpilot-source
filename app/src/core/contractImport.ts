// 阶段03：队友接口消费入口的轻量校验（CONTRACT_TEST 用虚构数据验证，非 TEAM_INTEGRATION_PASS）。
// 不要求队友使用 React/相同数据库；只约定 JSON 结构。
// 07C：外部稳定 ID 原样保留；同一 ID 重复导入按幂等处理，内容冲突则拒绝，不做静默覆盖。
// 07D：来源的合法 isDemo boolean 一并保留，true 不得在导入时被改写为 false；缺失按既有“正式数据”口径。
import type { Job, Application, ResumeVersion, SubmissionState, ProgressStage, FactType, FactRef, FrozenFact, ReviewedEntry, PersonBasic } from './types'

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; error: string }

export type JobInput = Omit<Job, 'id' | 'isDemo'> & { id?: string; isDemo?: boolean }
export type ApplicationInput = Omit<Application, 'id' | 'isDemo' | 'history'> & { id?: string; isDemo?: boolean }
export type VersionInput = Omit<ResumeVersion, 'id' | 'isDemo'> & { id?: string; isDemo?: boolean }

const SUBMISSION_STATES: SubmissionState[] = ['NOT_SUBMITTED', 'SELF_REPORTED', 'RECEIPT_CONFIRMED']
const STAGES: ProgressStage[] = ['TO_APPLY', 'APPLIED', 'WAITING', 'ASSESSMENT', 'INTERVIEW', 'OFFER', 'REJECTED', 'WITHDRAWN']
const FACT_TYPES: FactType[] = ['INTERNSHIP', 'EMPLOYMENT', 'PROJECT', 'ACADEMIC', 'RESEARCH', 'COMPETITION', 'SKILL', 'OTHER']

export function validateJobInput(raw: unknown): ValidationResult<JobInput> {
  if (!raw || typeof raw !== 'object') return { ok: false, error: 'Job 不是对象' }
  const r = raw as Record<string, unknown>
  const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
  const company = str(r.company), title = str(r.title), jdOriginal = str(r.jdOriginal)
  if (!company || !title) return { ok: false, error: 'Job 缺少 company/title' }
  if (!jdOriginal) return { ok: false, error: 'Job 缺少 jdOriginal（保留原始语言）' }
  const id = str(r.id)
  const verifiedAt = str(r.verifiedAt)
  const isDemo = typeof r.isDemo === 'boolean' ? { isDemo: r.isDemo } : {}
  return {
    ok: true,
    value: {
      ...(id ? { id } : {}),
      ...isDemo,
      company, title, jdOriginal,
      region: str(r.region), sourceUrl: str(r.sourceUrl),
      // 仅为来源方声明；本应用不做官方职位独立核验。
      verified: r.verified === true,
      ...(verifiedAt ? { verifiedAt } : {}),
    },
  }
}

export function validateApplicationInput(raw: unknown): ValidationResult<ApplicationInput> {
  if (!raw || typeof raw !== 'object') return { ok: false, error: 'Application 不是对象' }
  const r = raw as Record<string, unknown>
  if (typeof r.jobId !== 'string' || !r.jobId.trim()) return { ok: false, error: 'Application 缺少 jobId' }
  const submissionState = r.submissionState as SubmissionState
  const progressStage = r.progressStage as ProgressStage
  if (!SUBMISSION_STATES.includes(submissionState)) return { ok: false, error: `submissionState 无效：${String(r.submissionState)}` }
  if (!STAGES.includes(progressStage)) return { ok: false, error: `progressStage 无效：${String(r.progressStage)}` }
  const evidenceRef = typeof r.evidenceRef === 'string' ? r.evidenceRef : undefined
  // 红线：无来源方回执引用不得置回执声明；引用本身也不等于本应用独立核验。
  if (submissionState === 'RECEIPT_CONFIRMED' && !evidenceRef) {
    return { ok: false, error: 'RECEIPT_CONFIRMED 必须附 evidenceRef（来源方回执引用），否则降级为 SELF_REPORTED 或拒绝导入' }
  }
  const id = typeof r.id === 'string' ? r.id.trim() : ''
  const isDemo = typeof r.isDemo === 'boolean' ? { isDemo: r.isDemo } : {}
  return {
    ok: true,
    value: {
      ...(id ? { id } : {}),
      ...isDemo,
      jobId: r.jobId.trim(),
      resumeVersionId: typeof r.resumeVersionId === 'string' ? r.resumeVersionId : null,
      submissionState, progressStage,
      stageSource: 'IMPORT',
      submittedAt: typeof r.submittedAt === 'string' ? r.submittedAt : undefined,
      evidenceRef,
    },
  }
}

function isFactRef(v: unknown): v is FactRef {
  if (!v || typeof v !== 'object') return false
  const r = v as Record<string, unknown>
  return typeof r.factId === 'string' && !!r.factId && typeof r.revision === 'number' && Number.isInteger(r.revision) && r.revision > 0
}

function isFrozenFact(v: unknown): v is FrozenFact {
  if (!v || typeof v !== 'object') return false
  const r = v as Record<string, unknown>
  return typeof r.factId === 'string' && !!r.factId
    && typeof r.revision === 'number' && Number.isInteger(r.revision) && r.revision > 0
    && FACT_TYPES.includes(r.type as FactType)
    && typeof r.title === 'string' && typeof r.org === 'string'
    && typeof r.dateRange === 'string' && typeof r.text === 'string'
}

const DECISIONS: ReviewedEntry['decision'][] = ['ACCEPTED', 'REJECTED', 'EDITED']

function validatePersonSnapshot(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'personSnapshot 必须是完整 PersonBasic 对象'
  const r = raw as Record<string, unknown>
  for (const key of ['name', 'email', 'phone', 'school', 'degree', 'expectedGraduation', 'jobIntention']) {
    if (typeof r[key] !== 'string') return `personSnapshot.${key} 必须是字符串`
  }
  if (r.isDemo !== undefined && typeof r.isDemo !== 'boolean') return 'personSnapshot.isDemo 必须是 boolean'
  return null
}

function validateReviewedEntries(reviewed: unknown[], snapshots: Map<string, FrozenFact>): string | null {
  for (const [i, entry] of reviewed.entries()) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return `reviewedContent[${i}] 不是对象`
    const r = entry as Record<string, unknown>
    if (typeof r.factId !== 'string' || !r.factId) return `reviewedContent[${i}].factId 缺失`
    if (typeof r.revision !== 'number' || !Number.isInteger(r.revision) || r.revision <= 0) return `reviewedContent[${i}].revision 非法`
    const snap = snapshots.get(`${r.factId}@${r.revision}`)
    if (!snap) return `reviewedContent[${i}] 引用了快照中不存在的 ${String(r.factId)}@${String(r.revision)}`
    if (typeof r.originalText !== 'string' || r.originalText !== snap.text) return `reviewedContent[${i}] 原文与快照不一致`
    if (typeof r.finalText !== 'string') return `reviewedContent[${i}].finalText 必须是字符串`
    if (!DECISIONS.includes(r.decision as ReviewedEntry['decision'])) return `reviewedContent[${i}].decision 无效`
    if (r.decision !== 'REJECTED' && !r.finalText.trim()) return `reviewedContent[${i}] 非 REJECTED 项 finalText 不得为空`
    if (typeof r.changeReason !== 'string') return `reviewedContent[${i}].changeReason 必须是字符串`
    if (r.suggestionId !== undefined && typeof r.suggestionId !== 'string') return `reviewedContent[${i}].suggestionId 必须是字符串`
  }
  return null
}

export function validateVersionInput(raw: unknown): ValidationResult<VersionInput> {
  if (!raw || typeof raw !== 'object') return { ok: false, error: 'ResumeVersion 不是对象' }
  const r = raw as Record<string, unknown>
  const name = typeof r.name === 'string' ? r.name.trim() : ''
  if (!name) return { ok: false, error: 'ResumeVersion 缺少 name' }
  if (r.jobId !== null && (typeof r.jobId !== 'string' || !r.jobId.trim())) return { ok: false, error: 'ResumeVersion.jobId 必须是非空字符串或 null' }
  if (r.lang !== 'zh' && r.lang !== 'en') return { ok: false, error: `ResumeVersion.lang 无效：${String(r.lang)}` }
  if (r.template !== 'single-column') return { ok: false, error: `ResumeVersion.template 无效：${String(r.template)}` }
  if (!Array.isArray(r.factRefs) || !r.factRefs.length || !r.factRefs.every(isFactRef)) return { ok: false, error: 'ResumeVersion.factRefs 必须是非空的 {factId, revision} 数组' }
  if (!Array.isArray(r.contentSnapshot) || !r.contentSnapshot.length || !r.contentSnapshot.every(isFrozenFact)) return { ok: false, error: 'ResumeVersion.contentSnapshot 必须是非空冻结事实数组' }
  const snapshotMap = new Map<string, FrozenFact>()
  for (const f of r.contentSnapshot as FrozenFact[]) {
    const key = `${f.factId}@${f.revision}`
    if (snapshotMap.has(key)) return { ok: false, error: `contentSnapshot 存在重复项 ${key}` }
    snapshotMap.set(key, f)
  }
  const refKeys = new Set<string>()
  for (const ref of r.factRefs as FactRef[]) {
    const key = `${ref.factId}@${ref.revision}`
    if (refKeys.has(key)) return { ok: false, error: `factRefs 存在重复项 ${key}` }
    refKeys.add(key)
    if (!snapshotMap.has(key)) return { ok: false, error: `factRefs 与 contentSnapshot 不一致：快照缺少 ${key}` }
  }
  for (const key of snapshotMap.keys()) {
    if (!refKeys.has(key)) return { ok: false, error: `factRefs 与 contentSnapshot 不一致：快照多出 ${key}` }
  }
  if (typeof r.confirmedAt !== 'string' || !r.confirmedAt) return { ok: false, error: 'ResumeVersion 缺少 confirmedAt' }
  const reviewed = r.reviewedContent
  if (reviewed !== undefined && (!Array.isArray(reviewed) || !reviewed.every(x => !!x && typeof x === 'object'))) {
    return { ok: false, error: 'ResumeVersion.reviewedContent 必须是数组' }
  }
  if (Array.isArray(reviewed)) {
    const err = validateReviewedEntries(reviewed, snapshotMap)
    if (err) return { ok: false, error: err }
  }
  const person = r.personSnapshot
  if (person !== undefined) {
    const err = validatePersonSnapshot(person)
    if (err) return { ok: false, error: err }
  }
  const id = typeof r.id === 'string' ? r.id.trim() : ''
  const isDemo = typeof r.isDemo === 'boolean' ? { isDemo: r.isDemo } : {}
  return {
    ok: true,
    value: {
      ...(id ? { id } : {}),
      ...isDemo,
      name,
      jobId: r.jobId as string | null,
      lang: r.lang,
      template: 'single-column',
      factRefs: r.factRefs as FactRef[],
      contentSnapshot: r.contentSnapshot as FrozenFact[],
      ...(reviewed ? { reviewedContent: reviewed as ReviewedEntry[] } : {}),
      ...(person ? { personSnapshot: person as PersonBasic } : {}),
      confirmedAt: r.confirmedAt,
    },
  }
}

export function parseJsonInput(text: string): ValidationResult<unknown> {
  try {
    return { ok: true, value: JSON.parse(text) }
  } catch (e) {
    return { ok: false, error: `JSON 解析失败：${(e as Error).message}` }
  }
}