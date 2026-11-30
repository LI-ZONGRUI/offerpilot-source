// 原创练习记录使用独立命名空间，不进入核心 AppState，也不触发 demo/personal 迁移。
// 与 Practice 存储一致：单 key + isDemo 标记，读取方必须按当前空间过滤。
import { EXERCISE_BANK, type ExerciseTrack } from './exerciseBank'
import type { ExerciseAttempt } from './exercise'
import { gradeExercise } from './exercise'

export const EXERCISE_STORAGE_KEY = 'offerpilot.exercise.v1'
const STORE_VERSION = 1
const MAX_ATTEMPTS = 40

export interface ExerciseStoreRead {
  ok: boolean
  attempts: ExerciseAttempt[]
  error?: string
}

interface ExerciseStoreData {
  version: 1
  attempts: ExerciseAttempt[]
}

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

function str(v: unknown, max = 200): string | null {
  return typeof v === 'string' && v.trim() ? v.slice(0, max) : null
}

function normalizeTrack(v: unknown): ExerciseTrack | null {
  return v === 'agent' || v === 'ba' ? v : null
}

function normalizeAttempt(v: unknown): ExerciseAttempt | null {
  if (!isObj(v)) return null
  const attemptId = str(v.attemptId, 80)
  const startedAt = str(v.startedAt, 40)
  const completedAt = str(v.completedAt, 40)
  const track = normalizeTrack(v.track)
  if (!attemptId || !startedAt || !completedAt || !track) return null
  if (typeof v.isDemo !== 'boolean' || !Array.isArray(v.answers)) return null
  if (!v.answers.length || v.answers.length > 20) return null
  const responses: Record<string, number | null> = {}
  for (const raw of v.answers) {
    if (!isObj(raw)) return null
    const questionId = str(raw.questionId, 40)
    if (!questionId) return null
    const question = EXERCISE_BANK.find(q => q.id === questionId)
    if (!question || question.track !== track) return null
    const selected = typeof raw.selectedIndex === 'number' && Number.isInteger(raw.selectedIndex)
      ? raw.selectedIndex
      : null
    if (selected !== null && (selected < 0 || selected >= question.options.length)) return null
    responses[questionId] = selected
  }
  const grade = gradeExercise(track, responses, Object.keys(responses))
  if (grade.total !== v.answers.length) return null
  return {
    attemptId,
    track,
    answers: grade.answers,
    total: grade.total,
    correctCount: grade.correctCount,
    score: grade.score,
    wrongQuestionIds: grade.wrongQuestionIds,
    wrongTags: grade.wrongTags,
    startedAt,
    completedAt,
    isDemo: v.isDemo,
  }
}

export function loadExerciseAttempts(): ExerciseStoreRead {
  const s = storage()
  if (!s) return { ok: false, attempts: [], error: '浏览器存储不可用，原创练习记录无法读取。' }
  let raw: string | null
  try {
    raw = s.getItem(EXERCISE_STORAGE_KEY)
  } catch {
    return { ok: false, attempts: [], error: '读取原创练习存储失败。' }
  }
  if (!raw) return { ok: true, attempts: [] }
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!isObj(parsed) || parsed.version !== STORE_VERSION || !Array.isArray(parsed.attempts)) {
      return { ok: false, attempts: [], error: '原创练习存储版本不兼容，已停止写入以免覆盖原数据。' }
    }
    const attempts = parsed.attempts.map(normalizeAttempt)
    if (attempts.some(a => !a)) {
      return { ok: false, attempts: [], error: '原创练习存储中存在损坏记录，已停止写入以免覆盖原数据。' }
    }
    return { ok: true, attempts: attempts as ExerciseAttempt[] }
  } catch {
    return { ok: false, attempts: [], error: '原创练习存储不是合法 JSON，已停止写入以免覆盖原数据。' }
  }
}

export function saveExerciseAttempt(attempt: ExerciseAttempt): { ok: boolean; error?: string } {
  const normalized = normalizeAttempt(attempt)
  if (!normalized) return { ok: false, error: '练习记录结构不完整，未写入原创练习存储。' }
  const s = storage()
  if (!s) return { ok: false, error: '浏览器存储不可用，练习记录未保存。' }
  const current = loadExerciseAttempts()
  if (!current.ok) return { ok: false, error: current.error }
  const next = [normalized, ...current.attempts.filter(a => a.attemptId !== normalized.attemptId)].slice(0, MAX_ATTEMPTS)
  try {
    s.setItem(EXERCISE_STORAGE_KEY, JSON.stringify({ version: STORE_VERSION, attempts: next } satisfies ExerciseStoreData))
    return { ok: true }
  } catch {
    return { ok: false, error: '写入原创练习存储失败。' }
  }
}

export function attemptsForSpace(attempts: ExerciseAttempt[], isDemo: boolean): ExerciseAttempt[] {
  return attempts.filter(a => a.isDemo === isDemo)
}
