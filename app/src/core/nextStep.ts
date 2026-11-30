import type { ExerciseAttempt } from './exercise'
import type { PracticeSession } from './practice'
import { exactDuplicateGroups, isActiveFact } from './dedup'
import { versionsForJob } from './jobScope'
import type { AppState, RecruitmentEvent } from './types'

export type NextStepKind =
  | 'CLEAN_DUPLICATES'
  | 'UPLOAD_RESUME'
  | 'REVIEW_FACTS'
  | 'TAILOR_RESUME'
  | 'DIAGNOSE_RESUME'
  | 'SEARCH_JOBS'
  | 'MANUAL_JOB_IMPORT'
  | 'MATCH_JOB'
  | 'PREPARE_APPLICATION'
  | 'PRACTICE_INTERVIEW'
  | 'PRACTICE_ASSESSMENT'
  | 'REVIEW_PRACTICE'
  | 'REVIEW_ASSESSMENT'
  | 'MANAGE_SCHEDULE'

export interface NextStepRecommendation {
  kind: NextStepKind
  title: string
  detail: string
  href: string
  jobId?: string
  applicationId?: string
  resumeVersionId?: string
}

export interface NextStepInput {
  now?: number
  isDemo: boolean
  searchHealth: 'unknown' | 'available' | 'unavailable'
  practiceSessions: PracticeSession[]
  exerciseAttempts: ExerciseAttempt[]
}

const WEEK = 7 * 24 * 3600e3

function latest<T>(items: T[]): T | undefined {
  return items[items.length - 1]
}

function latestCompletedSession(sessions: PracticeSession[]): PracticeSession | undefined {
  return sessions.filter(s => !!s.completedAt).sort((a, b) => a.completedAt!.localeCompare(b.completedAt!)).at(-1)
}

function latestAttempt(attempts: ExerciseAttempt[]): ExerciseAttempt | undefined {
  return [...attempts].sort((a, b) => a.completedAt.localeCompare(b.completedAt)).at(-1)
}

function searchStep(state: AppState, health: NextStepInput['searchHealth']): NextStepRecommendation {
  const keyword = state.person.jobIntention.trim()
  const href = health === 'available' && keyword
    ? `#/search/kw=${encodeURIComponent(keyword)}`
    : '#/search'
  if (health === 'unavailable') {
    return {
      kind: 'MANUAL_JOB_IMPORT', title: '手动导入目标岗位', href,
      detail: '岗位搜索服务暂不可用；在岗位搜索页手动粘贴已确认的 JD，不会自动抓取或编造岗位。',
    }
  }
  return {
    kind: 'SEARCH_JOBS', title: '搜索目标岗位', href,
    detail: health === 'available'
      ? '从已收录岗位快照中检索，不是实时采集；选择岗位后再做匹配与定制简历。'
      : '正在检测岗位搜索服务；若暂不可用，可在同一页手动导入 JD。',
  }
}

