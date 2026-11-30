// 原创练习评分与推荐：完全本地确定性计算，不调用模型，不写入核心 AppState。
import {
  EXERCISE_BANK,
  exerciseTrackLabel,
  questionsForTrack,
  type ExerciseQuestion,
  type ExerciseTrack,
} from './exerciseBank'

export interface ExerciseAnswer {
  questionId: string
  selectedIndex: number | null
  correct: boolean
  tag: string
}

export interface ExerciseGrade {
  track: ExerciseTrack
  answers: ExerciseAnswer[]
  total: number
  correctCount: number
  score: number
  wrongQuestionIds: string[]
  wrongTags: string[]
}

export interface ExerciseAttempt extends ExerciseGrade {
  attemptId: string
  startedAt: string
  completedAt: string
  isDemo: boolean
}

export interface ExerciseRecommendation {
  question: ExerciseQuestion
  weight: number
  reasons: string[]
}

const TAG_HINTS: Record<string, string[]> = {
  'Python': ['python', '脚本', '函数', '列表', '编程'],
  'LLM': ['llm', '大模型', '模型', 'prompt', '提示词', '温度', '生成'],
  'RAG': ['rag', '检索', '向量', '知识库', '切片', 'chunk', '召回'],
  'Agent 基础': ['agent', '智能体', '工具调用', '规划', '工作流', '权限'],
  'SQL': ['sql', '查询', 'join', 'having', 'where', '数据库', '聚合'],
  '数据分析': ['数据分析', '漏斗', '指标', '看板', '转化', '分群'],
  '统计': ['统计', '假设检验', 'p 值', 'p值', '置信区间', '显著', 'ab', 'a/b', '样本量'],
  '业务分析': ['业务', 'gmv', '客单价', '订单', '需求', '拆解', '归因', '渠道'],
}

export function gradeExercise(
  track: ExerciseTrack,
  responses: Record<string, number | null>,
  questionIds?: string[],
): ExerciseGrade {
  const allowed = new Set(questionIds ?? questionsForTrack(track).map(q => q.id))
  const questions = EXERCISE_BANK.filter(q => q.track === track && allowed.has(q.id))
  const answers: ExerciseAnswer[] = questions.map(q => {
    const raw = responses[q.id]
    const selectedIndex = typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 && raw < q.options.length
      ? raw
      : null
    return { questionId: q.id, selectedIndex, correct: selectedIndex === q.answerIndex, tag: q.tag }
  })
  const correctCount = answers.filter(a => a.correct).length
  const total = answers.length
  return {
    track,
    answers,
    total,
    correctCount,
    score: total ? Math.round((correctCount / total) * 100) : 0,
    wrongQuestionIds: answers.filter(a => !a.correct).map(a => a.questionId),
    wrongTags: [...new Set(answers.filter(a => !a.correct).map(a => a.tag))],
  }
}

export function buildExerciseAttempt(
  grade: ExerciseGrade,
  opts: { isDemo: boolean; startedAt: string; now?: Date; attemptId?: string },
): ExerciseAttempt {
  const now = opts.now ?? new Date()
  return {
    ...grade,
    attemptId: opts.attemptId ?? `exercise-${now.getTime().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    startedAt: opts.startedAt,
    completedAt: now.toISOString(),
    isDemo: opts.isDemo,
  }
}

export function exerciseAccuracy(attempt: Pick<ExerciseAttempt, 'score'>): number {
  return Math.round(Math.min(100, Math.max(0, attempt.score)))
}

export function wrongTagCounts(attempts: ExerciseAttempt[]): { tag: string; count: number }[] {
  const counts = new Map<string, number>()
  for (const attempt of attempts) {
    for (const tag of attempt.wrongTags) counts.set(tag, (counts.get(tag) ?? 0) + 1)
  }
  return [...counts.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
}

export function exerciseStats(attempts: ExerciseAttempt[]): {
  attemptCount: number
  averageScore: number | null
  wrongTags: { tag: string; count: number }[]
} {
  if (!attempts.length) return { attemptCount: 0, averageScore: null, wrongTags: [] }
  const total = attempts.reduce((sum, a) => sum + exerciseAccuracy(a), 0)
  return {
    attemptCount: attempts.length,
    averageScore: Math.round(total / attempts.length),
    wrongTags: wrongTagCounts(attempts),
  }
}

function matchedTags(text: string, track: ExerciseTrack): string[] {
  const haystack = text.toLowerCase()
  return questionsForTrack(track)
    .map(q => q.tag)
    .filter((tag, i, arr) => arr.indexOf(tag) === i)
    .filter(tag => (TAG_HINTS[tag] ?? []).some(k => haystack.includes(k.toLowerCase())))
}

export function recommendExercises(input: {
  weakTopics: string[]
  attempts: ExerciseAttempt[]
  track: ExerciseTrack
  limit?: number
}): ExerciseRecommendation[] {
  const perQuestion = new Map<string, ExerciseRecommendation>()
  for (const q of questionsForTrack(input.track)) {
    perQuestion.set(q.id, { question: q, weight: 0, reasons: [] })
  }
  for (const gap of input.weakTopics) {
    for (const tag of matchedTags(gap, input.track)) {
      for (const rec of perQuestion.values()) {
        if (rec.question.tag !== tag) continue
        rec.weight += 2
        const reason = `面试薄弱点「${gap}」`
        if (!rec.reasons.includes(reason)) rec.reasons.push(reason)
      }
    }
  }
  const counts = new Map(wrongTagCounts(input.attempts).map(x => [x.tag, x.count]))
  for (const rec of perQuestion.values()) {
    const count = counts.get(rec.question.tag) ?? 0
    if (!count) continue
    rec.weight += count
    rec.reasons.push(`原创练习中「${rec.question.tag}」错过 ${count} 次`)
  }
  return [...perQuestion.values()]
    .filter(r => r.weight > 0)
    .sort((a, b) => b.weight - a.weight || a.question.id.localeCompare(b.question.id))
    .slice(0, input.limit ?? 6)
}

export function recommendationSummary(recs: ExerciseRecommendation[]): string {
  if (!recs.length) return '暂无个性化推荐'
  const tracks = [...new Set(recs.map(r => exerciseTrackLabel(r.question.track)))]
  return `${tracks.join(' / ')} · ${recs.length} 题`
}
