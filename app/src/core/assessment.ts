// 薄弱知识点汇总：只读取当前空间的模拟面试复盘，不创建题库、不写第二套用户事实库。
import type { Job } from './types'
import type { PracticeSession } from './practice'

export interface WeakTopic {
  gap: string
  count: number
  drills: string[]
  jobLabels: string[]
  applicationIds: string[]
}

export interface WeakTopicDigest {
  sessionCount: number
  answeredCount: number
  latestAt: string | null
  averageScore: number | null
  topics: WeakTopic[]
  note: string
}

export function buildWeakTopicDigest(
  sessions: PracticeSession[],
  opts: { jobs: Job[]; applicationId?: string; isDemo: boolean },
): WeakTopicDigest {
  const filtered = sessions.filter(s => s.isDemo === opts.isDemo)
    .filter(s => !opts.applicationId || s.applicationId === opts.applicationId)
  const byGap = new Map<string, WeakTopic>()
  let answered = 0
  let scoreTotal = 0
  let scoreCount = 0
  let latestAt: string | null = null
  for (const session of filtered) {
    answered += session.answers.length
    if (session.answers.length) {
      scoreTotal += session.feedback.overall
      scoreCount++
    }
    const at = session.completedAt ?? session.startedAt
    if (!latestAt || at > latestAt) latestAt = at
    const job = opts.jobs.find(j => j.id === session.jobId)
    const label = job ? `${job.company} · ${job.title}` : session.jobId
    const gaps = session.review?.knowledgeGaps.length
      ? session.review.knowledgeGaps
      : session.knowledgeGaps
    const drills = new Map((session.review?.drills ?? []).map(d => [d.gap, d.question]))
    for (const gap of gaps) {
      const entry = byGap.get(gap) ?? { gap, count: 0, drills: [], jobLabels: [], applicationIds: [] }
      entry.count++
      const drill = drills.get(gap)
      if (drill && !entry.drills.includes(drill)) entry.drills.push(drill)
      if (!entry.jobLabels.includes(label)) entry.jobLabels.push(label)
      if (!entry.applicationIds.includes(session.applicationId)) entry.applicationIds.push(session.applicationId)
      byGap.set(gap, entry)
    }
  }
  const topics = [...byGap.values()].sort((a, b) => b.count - a.count || a.gap.localeCompare(b.gap))
  return {
    sessionCount: filtered.length,
    answeredCount: answered,
    latestAt,
    averageScore: scoreCount ? Math.round(scoreTotal / scoreCount) : null,
    topics,
    note: topics.length
      ? '薄弱点来自已有逐题反馈的本地汇总，未额外调用模型，也不代表企业测评结论。'
      : '当前空间还没有可汇总的薄弱知识点；先完成一场模拟面试并生成复盘。',
  }
}
