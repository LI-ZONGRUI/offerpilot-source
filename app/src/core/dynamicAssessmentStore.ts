// 动态测评使用独立 localStorage 命名空间；按 isDemo 严格隔离，每次空间最多保留 12 套。
// 损坏、未知版本或评分被篡改时拒绝写入，绝不覆盖原数据。
import type { DynamicAssessment } from './aiTypes'
import {
  DYNAMIC_ASSESSMENT_MAX_SETS_PER_SPACE,
  gradeDynamicAssessment,
  validateDynamicAssessment,
  type DynamicAssessmentAnswer,
  type DynamicAssessmentGrade,
} from './dynamicAssessment'

export const DYNAMIC_ASSESSMENT_STORAGE_KEY = 'offerpilot.dynamicAssessment.v1'
export const DYNAMIC_ASSESSMENT_STORE_VERSION = 1
export { DYNAMIC_ASSESSMENT_MAX_SETS_PER_SPACE }

export interface StoredDynamicAssessment extends DynamicAssessment {
  isDemo: boolean
  applicationId: string | null
  resumeVersionId: string | null
  startedAt: string
  completedAt: string | null
  grade: DynamicAssessmentGrade | null
}

export interface DynamicAssessmentStoreRead {
  ok: boolean
  assessments: StoredDynamicAssessment[]
  error?: string
}

export type DynamicAssessmentSaveResult =
  | { ok: true; assessment: StoredDynamicAssessment }
  | { ok: false; error: string }

interface StoreData {
  version: 1
  assessments: StoredDynamicAssessment[]
}

function storage(): Storage | null {
  try { return globalThis.localStorage ?? null } catch { return null }
}

function isObj(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function timestamp(v: unknown): string | null {
  return typeof v === 'string' && !!v.trim() && Number.isFinite(Date.parse(v)) ? v.trim().slice(0, 40) : null
}

function optionalId(v: unknown): string | null {
  if (v === null || v === undefined) return null
  return typeof v === 'string' && v.trim() && !/[\u0000-\u001f\u007f]/.test(v) ? v.trim().slice(0, 80) : null
}

function normalizeAnswers(v: unknown): DynamicAssessmentAnswer[] | null {
  if (!Array.isArray(v)) return null
  const answers: DynamicAssessmentAnswer[] = []
  const seen = new Set<string>()
  for (const raw of v) {
    if (!isObj(raw)) return null
    const questionId = optionalId(raw.questionId)
    const selectedIndex = raw.selectedIndex === null ? null : raw.selectedIndex
    if (!questionId || seen.has(questionId) || (selectedIndex !== null
      && (typeof selectedIndex !== 'number' || !Number.isInteger(selectedIndex) || selectedIndex < 0))) return null
    seen.add(questionId)
    answers.push({ questionId, selectedIndex })
  }
  return answers
}

function normalizeGrade(v: unknown, assessment: DynamicAssessment): DynamicAssessmentGrade | null {
  if (!isObj(v)) return null
  const completedAt = timestamp(v.completedAt)
  const answers = normalizeAnswers(v.answers)
  if (!completedAt || !answers || answers.length !== assessment.questions.length) return null
  const responses: Record<string, number | null> = {}
  for (const answer of answers) {
    const question = assessment.questions.find(q => q.id === answer.questionId)
    if (!question || (answer.selectedIndex !== null && answer.selectedIndex >= question.options.length)) return null
    responses[answer.questionId] = answer.selectedIndex
  }
  const expected = gradeDynamicAssessment(assessment, responses, completedAt)
  if (v.total !== expected.total || v.correctCount !== expected.correctCount || v.score !== expected.score
    || !Array.isArray(v.wrongQuestionIds) || !Array.isArray(v.wrongTags)
    || JSON.stringify(v.wrongQuestionIds) !== JSON.stringify(expected.wrongQuestionIds)
    || JSON.stringify(v.wrongTags) !== JSON.stringify(expected.wrongTags)) return null
  return expected
}

export function normalizeStoredDynamicAssessment(v: unknown): StoredDynamicAssessment | null {
  if (!isObj(v) || typeof v.isDemo !== 'boolean') return null
  const checked = validateDynamicAssessment(v)
  if (!checked.ok) return null
  const applicationId = optionalId(v.applicationId)
  const resumeVersionId = optionalId(v.resumeVersionId)
  // optionalId 对非法非空值的 null 与真实缺省不可区分，单独拒绝结构损坏。
  if ((v.applicationId !== null && v.applicationId !== undefined && applicationId === null)
    || (v.resumeVersionId !== null && v.resumeVersionId !== undefined && resumeVersionId === null)) return null
  const startedAt = timestamp(v.startedAt)
  if (!startedAt) return null
  if (v.completedAt !== null && v.completedAt !== undefined) {
    const completedAt = timestamp(v.completedAt)
    const grade = normalizeGrade(v.grade, checked.assessment)
    if (!completedAt || !grade || grade.completedAt !== completedAt) return null
    return { ...checked.assessment, isDemo: v.isDemo, applicationId, resumeVersionId, startedAt, completedAt, grade }
  }
  if (v.grade !== null && v.grade !== undefined) return null
  return { ...checked.assessment, isDemo: v.isDemo, applicationId, resumeVersionId, startedAt, completedAt: null, grade: null }
}

export function loadDynamicAssessments(): DynamicAssessmentStoreRead {
  const s = storage()
  if (!s) return { ok: false, assessments: [], error: '浏览器存储不可用，动态测评无法读取。' }
  let raw: string | null
  try { raw = s.getItem(DYNAMIC_ASSESSMENT_STORAGE_KEY) } catch {
    return { ok: false, assessments: [], error: '读取动态测评存储失败。' }
  }
  if (!raw) return { ok: true, assessments: [] }
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!isObj(parsed) || parsed.version !== DYNAMIC_ASSESSMENT_STORE_VERSION || !Array.isArray(parsed.assessments)) {
      return { ok: false, assessments: [], error: '动态测评存储版本不兼容，已停止写入以免覆盖原数据。' }
    }
    const assessments = parsed.assessments.map(normalizeStoredDynamicAssessment)
    if (assessments.some(a => !a)) {
      return { ok: false, assessments: [], error: '动态测评存储中存在损坏记录，已停止写入以免覆盖原数据。' }
    }
    const normalized = assessments as StoredDynamicAssessment[]
    if (normalized.filter(a => a.isDemo).length > DYNAMIC_ASSESSMENT_MAX_SETS_PER_SPACE
      || normalized.filter(a => !a.isDemo).length > DYNAMIC_ASSESSMENT_MAX_SETS_PER_SPACE) {
      return { ok: false, assessments: [], error: '动态测评记录超过单空间 12 套上限，已停止写入以免自动删除原数据。' }
    }
    return { ok: true, assessments: normalized }
  } catch {
    return { ok: false, assessments: [], error: '动态测评存储不是合法 JSON，已停止写入以免覆盖原数据。' }
  }
}