function eventPracticeStep(
  state: AppState,
  event: RecruitmentEvent,
  applicationId: string,
  jobId: string,
  versionId: string | null,
  input: NextStepInput,
): NextStepRecommendation | null {
  if (event.type !== 'INTERVIEW' && event.type !== 'WRITTEN_TEST' && event.type !== 'ASSESSMENT') return null
  const since = event.history.at(-1)?.at ?? event.startUtc
  const context = `app=${encodeURIComponent(applicationId)}&job=${encodeURIComponent(jobId)}${versionId ? `&resume=${encodeURIComponent(versionId)}` : ''}`
  if (event.type === 'INTERVIEW') {
    const completed = input.practiceSessions.filter(s => s.isDemo === input.isDemo && s.applicationId === applicationId && !!s.completedAt && s.completedAt! >= since)
    const recent = latestCompletedSession(completed)
    if (!recent) {
      return {
        kind: 'PRACTICE_INTERVIEW', title: '为这场面试做模拟练习',
        detail: '已有临近面试安排；练习绑定当前申请与冻结简历版本，不调用真实模型。',
        href: `#/interview/${context}`, applicationId, jobId, resumeVersionId: versionId ?? undefined,
      }
    }
    if (!(state.workflowProgress?.reviewedPracticeSessionIds ?? []).includes(recent.sessionId)) {
      return {
        kind: 'REVIEW_PRACTICE', title: '查看面试复盘建议',
        detail: '模拟面试已完成；先查看薄弱点与复习顺序，再回到日程管理。',
        href: `#/interview/${context}&review=${encodeURIComponent(recent.sessionId)}`,
        applicationId, jobId, resumeVersionId: versionId ?? undefined,
      }
    }
    return null
  }
  const completed = input.exerciseAttempts.filter(a => a.isDemo === input.isDemo && a.completedAt >= since)
  const recent = latestAttempt(completed)
  if (!recent) {
    return {
      kind: 'PRACTICE_ASSESSMENT', title: '为这场测评做原创练习',
      detail: '已有临近笔试或测评安排；OfferPilot 只提供原创模拟练习，不冒充企业真题。',
      href: '#/assessment', applicationId, jobId, resumeVersionId: versionId ?? undefined,
    }
  }
  if (!(state.workflowProgress?.reviewedExerciseAttemptIds ?? []).includes(recent.attemptId)) {
    return {
      kind: 'REVIEW_ASSESSMENT', title: '查看练习解析与薄弱点',
      detail: '本次练习已完成；先复盘错题与建议，再回到日程管理。',
      href: `#/assessment/review=${encodeURIComponent(recent.attemptId)}`,
      applicationId, jobId, resumeVersionId: versionId ?? undefined,
    }
  }
  return null
}