export function dynamicAssessmentsForSpace(assessments: readonly StoredDynamicAssessment[], isDemo: boolean): StoredDynamicAssessment[] {
  return assessments.filter(a => a.isDemo === isDemo)
}

export function createStoredDynamicAssessment(input: {
  assessment: DynamicAssessment
  isDemo: boolean
  applicationId?: string | null
  resumeVersionId?: string | null
  startedAt?: string
}): StoredDynamicAssessment | null {
  const checked = validateDynamicAssessment(input.assessment)
  if (!checked.ok || typeof input.isDemo !== 'boolean') return null
  const startedAt = timestamp(input.startedAt ?? new Date().toISOString())
  const applicationId = optionalId(input.applicationId)
  const resumeVersionId = optionalId(input.resumeVersionId)
  if (!startedAt || (input.applicationId !== null && input.applicationId !== undefined && applicationId === null)
    || (input.resumeVersionId !== null && input.resumeVersionId !== undefined && resumeVersionId === null)) return null
  return {
    ...checked.assessment,
    isDemo: input.isDemo,
    applicationId,
    resumeVersionId,
    startedAt,
    completedAt: null,
    grade: null,
  }
}

export function saveDynamicAssessment(input: {
  assessment: DynamicAssessment
  isDemo: boolean
  applicationId?: string | null
  resumeVersionId?: string | null
  startedAt?: string
}): DynamicAssessmentSaveResult {
  const record = createStoredDynamicAssessment(input)
  if (!record) return { ok: false, error: '动态测评结构不完整，未写入存储。' }
  const s = storage()
  if (!s) return { ok: false, error: '浏览器存储不可用，动态测评未保存。' }
  const current = loadDynamicAssessments()
  if (!current.ok) return { ok: false, error: current.error ?? '动态测评存储不可用，未写入。' }
  const others = current.assessments.filter(a => a.isDemo !== record.isDemo)
  const sameSpace = current.assessments.filter(a => a.isDemo === record.isDemo && a.assessmentId !== record.assessmentId)
  const next = [record, ...sameSpace].slice(0, DYNAMIC_ASSESSMENT_MAX_SETS_PER_SPACE)
  next.push(...others)
  try {
    s.setItem(DYNAMIC_ASSESSMENT_STORAGE_KEY, JSON.stringify({ version: DYNAMIC_ASSESSMENT_STORE_VERSION, assessments: next } satisfies StoreData))
    return { ok: true, assessment: record }
  } catch {
    return { ok: false, error: '写入动态测评存储失败。' }
  }
}

export function saveDynamicAssessmentAttempt(input: {
  assessmentId: string
  isDemo: boolean
  responses: Readonly<Record<string, number | null>>
  completedAt?: string
}): DynamicAssessmentSaveResult {
  const s = storage()
  if (!s) return { ok: false, error: '浏览器存储不可用，测评答案未保存。' }
  const current = loadDynamicAssessments()
  if (!current.ok) return { ok: false, error: current.error ?? '动态测评存储不可用，未写入。' }
  const index = current.assessments.findIndex(a => a.assessmentId === input.assessmentId && a.isDemo === input.isDemo)
  if (index < 0) return { ok: false, error: '找不到当前空间的动态测评，答案未保存。' }
  const record = current.assessments[index]
  const completedAt = timestamp(input.completedAt ?? new Date().toISOString())
  if (!completedAt) return { ok: false, error: '评分时间无效，答案未保存。' }
  let grade: DynamicAssessmentGrade
  try { grade = gradeDynamicAssessment(record, input.responses, completedAt) } catch {
    return { ok: false, error: '评分时间无效，答案未保存。' }
  }
  const updated: StoredDynamicAssessment = { ...record, completedAt, grade }
  const next = current.assessments.map((a, i) => i === index ? updated : a)
  try {
    s.setItem(DYNAMIC_ASSESSMENT_STORAGE_KEY, JSON.stringify({ version: DYNAMIC_ASSESSMENT_STORE_VERSION, assessments: next } satisfies StoreData))
    return { ok: true, assessment: updated }
  } catch {
    return { ok: false, error: '写入测评答案失败。' }
  }
}