export function recommendNextStep(state: AppState, input: NextStepInput): NextStepRecommendation {
  const activeFacts = state.facts.filter(isActiveFact)
  if (exactDuplicateGroups(activeFacts).length) {
    return {
      kind: 'CLEAN_DUPLICATES', title: '先整理重复经历', href: '#/resume/master',
      detail: '检测到内容完全一致的重复经历；选择保留项后归档其余项，历史冻结版本不会被改写。',
    }
  }
  if (activeFacts.length === 0) {
    return {
      kind: 'UPLOAD_RESUME', title: '上传或粘贴简历', href: '#/resume/master',
      detail: '先建立事实库；重复导入会自动跳过完全相同的条目。',
    }
  }
  if (activeFacts.some(f => f.confirmationStatus === 'PENDING')) {
    return {
      kind: 'REVIEW_FACTS', title: '审核识别出的简历事实', href: '#/resume/master',
      detail: '确认无误后再进入诊断；相似但内容不同的条目会保留供你人工判断。',
    }
  }
  if (!activeFacts.some(f => f.confirmationStatus === 'CONFIRMED')) {
    return {
      kind: 'REVIEW_FACTS', title: '补充并确认简历事实', href: '#/resume/master',
      detail: '当前没有已确认事实；请确认或补充真实经历，不编造内容。',
    }
  }
  if (state.versions.length === 0) {
    return {
      kind: 'TAILOR_RESUME', title: '定制并冻结第一份简历', href: '#/resume/tailored',
      detail: '诊断需要冻结的简历快照；先选择已确认事实并保存版本。',
    }
  }

  const diagnosed = state.workflowProgress?.diagnosedVersionIds ?? []
  const latestVersion = latest(state.versions)!
  if (diagnosed.length === 0) {
    return {
      kind: 'DIAGNOSE_RESUME', title: '完成简历诊断', href: `#/resume/audit/${latestVersion.id}`,
      detail: '检查冻结版本中的证据、量化与岗位相关性；诊断只读，不修改事实库。',
      resumeVersionId: latestVersion.id,
    }
  }

  if (state.jobs.length === 0) return searchStep(state, input.searchHealth)

  const activeApplication = [...state.applications].reverse().find(a => a.progressStage !== 'REJECTED' && a.progressStage !== 'WITHDRAWN')
  const job = activeApplication
    ? state.jobs.find(j => j.id === activeApplication.jobId)
    : latest(state.jobs)
  if (!job) return searchStep(state, input.searchHealth)

  const now = input.now ?? Date.now()
  const practiceEvent = state.events
    .filter(e => e.status === 'CONFIRMED' && e.applicationId === activeApplication?.id)
    .filter(e => {
      const start = new Date(e.startUtc).getTime()
      return start >= now - 3600e3 && start <= now + WEEK
    })
    .sort((a, b) => a.startUtc.localeCompare(b.startUtc))[0]
  if (activeApplication && practiceEvent) {
    const practice = eventPracticeStep(state, practiceEvent, activeApplication.id, job.id, activeApplication.resumeVersionId, input)
    if (practice) return practice
  }

  const jobVersions = versionsForJob(state.versions, job.id)
  const jobVersion = activeApplication?.resumeVersionId
    ? jobVersions.find(v => v.id === activeApplication.resumeVersionId) ?? latest(jobVersions)
    : latest(jobVersions)
  const masterVersion = latest(state.versions.filter(v => v.jobId === null))
  const matched = state.workflowProgress?.matchedJobVersions ?? []
  const matchVersion = jobVersion ?? masterVersion
  const matchedForJob = !!matchVersion && (matched.includes(`${job.id}:${matchVersion.id}`)
    || (!!masterVersion && matched.includes(`${job.id}:${masterVersion.id}`)))

  if (!matchVersion) {
    return {
      kind: 'TAILOR_RESUME', title: '为这个岗位定制简历', href: `#/resume/tailored/${job.id}`,
      detail: `${job.company} · ${job.title} 还没有可匹配的母版或岗位版本，请先冻结一份简历。`, jobId: job.id,
    }
  }
  if (!matchedForJob) {
    return {
      kind: 'MATCH_JOB', title: '检查岗位匹配', href: `#/match/${job.id}/${matchVersion.id}`,
      detail: `对照 ${job.company} · ${job.title} 的 JD 检查证据缺口，再决定定制内容。`,
      jobId: job.id, resumeVersionId: matchVersion.id,
    }
  }
  if (!jobVersion) {
    return {
      kind: 'TAILOR_RESUME', title: '为这个岗位定制并冻结简历', href: `#/resume/tailored/${job.id}`,
      detail: '匹配已完成；根据 JD 整理该岗位的冻结版本，母版不能直接作为投递附件。', jobId: job.id,
    }
  }

  if (!activeApplication || activeApplication.submissionState === 'NOT_SUBMITTED') {
    return {
      kind: 'PREPARE_APPLICATION', title: activeApplication ? '继续投递准备' : '创建投递准备单',
      detail: '材料准备不等于已提交；官方入口由你本人填写并提交。',
      href: activeApplication ? `#/apply/app=${activeApplication.id}` : `#/apply/job=${encodeURIComponent(job.id)}&resume=${encodeURIComponent(jobVersion.id)}`,
      jobId: job.id, applicationId: activeApplication?.id, resumeVersionId: jobVersion.id,
    }
  }

  const sessions = input.practiceSessions.filter(s => s.isDemo === input.isDemo)
  const recentSession = latestCompletedSession(sessions)
  if (recentSession && !(state.workflowProgress?.reviewedPracticeSessionIds ?? []).includes(recentSession.sessionId)) {
    return {
      kind: 'REVIEW_PRACTICE', title: '查看最近一次面试复盘',
      detail: '练习已完成；查看薄弱点与复习建议后再继续安排。',
      href: `#/interview/app=${recentSession.applicationId}&job=${recentSession.jobId}&resume=${recentSession.resumeVersionId}&review=${recentSession.sessionId}`,
      applicationId: recentSession.applicationId, jobId: recentSession.jobId, resumeVersionId: recentSession.resumeVersionId,
    }
  }
  const attempts = input.exerciseAttempts.filter(a => a.isDemo === input.isDemo)
  const recentAttempt = latestAttempt(attempts)
  if (recentAttempt && !(state.workflowProgress?.reviewedExerciseAttemptIds ?? []).includes(recentAttempt.attemptId)) {
    return {
      kind: 'REVIEW_ASSESSMENT', title: '查看最近一次练习复盘',
      detail: '练习已完成；先查看解析与薄弱知识点。',
      href: `#/assessment/review=${recentAttempt.attemptId}`,
    }
  }
  return {
    kind: 'MANAGE_SCHEDULE', title: '管理投递进度与日程',
    detail: activeApplication ? '当前申请已进入后续阶段；更新进度、回执或下一场安排。' : '从看板管理申请、回执与日程。',
    href: activeApplication ? `#/schedule/kanban/${activeApplication.id}` : '#/schedule/kanban',
    jobId: job.id, applicationId: activeApplication?.id,
  }
}
