// 阶段10D：把受控 Agent 的工具结果转成求职用户能读懂的界面数据。
// 本层不新增权限：所有快捷动作仍只调用已注册的 READ / PREPARE / NAVIGATE 工具。
import type {
  Application, AppState, Job, ProgressStage, RecruitmentEvent, ResumeVersion,
} from './types'
import { STAGE_LABEL, STAGE_ORDER } from './types'
import type {
  AgentChoice, AgentPendingAction, AgentPlan, AgentPlanStep, AgentToolName, AgentToolResult, AgentView,
} from './agentTypes'
import { runAgentTool } from './agentTools'
import { summarizeStep } from './agentPlanner'
import { isActiveFact } from './dedup'

export const RULE_SOURCE = '基础建议 · 未调用智能服务'

export type AssistantIcon =
  | 'plan' | 'resume' | 'calendar' | 'interview' | 'match'
  | 'search' | 'apply' | 'weak' | 'profile' | 'versions' | 'job'

export interface AssistantAction {
  id: string
  label: string
  description: string
  icon: AssistantIcon
}

export interface AssistantPageContext {
  module: string
  sub: string
  pageLabel: string
  objectLabel: string | null
  job: Job | null
  version: ResumeVersion | null
  application: Application | null
  event: RecruitmentEvent | null
}

export type ReplyTone = 'ok' | 'warn' | 'bad' | 'muted' | 'info'

export interface ReplyStat { value: string; label: string; tone?: ReplyTone }
export interface ReplyRow {
  primary: string
  secondary?: string
  meta?: string
  href?: string
  badge?: string
  tone?: ReplyTone
}
export interface ReplySection {
  kind: 'text' | 'list' | 'rows' | 'bars'
  title?: string
  text?: string
  tone?: ReplyTone
  items?: string[]
  rows?: ReplyRow[]
  bars?: { label: string; value: number; note?: string }[]
}
export interface ReplyLink { label: string; href: string; primary?: boolean }
export interface ReplyChoice {
  label: string
  description?: string
  plan?: AgentPlan
  text?: string
  mode?: 'rule' | 'ai'
}
export interface ReplyChoicePrompt {
  title?: string
  description?: string
  options: ReplyChoice[]
}
export interface ReplyDebugStep {
  tool: string
  args: string
  ok: boolean
  summary: string
  error?: string
}
export interface AssistantReply {
  id: string
  kind: 'answer' | 'clarify' | 'refused' | 'error' | 'pending' | 'info'
  icon: AssistantIcon
  title: string
  subtitle?: string
  stats?: ReplyStat[]
  sections: ReplySection[]
  links: ReplyLink[]
  pending?: AgentToolResult['pending']
  note?: string
  debug?: { intent: string; steps: ReplyDebugStep[] }
  source: string
}

export type AssistantResolution =
  | { kind: 'execute'; plan: AgentPlan }
  | { kind: 'choice'; prompt: ReplyChoicePrompt }
  | { kind: 'message'; payload: AssistantPayload }

export interface AssistantPayload {
  reply: AssistantReply
  choices?: ReplyChoicePrompt
}

const MODULE_LABEL: Record<string, string> = {
  resume: '简历中心', match: '岗位匹配', search: '岗位搜索', apply: '岗位投递',
  schedule: '投后日程', assessment: '网申测评', interview: '模拟面试',
}
const SUB_LABEL: Record<string, string> = {
  'resume/master': '主简历', 'resume/tailored': '定制简历', 'resume/audit': '简历诊断', 'resume/fields': '网申字段',
  'schedule/dashboard': '投后概览', 'schedule/kanban': '投递看板', 'schedule/calendar': '日程日历', 'schedule/notices': '通知解析',
  match: '岗位匹配', search: '岗位搜索', apply: '岗位投递', assessment: '网申测评', interview: '模拟面试',
}

// 07C：演示与个人空间的状态本来就分开存储，本层只读传入的 state，不跨空间取数。
export function jobLabel(job: Job | null | undefined): string {
  if (!job) return '岗位记录缺失'
  return `${job.company} · ${job.title}`
}

export function versionLabel(version: ResumeVersion, state: AppState): string {
  const job = version.jobId ? state.jobs.find(j => j.id === version.jobId) : null
  return `${version.name}${job ? ` · ${jobLabel(job)}` : ' · 通用 / 母版'}`
}

function parseRoute(hash: string) {
  const raw = (hash || '').replace(/^#\/?/, '')
  const [path, query = ''] = raw.split('?')
  const parts = path.split('/').filter(Boolean)
  const params = new URLSearchParams(query)
  const fallback = new URLSearchParams(parts.slice(1).join('/'))
  fallback.forEach((value, key) => { if (!params.has(key)) params.set(key, value) })
  return { parts, params }
}

function sortedVersions(state: AppState): ResumeVersion[] {
  return [...state.versions].sort((a, b) => b.confirmedAt.localeCompare(a.confirmedAt))
}

function latestVersionForJob(state: AppState, jobId: string): ResumeVersion | null {
  return sortedVersions(state).find(v => v.jobId === jobId) ?? null
}

function eligibleApplications(state: AppState): Application[] {
  return state.applications.filter(a => !!a.resumeVersionId
    && state.jobs.some(j => j.id === a.jobId)
    && state.versions.some(v => v.id === a.resumeVersionId))
}

function appVersion(state: AppState, app: Application | null): ResumeVersion | null {
  return app?.resumeVersionId ? state.versions.find(v => v.id === app.resumeVersionId) ?? null : null
}

function appJob(state: AppState, app: Application | null): Job | null {
  return app ? state.jobs.find(j => j.id === app.jobId) ?? null : null
}

function step(tool: AgentToolName, args: Record<string, unknown> = {}, reason?: string): AgentPlanStep {
  return reason ? { tool, args, reason } : { tool, args }
}

function plan(intent: string, steps: AgentPlanStep[]): AgentPlan {
  return { intent, steps }
}

export function getPageContext(hash: string, state: AppState): AssistantPageContext {
  const { parts, params } = parseRoute(hash)
  const rawModule = parts[0] || 'resume'
  const module = MODULE_LABEL[rawModule] ? rawModule : 'resume'
  const sub = parts[1] || (module === 'resume' ? 'master' : module === 'schedule' ? 'dashboard' : '')
  const rest = parts.slice(2).join('/')
  const pageLabel = SUB_LABEL[`${module}/${sub}`] ?? SUB_LABEL[module] ?? MODULE_LABEL[module]

  let job: Job | null = null
  let version: ResumeVersion | null = null
  let application: Application | null = null
  let event: RecruitmentEvent | null = null

  if (module === 'resume' && sub === 'tailored') {
    job = state.jobs.find(j => j.id === rest) ?? state.jobs[0] ?? null
  } else if (module === 'resume' && sub === 'audit') {
    version = state.versions.find(v => v.id === rest) ?? state.versions[state.versions.length - 1] ?? null
    job = version?.jobId ? state.jobs.find(j => j.id === version!.jobId) ?? null : null
  } else if (module === 'match') {
    // 当前选中的岗位是唯一隐含上下文：只有路由明确带 jobId 才使用，绝不回退到“第一个岗位”。
    job = sub ? state.jobs.find(j => j.id === sub) ?? null : state.jobs[0] ?? null
    if (job) {
      const jobVersions = sortedVersions(state).filter(v => v.jobId === job!.id)
      const master = sortedVersions(state).find(v => v.jobId === null) ?? null
      const explicit = rest ? state.versions.find(v => v.id === rest && (v.jobId === job!.id || v.jobId === null)) ?? null : null
      // 只使用该岗位版本或通用母版；新岗位没有版本时不借用其他岗位的旧版本。
      version = explicit ?? jobVersions[0] ?? master
    }
  } else if (module === 'schedule' && sub === 'kanban') {
    application = state.applications.find(a => a.id === rest) ?? null
    job = appJob(state, application)
    version = appVersion(state, application)
  } else if (module === 'schedule' && sub === 'calendar') {
    event = state.events.find(e => e.id === rest) ?? null
    application = event?.applicationId
      ? state.applications.find(a => a.id === event!.applicationId) ?? null
      : null
    job = appJob(state, application)
    version = appVersion(state, application)
  } else if (module === 'apply') {
    application = state.applications.find(a => a.id === params.get('app')) ?? null
    const requestedJob = state.jobs.find(j => j.id === params.get('job')) ?? null
    const firstJobWithVersion = state.jobs.find(j => state.versions.some(v => v.jobId === j.id)) ?? null
    job = appJob(state, application)
      ?? (requestedJob && state.versions.some(v => v.jobId === requestedJob.id) ? requestedJob : firstJobWithVersion)
      ?? state.jobs[0]
      ?? null
    version = appVersion(state, application)
      ?? (job ? state.versions.find(v => v.id === (params.get('resume') ?? '') && v.jobId === job!.id)
        ?? state.versions.find(v => v.jobId === job!.id)
        ?? null : null)
  } else if (module === 'interview' || module === 'assessment') {
    application = state.applications.find(a => a.id === params.get('app')) ?? null
    job = appJob(state, application) ?? state.jobs.find(j => j.id === params.get('job')) ?? null
    version = appVersion(state, application)
      ?? state.versions.find(v => v.id === (params.get('resume') ?? ''))
      ?? (job ? latestVersionForJob(state, job.id) : null)
    if (module === 'interview' && !application) {
      application = eligibleApplications(state)[0] ?? null
      job = appJob(state, application) ?? job
      version = appVersion(state, application) ?? version
    }
  }

  let objectLabel: string | null = null
  if (application) {
    const j = appJob(state, application)
    objectLabel = j ? jobLabel(j) : '申请记录'
  } else if (event) {
    objectLabel = event.title
  } else if (module === 'resume' && sub === 'audit') {
    objectLabel = version ? versionLabel(version, state) : job ? jobLabel(job) : null
  } else if (module === 'match' && job && version) {
    objectLabel = `${jobLabel(job)} · ${version.name}`
  } else if (job) {
    objectLabel = jobLabel(job)
  } else if (version) {
    objectLabel = versionLabel(version, state)
  }

  return { module, sub, pageLabel, objectLabel, job, version, application, event }
}

// 异步 AI 结果只允许落在同一页面上下文与同一存储空间；否则丢弃，避免旧岗位结果覆盖新岗位。
export function pageContextSignature(ctx: AssistantPageContext, space: string): string {
  return JSON.stringify({
    space,
    module: ctx.module,
    sub: ctx.sub,
    jobId: ctx.job?.id ?? null,
    versionId: ctx.version?.id ?? null,
    applicationId: ctx.application?.id ?? null,
    eventId: ctx.event?.id ?? null,
  })
}

// 待确认任务的绑定签名：只含空间与业务对象，不含页面/子视图，避免仅在模块间浏览就误判。
export function pendingContextSignature(ctx: AssistantPageContext, space: string): string {
  return JSON.stringify({
    space,
    jobId: ctx.job?.id ?? null,
    versionId: ctx.version?.id ?? null,
    applicationId: ctx.application?.id ?? null,
  })
}

// 待确认任务只在其岗位/版本/申请仍然存在且与当前页面一一对应时可执行。
// 一旦因岗位/版本/申请或空间切换被判失效，调用方应把 invalidated 持久化，切回原岗位也不能复活。
export function pendingActionStatus(
  pending: AgentPendingAction,
  ctx: AssistantPageContext,
  state: AppState,
  opts?: { invalidated?: boolean },
): 'ok' | 'stale' {
  if (opts?.invalidated) return 'stale'
  const jobId = pending.context?.jobId
  const versionId = pending.context?.resumeVersionId
  const applicationId = pending.context?.applicationId
  if (jobId) {
    if (!state.jobs.some(j => j.id === jobId)) return 'stale'
    if (!ctx.job || ctx.job.id !== jobId) return 'stale'
  }
  if (versionId) {
    const version = state.versions.find(v => v.id === versionId)
    if (!version) return 'stale'
    if (jobId && version.jobId !== null && version.jobId !== jobId) return 'stale'
    if (!ctx.version || ctx.version.id !== versionId) return 'stale'
  }
  if (applicationId) {
    const application = state.applications.find(a => a.id === applicationId)
    if (!application) return 'stale'
    if (jobId && application.jobId !== jobId) return 'stale'
    if (versionId && application.resumeVersionId && application.resumeVersionId !== versionId) return 'stale'
    if (!ctx.application || ctx.application.id !== applicationId) return 'stale'
  }
  return 'ok'
}

export function homeActions(): AssistantAction[] {
  return [
    { id: 'home.plan', label: '帮我规划求职方向', description: '看清当前进展，整理下一步该做什么', icon: 'plan' },
    { id: 'home.audit', label: '帮我检查简历', description: '检查已冻结版本，找出最值得先改的地方', icon: 'resume' },
    { id: 'home.schedule', label: '帮我查看近期安排', description: '未来两周的面试、测评与截止时间', icon: 'calendar' },
    { id: 'home.interview', label: '陪我练习面试', description: '用已绑定简历的申请做一次模拟练习', icon: 'interview' },
  ]
}

export function contextActions(ctx: AssistantPageContext, state: AppState): AssistantAction[] {
  const hasJobs = state.jobs.length > 0
  const hasVersions = state.versions.length > 0
  const hasApps = state.applications.length > 0
  const actions: AssistantAction[] = []
  const add = (id: string, label: string, description: string, icon: AssistantIcon) => {
    if (actions.length < 4 && !actions.some(a => a.id === id)) actions.push({ id, label, description, icon })
  }

  if (ctx.module === 'resume' && ctx.sub === 'master') {
    add('ctx.profile', '检查资料完整性', '看看哪些资料待确认、哪些字段还缺失', 'profile')
    add('ctx.audit-latest', '检查最近的简历版本', '只读诊断，不改动主简历', 'resume')
    if (hasVersions) add('ctx.versions', '查看简历版本', '已冻结的版本和各自绑定的岗位', 'versions')
  } else if (ctx.module === 'resume' && ctx.sub === 'tailored') {
    if (hasJobs) add('ctx.match-current', '检查当前岗位匹配', '对照 JD 看看优势与缺口', 'match')
    add('ctx.audit-job', '检查岗位版本', '诊断前先确认使用哪一版', 'resume')
    if (ctx.job) add('ctx.job-detail', '查看岗位 JD', '确认岗位要求和来源声明', 'job')
  } else if (ctx.module === 'resume' && ctx.sub === 'audit') {
    add('ctx.audit-current', '检查当前版本', '对这份冻结版本做只读诊断', 'resume')
    add('ctx.weak', '查看面试薄弱点', '从已保存的练习记录汇总', 'weak')
    if (hasVersions) add('ctx.versions', '查看其他版本', '切换或核对不同岗位的版本', 'versions')
  } else if (ctx.module === 'resume' && ctx.sub === 'fields') {
    add('ctx.profile', '检查资料完整性', '字段来自已确认资料，先补缺口', 'profile')
    if (hasVersions) add('ctx.versions', '查看简历版本', '网申附件需要已冻结的岗位版本', 'versions')
  } else if (ctx.module === 'match') {
    add('ctx.match-current', '分析当前岗位匹配', '按当前选中的岗位和版本核对', 'match')
    if (ctx.job) add('ctx.tailor-current', '为当前岗位定制简历', '进入定制简历，仍需你审核保存', 'resume')
    if (ctx.job) add('ctx.job-detail', '查看岗位 JD', '再核对一遍岗位要求', 'job')
    if (hasApps) add('ctx.applications', '查看相关申请进度', '投递状态与已绑定版本', 'apply')
  } else if (ctx.module === 'search') {
    add('ctx.plan', '帮我规划求职方向', '从已有资料和投递记录看下一步', 'plan')
    add('ctx.audit-latest', '检查最近的简历版本', '投递前先做一次只读诊断', 'resume')
    add('ctx.events', '查看近期安排', '别错过面试、测评和截止时间', 'calendar')
  } else if (ctx.module === 'apply') {
    if (ctx.job) add('ctx.prepare-application', '准备投递材料', '整理字段、附件与缺失项', 'apply')
    if (ctx.job) add('ctx.match-current', '检查岗位匹配', '确认这份简历是否对得上 JD', 'match')
    if (hasApps) add('ctx.applications', '查看申请进度', '已投递记录与阶段', 'apply')
    add('ctx.events', '查看近期安排', '面试、测评与截止时间', 'calendar')
  } else if (ctx.module === 'schedule' && ctx.sub === 'dashboard') {
    add('ctx.plan', '帮我规划求职方向', '结合投递进展整理下一步', 'plan')
    add('ctx.applications', '查看申请进度', '按阶段查看全部申请', 'apply')
    add('ctx.events', '查看近期安排', '未来两周的已确认事项', 'calendar')
  } else if (ctx.module === 'schedule' && ctx.sub === 'kanban') {
    if (ctx.application) add('ctx.practice-current', '用这条申请练面试', '基于已锁定版本进入模拟', 'interview')
    if (ctx.application) add('ctx.weak', '查看这条申请的薄弱点', '从已保存的练习记录汇总', 'weak')
    add('ctx.applications', '查看全部申请进度', '切换到其他申请记录', 'apply')
    add('ctx.events', '查看近期安排', '与申请关联的面试和截止', 'calendar')
  } else if (ctx.module === 'schedule' && ctx.sub === 'calendar') {
    add('ctx.events', '汇总近期安排', '未来两周的面试、测评与截止', 'calendar')
    if (hasApps) add('ctx.applications', '查看申请进度', '确认事项对应的申请状态', 'apply')
    add('ctx.weak', '查看面试薄弱点', '为下一场面试做准备', 'weak')
  } else if (ctx.module === 'schedule' && ctx.sub === 'notices') {
    add('ctx.notice', '准备解析招聘通知', '确认后进入通知解析页逐项核对', 'calendar')
    add('ctx.events', '查看近期安排', '已确认的事项都会进入日历', 'calendar')
  } else if (ctx.module === 'assessment') {
    add('ctx.weak', '汇总薄弱知识点', '结合复盘与原创练习结果', 'weak')
    add('ctx.practice-review', '查看面试复盘', '最近练习的得分与建议', 'interview')
    add('ctx.events', '查看近期安排', '测评截止与面试时间', 'calendar')
  } else if (ctx.module === 'interview') {
    if (ctx.application) add('ctx.practice-current', '开始当前申请的练习', '岗位、版本与申请三者绑定校验', 'interview')
    add('ctx.practice-review', '查看面试复盘', '最近练习的得分与复习建议', 'interview')
    add('ctx.weak', '查看薄弱知识点', '把常错的主题集中复习', 'weak')
  }

  if (actions.length < 2) {
    add('ctx.plan', '帮我规划求职方向', '从已有资料和投递记录看下一步', 'plan')
    add('ctx.events', '查看近期安排', '未来两周的面试、测评与截止', 'calendar')
  }
  return actions.slice(0, 4)
}

function auditChoice(versions: ResumeVersion[], state: AppState, title: string, description: string): AssistantResolution {
  if (!versions.length) {
    return {
      kind: 'message',
      payload: messagePayload(
        '还没有可检查的简历',
        '目前没有冻结的简历版本。先在「定制简历」里审核表达并保存版本，我才能做只读诊断；助手不会修改主简历。',
        [
          { label: '去定制简历', href: '#/resume/tailored', primary: true },
          { label: '先检查资料完整性', href: '#/resume/master' },
        ],
      ),
    }
  }
  if (versions.length === 1) {
    return { kind: 'execute', plan: plan('AUDIT_RESUME', [step('audit_resume', { resumeVersionId: versions[0].id }, '检查已保存的简历版本')]) }
  }
  return {
    kind: 'choice',
    prompt: {
      title,
      description,
      options: sortedVersions({ ...state, versions }).map(v => ({
        label: v.name,
        description: `${v.jobId ? jobLabel(state.jobs.find(j => j.id === v.jobId)) : '通用 / 母版'} · 冻结于 ${v.confirmedAt.slice(0, 10)}`,
        plan: plan('AUDIT_RESUME', [step('audit_resume', { resumeVersionId: v.id }, '检查所选简历版本')]),
      })),
    },
  }
}

function matchChoice(state: AppState, job: Job, preferred: ResumeVersion | null): AssistantResolution {
  const options = sortedVersions(state).filter(v => v.jobId === job.id || v.jobId === null)
  if (preferred && options.some(v => v.id === preferred.id)) {
    return { kind: 'execute', plan: plan('ANALYZE_JOB_MATCH', [step('analyze_job_match', { jobId: job.id, resumeVersionId: preferred.id }, '分析当前岗位与版本')]) }
  }
  if (!options.length) {
    return {
      kind: 'message',
      payload: messagePayload(
        '这个岗位还没有可用简历',
        `「${jobLabel(job)}」还没有冻结的简历版本。先为该岗位保存一个定制版本，再做匹配分析。`,
        [
          { label: '去定制简历', href: `#/resume/tailored/${job.id}`, primary: true },
          { label: '查看岗位 JD', href: `#/match/${job.id}` },
        ],
      ),
    }
  }
  if (options.length === 1) {
    return { kind: 'execute', plan: plan('ANALYZE_JOB_MATCH', [step('analyze_job_match', { jobId: job.id, resumeVersionId: options[0].id }, '分析岗位与唯一可用版本')]) }
  }
  return {
    kind: 'choice',
    prompt: {
      title: '用哪一版简历做匹配？',
      description: '多份版本都能对应该岗位，请选择一份；助手不会替你猜。',
      options: options.map(v => ({
        label: v.name,
        description: `${v.jobId === null ? '通用 / 母版' : '岗位定制版'} · 冻结于 ${v.confirmedAt.slice(0, 10)}`,
        plan: plan('ANALYZE_JOB_MATCH', [step('analyze_job_match', { jobId: job.id, resumeVersionId: v.id }, '分析所选简历版本')]),
      })),
    },
  }
}

function interviewResolution(state: AppState, preferred: Application | null): AssistantResolution {
  const apps = eligibleApplications(state)
  if (preferred && apps.some(a => a.id === preferred.id)) {
    return { kind: 'execute', plan: plan('PREPARE_MOCK_INTERVIEW', [step('start_mock_interview', { applicationId: preferred.id }, '从当前申请进入模拟面试')]) }
  }
  if (!apps.length) {
    return {
      kind: 'message',
      payload: messagePayload(
        '暂时还不能开始模拟面试',
        '模拟面试需要一条已绑定冻结简历的申请。先完成简历定制并锁定版本，再把它加入投递看板；助手不会代你创建申请或作答。',
        [
          { label: '去定制简历', href: '#/resume/tailored', primary: true },
          { label: '打开投递看板', href: '#/schedule/kanban' },
        ],
      ),
    }
  }
  if (apps.length === 1) {
    const app = apps[0]
    return { kind: 'execute', plan: plan('PREPARE_MOCK_INTERVIEW', [step('start_mock_interview', { applicationId: app.id }, '从唯一可用申请进入模拟面试')]) }
  }
  return {
    kind: 'choice',
    prompt: {
      title: '想先练哪一条申请？',
      description: '这些申请都已锁定简历版本，选择后会进入模拟面试页。',
      options: apps.map(a => {
        const j = appJob(state, a)
        const v = appVersion(state, a)
        return {
          label: j ? jobLabel(j) : '申请记录',
          description: `阶段：${STAGE_LABEL[a.progressStage]} · 简历：${v?.name ?? '已锁定'} · 投递 ${a.submittedAt}`,
          plan: plan('PREPARE_MOCK_INTERVIEW', [step('start_mock_interview', { applicationId: a.id }, '从所选申请进入模拟面试')]),
        }
      }),
    },
  }
}

export function resolveAction(id: string, ctx: AssistantPageContext, state: AppState): AssistantResolution {
  const versionsNewest = sortedVersions(state)
  const noApps = (): AssistantResolution => ({
    kind: 'message',
    payload: messagePayload(
      '还没有申请记录',
      '当前空间还没有投递记录。先在投递看板创建申请并绑定已冻结的简历版本，再查看进度或做模拟面试。',
      [
        { label: '打开投递看板', href: '#/schedule/kanban', primary: true },
        { label: '去定制简历', href: '#/resume/tailored' },
      ],
    ),
  })

  switch (id) {
    case 'home.plan':
    case 'ctx.plan':
      return {
        kind: 'execute',
        plan: plan('CAREER_PLAN', [
          step('get_profile_summary', {}, '读取已确认资料与缺失项'),
          ...(state.applications.length ? [step('list_applications', {}, '读取已保存的投递记录')] : []),
          step('list_upcoming_events', { days: 14 }, '读取未来两周的已确认安排'),
        ]),
      }

    case 'home.audit':
      return auditChoice(versionsNewest, state, '想先检查哪一版简历？', '你有多个冻结版本，选择后做只读诊断，不会修改任何资料。')

    case 'home.schedule':
    case 'ctx.events':
      return { kind: 'execute', plan: plan('QUERY_UPCOMING', [step('list_upcoming_events', { days: 14 }, '读取未来两周的已确认安排')]) }

    case 'home.interview':
    case 'ctx.practice-current':
      return interviewResolution(state, ctx.application)

    case 'ctx.profile':
      return { kind: 'execute', plan: plan('QUERY_PROFILE', [step('get_profile_summary', {}, '读取资料完整度')]) }

    case 'ctx.versions':
      if (!versionsNewest.length) {
        return {
          kind: 'message',
          payload: messagePayload(
            '还没有简历版本',
            '定制简历审核完成后会保存为冻结版本，岗位匹配、诊断和网申附件都使用这些版本。',
            [{ label: '去定制简历', href: '#/resume/tailored', primary: true }],
          ),
        }
      }
      return { kind: 'execute', plan: plan('QUERY_VERSIONS', [step('list_resume_versions', {}, '列出现有简历版本')]) }

    case 'ctx.audit-current':
      if (ctx.version) return auditChoice([ctx.version], state, '', '')
      return auditChoice(versionsNewest, state, '想先检查哪一版简历？', '选择一份冻结版本做只读诊断。')

    case 'ctx.audit-latest':
      return auditChoice(versionsNewest.slice(0, 1), state, '', '')

    case 'ctx.audit-job': {
      if (!ctx.job) {
        return { kind: 'message', payload: messagePayload('还没有选中岗位', '打开一个岗位或先在定制简历中选择岗位，再检查对应版本。', [{ label: '打开岗位匹配', href: '#/match', primary: true }]) }
      }
      const versions = sortedVersions(state).filter(v => v.jobId === ctx.job!.id)
      if (!versions.length) {
        return {
          kind: 'message',
          payload: messagePayload(
            '这个岗位还没有简历版本',
            `「${jobLabel(ctx.job)}」还没有保存过定制版本。母版不能直接作为投递附件，请先保存岗位版本。`,
            [{ label: '去定制简历', href: `#/resume/tailored/${ctx.job.id}`, primary: true }],
          ),
        }
      }
      return auditChoice(versions, state, '检查哪一版岗位简历？', '这些版本都绑定当前岗位。')
    }

    case 'ctx.match-current': {
      if (!ctx.job) {
        return { kind: 'message', payload: messagePayload('还没有选中岗位', '请先在页面里选择一个岗位，或告诉我想分析的公司和职位名称。', [{ label: '打开岗位匹配', href: '#/match', primary: true }]) }
      }
      return matchChoice(state, ctx.job, ctx.version)
    }

    case 'ctx.tailor-current': {
      if (!ctx.job) {
        return { kind: 'message', payload: messagePayload('还没有选中岗位', '请先在页面里选择一个岗位，再准备定制简历。', [{ label: '打开岗位匹配', href: '#/match', primary: true }]) }
      }
      return { kind: 'execute', plan: plan('PREPARE_RESUME_TAILORING', [step('prepare_resume_tailoring', { jobId: ctx.job.id }, '准备当前岗位的定制简历')]) }
    }

    case 'ctx.job-detail': {
      if (!ctx.job) {
        return { kind: 'message', payload: messagePayload('还没有选中岗位', '请先在页面里选择一个岗位，再查看 JD。', [{ label: '打开岗位匹配', href: '#/match', primary: true }]) }
      }
      return { kind: 'execute', plan: plan('QUERY_JOB', [step('get_job_details', { jobId: ctx.job.id }, '读取当前岗位详情')]) }
    }

    case 'ctx.applications':
      if (!state.applications.length) return noApps()
      return { kind: 'execute', plan: plan('QUERY_APPLICATIONS', [step('list_applications', {}, '读取已保存的投递记录')]) }

    case 'ctx.prepare-application': {
      if (!ctx.job) {
        return { kind: 'message', payload: messagePayload('还没有选中岗位', '请先在页面里选择一个岗位，再准备投递材料。', [{ label: '打开投递准备', href: '#/apply', primary: true }]) }
      }
      const version = ctx.version?.jobId === ctx.job.id ? ctx.version : latestVersionForJob(state, ctx.job.id)
      if (!version) {
        return {
          kind: 'message',
          payload: messagePayload(
            '这个岗位还没有可投递版本',
            `「${jobLabel(ctx.job)}」缺少已冻结的岗位版本，无法整理网申附件。先保存定制版本，再回来准备投递。`,
            [
              { label: '去定制简历', href: `#/resume/tailored/${ctx.job.id}`, primary: true },
              { label: '打开投递准备', href: '#/apply' },
            ],
          ),
        }
      }
      return {
        kind: 'execute',
        plan: plan('PREPARE_APPLICATION', [step('prepare_application', { jobId: ctx.job.id, resumeVersionId: version.id }, '准备岗位投递材料')]),
      }
    }

    case 'ctx.practice-review':
      return { kind: 'execute', plan: plan('QUERY_PRACTICE_REVIEW', [step('get_practice_review', ctx.application ? { applicationId: ctx.application.id } : {}, '读取练习复盘')]) }

    case 'ctx.weak':
      return { kind: 'execute', plan: plan('QUERY_WEAK_TOPICS', [step('get_weak_topics', ctx.application ? { applicationId: ctx.application.id } : {}, '汇总薄弱知识点')]) }

    case 'ctx.notice':
      return { kind: 'execute', plan: plan('PREPARE_NOTICE_EXTRACTION', [step('prepare_notice_extraction', {}, '准备解析招聘通知')]) }

    case 'ctx.search':
      return { kind: 'execute', plan: plan('PREPARE_JOB_SEARCH', [step('search_jobs', {}, '准备岗位搜索')]) }

    default:
      return {
        kind: 'message',
        payload: messagePayload('暂时无法执行这个操作', '请刷新页面后重试，或直接输入你想查询的岗位、简历或日程。', []),
      }
  }
}

export function messagePayload(title: string, text: string, links: ReplyLink[], source = RULE_SOURCE): AssistantPayload {
  return {
    reply: {
      id: '', kind: 'info', icon: 'plan', title,
      sections: [{ kind: 'text', text }],
      links, source,
    },
  }
}

function emptyNoteForPending(kind: string): string {
  if (kind === 'RESUME_TAILORING') return '确认后只会打开定制简历页；仍需你逐条审核表达并手动保存版本。'
  if (kind === 'NOTICE_EXTRACTION') return '确认后只会打开通知解析页；仍需你粘贴并核对原文、逐项确认。'
  if (kind === 'MOCK_INTERVIEW') return '确认后只会打开模拟面试页；题目与作答由你在页面内完成。'
  if (kind === 'JOB_SEARCH') return '确认后只会打开岗位搜索页；检索和导入由你手动完成，助手不抓取网页。'
  if (kind === 'APPLICATION_PREP') return '确认后只会打开发送前的材料准备单；不会提交申请或登录招聘账号。'
  return '确认后只进入对应业务页面，不会自动写入或提交。'
}

function pendingReply(result: AgentToolResult, planIntent: string, source: string): AssistantReply {
  const pending = result.pending!
  return {
    id: '', kind: 'pending', icon: 'apply', title: pending.title,
    sections: [{ kind: 'text', text: emptyNoteForPending(pending.kind) }],
    links: [], pending, source,
    note: '助手只准备入口，不保存、不提交，也不会绕过你的确认。',
    debug: { intent: planIntent, steps: [] },
  }
}

interface DirectionTrack {
  key: string
  label: string
  description: string
  re: RegExp
  terms: string[]
  searchTerms: string[]
}

const DIRECTION_TRACKS: DirectionTrack[] = [
  {
    key: 'agent',
    label: 'AI 应用 / Agent 开发',
    description: '把大模型、RAG 与工具调用做成可运行的产品或工作流',
    re: /agent|智能体|llm|大语言模型|大模型|rag|检索增强|function\s*calling|工具调用|langchain|langgraph|llamaindex|prompt|提示词|embedding|向量|ollama|gguf|fastapi/i,
    terms: ['Agent', 'LLM', 'RAG', 'Function Calling', '工具调用', 'LangChain', 'LangGraph', 'Prompt', '提示词', 'Embedding', 'FastAPI', 'Ollama'],
    searchTerms: ['Agent 开发', 'LLM 应用', 'AI 应用工程'],
  },
  {
    key: 'research',
    label: 'AI 算法 / 研究',
    description: '模型训练、微调、实验设计与论文/科研产出',
    re: /pytorch|tensorflow|qlora|lora|微调|fine-?tuning|yolo|模型训练|算法|论文|科研|实验|数据集|baseline/i,
    terms: ['PyTorch', 'TensorFlow', 'QLoRA', 'LoRA', '微调', 'YOLO', '模型训练', '算法', '论文', '科研'],
    searchTerms: ['AI 算法', '机器学习', '模型训练'],
  },
  {
    key: 'data',
    label: '数据分析 / 商业分析',
    description: '从数据清洗、指标口径到分析结论和看板表达',
    re: /sql|python|excel|tableau|power\s*bi|数据分析|数据清洗|漏斗|看板|统计|建模|可视化|商业分析|业务分析|市场测算/i,
    terms: ['SQL', 'Python', 'Excel', 'Tableau', 'Power BI', '数据分析', '数据清洗', '漏斗', '看板', '统计', '建模', '商业分析'],
    searchTerms: ['数据分析', '商业分析', '业务分析'],
  },
  {
    key: 'frontend',
    label: '前端 / Web 开发',
    description: '把界面、交互与接口连接成可交付的 Web 产品',
    re: /react|vue|typescript|javascript|前端|web|小程序|页面|组件|css|html/i,
    terms: ['React', 'Vue', 'TypeScript', 'JavaScript', '前端', 'Web', '小程序', '组件'],
    searchTerms: ['前端开发', 'Web 开发', '小程序开发'],
  },
  {
    key: 'backend',
    label: '后端 / 工程开发',
    description: '服务端接口、数据库、部署与工程化能力',
    re: /java|golang|\bgo\b|node\.?js|mysql|postgres|redis|docker|kubernetes|linux|后端|服务端|接口|数据库|部署/i,
    terms: ['Java', 'Go', 'Node.js', 'MySQL', 'Docker', 'Kubernetes', 'Linux', '后端', '服务端', '接口'],
    searchTerms: ['后端开发', '服务端开发', '研发工程师'],
  },
  {
    key: 'product',
    label: '产品 / 运营',
    description: '需求分析、用户研究、活动运营与业务推进',
    re: /产品经理|产品设计|运营|用户研究|增长|市场|咨询|需求分析|商业分析|项目管理|活动策划/i,
    terms: ['产品', '运营', '用户研究', '增长', '市场', '咨询', '需求分析', '项目管理'],
    searchTerms: ['产品经理', '产品运营', '商业咨询'],
  },
]

function directionEvidence(state: AppState) {
  const confirmed = state.facts.filter(f => isActiveFact(f) && f.confirmationStatus === 'CONFIRMED')
  if (confirmed.length) {
    return {
      sourceLabel: '已确认资料',
      items: confirmed.map(f => ({ title: f.title, org: f.org, text: f.text, type: f.type })),
    }
  }
  const version = sortedVersions(state)[0]
  if (!version) return { sourceLabel: '', items: [] }
  return {
    sourceLabel: `冻结版本「${version.name}」`,
    items: version.contentSnapshot.map(f => ({ title: f.title, org: f.org, text: f.text, type: f.type })),
  }
}

// “我适合什么岗位”的本地回答：只按已确认事实做关键词归类，不推荐具体职位，也不冒充模型结论。
export function buildDirectionReply(state: AppState, source: string): AssistantReply {
  const evidence = directionEvidence(state)
  if (!evidence.items.length) {
    return {
      id: '', kind: 'info', icon: 'profile', title: '先有可分析的简历内容',
      sections: [{
        kind: 'text',
        text: '当前空间还没有已确认的简历事实。先在主简历中导入或补充经历，并确认资料后，我才能根据事实整理方向线索。',
      }],
      links: [
        { label: '去主简历补充资料', href: '#/resume/master', primary: true },
        { label: '查看岗位搜索', href: '#/search' },
      ],
      note: '不会根据空白资料猜测方向，也不调用模型。',
      source,
    }
  }

  const scored = DIRECTION_TRACKS.map(track => {
    const facts = evidence.items.filter(f => track.re.test(`${f.title} ${f.org} ${f.text}`))
    const terms = [...new Set(facts.flatMap(f => {
      const corpus = `${f.title} ${f.text}`.toLowerCase()
      return track.terms.filter(term => corpus.includes(term.toLowerCase()))
    }))].slice(0, 6)
    return { track, facts, terms, score: facts.length * 10 + terms.length }
  }).filter(x => x.facts.length > 0).sort((a, b) => b.score - a.score)

  const intention = state.person.jobIntention.trim()
  const sections: ReplySection[] = [{
    kind: 'text',
    text: intention
      ? `你的求职意向是「${intention}」。下面是简历事实与几个常见方向的关键词交集，只用于缩小验证范围。`
      : '你还没有填写求职意向。下面只根据简历事实做关键词归类，帮助你先确定验证顺序，不代表岗位推荐。',
  }]

  if (scored.length) {
    sections.push({
      kind: 'rows',
      title: '更贴近的方向',
      rows: scored.slice(0, 3).map(x => ({
        primary: x.track.label,
        secondary: `${x.track.description}。证据：${x.facts.slice(0, 3).map(f => `《${f.title}》`).join('、')}${x.terms.length ? `；命中 ${x.terms.join('、')}` : ''}`,
        meta: `可用关键词：${x.track.searchTerms.join(' / ')}`,
        tone: 'info',
      })),
    })
    sections.push({
      kind: 'text',
      text: `以上判断来自${evidence.sourceLabel}中的 ${evidence.items.length} 条事实；同一段经历可能同时支持多个方向，最终要用真实 JD 的匹配结果来验证。`,
    })
  } else {
    sections.push({
      kind: 'text',
      tone: 'warn',
      text: '已确认事实里还没有足够的技术、项目或业务关键词，暂时无法可靠归类方向。建议先补充项目职责、使用的工具和可量化结果。',
    })
  }

  sections.push({
    kind: 'rows',
    title: '建议的下一步',
    rows: [
      { primary: '选一个方向做岗位匹配', secondary: '用你已有的真实岗位 JD 对照冻结简历，看证据缺口，而不是只看关键词。', href: '#/match' },
      { primary: '带着方向线索去搜索岗位', secondary: scored.length ? `可先搜：${scored[0].track.searchTerms.join('、')}` : '补充事实后再确定关键词。', href: '#/search' },
      { primary: '补全可量化结果', secondary: '把项目规模、职责边界和结果写清楚，匹配与面试都会更可靠。', href: '#/resume/master' },
    ],
  })

  return {
    id: '', kind: 'answer', icon: 'plan', title: '方向线索与下一步',
    subtitle: `基于${evidence.sourceLabel}的本地关键词归类`,
    stats: [
      { value: String(evidence.items.length), label: '可分析事实' },
      { value: String(state.versions.length), label: '冻结版本' },
      { value: String(scored.length), label: '方向线索', tone: scored.length ? 'info' : 'muted' },
    ],
    sections,
    links: [
      { label: '去岗位匹配验证', href: '#/match', primary: true },
      { label: '打开岗位搜索', href: '#/search' },
      { label: '补充主简历', href: '#/resume/master' },
    ],
    note: '本地规则按已确认事实归类，不调用模型，不是能力测评或岗位推荐；请用真实 JD 和人工判断复核。',
    source,
  }
}

export function buildCareerReply(state: AppState, results: AgentToolResult[], source: string): AssistantReply {
  const eventsView = results.find(r => r.view?.kind === 'EVENTS')?.view
  const events = eventsView?.kind === 'EVENTS' ? eventsView.items : []
  const pendingFacts = state.facts.filter(f => isActiveFact(f) && f.confirmationStatus === 'PENDING').length
  const confirmedFacts = state.facts.filter(f => isActiveFact(f) && f.confirmationStatus === 'CONFIRMED').length
  const apps = state.applications
  const active = apps.filter(a => a.progressStage !== 'REJECTED' && a.progressStage !== 'WITHDRAWN')
  const counts = new Map<ProgressStage, number>()
  for (const app of apps) counts.set(app.progressStage, (counts.get(app.progressStage) ?? 0) + 1)
  const stageRows: ReplyRow[] = STAGE_ORDER
    .filter(stage => counts.get(stage))
    .map(stage => ({ primary: STAGE_LABEL[stage], meta: `${counts.get(stage)} 条` }))

  const next: ReplyRow[] = []
  const profileEmpty = state.facts.filter(isActiveFact).length === 0 && !state.person.name.trim() && !state.person.school.trim()
  if (profileEmpty) {
    next.push({ primary: '先上传或填写简历', secondary: '当前资料库为空；先导入真实简历并确认经历，后续匹配、诊断与投递才有依据。', href: '#/resume/master' })
  }
  if (pendingFacts) {
    next.push({ primary: '先确认待确认资料', secondary: `${pendingFacts} 条资料尚未确认，确认后才会用于简历与网申导出。`, href: '#/resume/master' })
  }
  if (!state.versions.length && !profileEmpty) {
    next.push({ primary: '保存第一份定制简历', secondary: '审核表达后冻结版本，才能做岗位匹配、诊断和投递附件。', href: '#/resume/tailored' })
  } else if (state.versions.some(v => v.jobId === null)) {
    next.push({ primary: '为意向岗位保存专用版本', secondary: '母版适合作为起点，但不能作为正式网申附件。', href: '#/resume/tailored' })
  }
  const unsubmitted = apps.filter(a => a.submissionState === 'NOT_SUBMITTED').length
  if (unsubmitted) {
    next.push({ primary: '跟进未提交的申请', secondary: `${unsubmitted} 条申请仍是未提交状态，确认后再自行投递。`, href: '#/schedule/kanban' })
  } else if (!apps.length && state.versions.length) {
    next.push({ primary: '把已保存版本加入投递看板', secondary: '创建申请并绑定版本后，才能记录阶段与回执。', href: '#/schedule/kanban' })
  }
  if (events.length) {
    const e = events[0]
    next.push({ primary: `准备最近的${e.typeLabel}`, secondary: `${e.title} · ${e.startText}`, href: e.href })
  }
  if (!next.length) {
    next.push({ primary: '每周复盘一次投递进度', secondary: '当前没有待确认资料或未提交申请，可以回顾各申请阶段。', href: '#/schedule/kanban' })
  }

  const intention = state.person.jobIntention.trim()
  const sections: ReplySection[] = []
  if (profileEmpty) {
    sections.push({ kind: 'text', text: '当前资料库为空，助手没有可分析的经历；请先上传简历或手动填写，再开始岗位匹配与诊断。' })
  }
  sections.push({ kind: 'text', text: intention ? `求职意向：${intention}（来自你的个人资料）。` : '还没有填写求职意向；可在主简历中补充，助手不会替你推断方向。' })
  if (stageRows.length) sections.push({ kind: 'rows', title: '投递进展', rows: stageRows })
  else sections.push({ kind: 'text', text: '当前空间还没有投递记录。' })
  sections.push({ kind: 'rows', title: '下一步建议', rows: next.slice(0, 4) })
  if (events.length) {
    sections.push({ kind: 'rows', title: '近期安排', rows: events.slice(0, 3).map(e => ({
      primary: `${e.typeLabel} · ${e.title}`,
      secondary: `${e.startText}${e.company ? ` · ${e.company}` : ''}`,
      href: e.href,
    })) })
  }

  return {
    id: '', kind: 'answer', icon: 'plan', title: '求职进展与下一步', subtitle: '基于已保存的资料、投递记录和日程',
    stats: [
      { value: String(confirmedFacts), label: '已确认资料' },
      { value: String(apps.length), label: '申请', tone: apps.length ? 'info' : 'muted' },
      { value: String(active.length), label: '进行中', tone: active.length ? 'ok' : 'muted' },
      { value: String(events.length), label: '近期安排', tone: events.length ? 'warn' : 'muted' },
    ],
    sections,
    links: [
      { label: '打开投递看板', href: '#/schedule/kanban', primary: true },
      { label: '查看日历', href: '#/schedule/calendar' },
      { label: '检查简历', href: '#/resume/audit' },
    ],
    note: '建议由本地规则根据已保存数据生成，不调用模型，也不构成岗位推荐；涉及投递与保存的操作仍需你手动确认。',
    source,
  }
}

export function buildReplyFromResults(
  planValue: AgentPlan,
  results: AgentToolResult[],
  state: AppState,
  source: string,
): AssistantReply {
  const debugSteps: ReplyDebugStep[] = results.map((r, i) => ({
    tool: r.tool,
    args: summarizeStep(planValue.steps[i] ?? { tool: r.tool, args: {} }),
    ok: r.ok,
    summary: r.summary,
    error: r.error,
  }))
  const first = results[0]
  const pendingResult = results.find(r => r.pending)
  if (pendingResult) {
    const reply = pendingReply(pendingResult, planValue.intent, source)
    reply.debug = { intent: planValue.intent, steps: debugSteps }
    return reply
  }
  if (planValue.intent === 'CAREER_PLAN') {
    const reply = buildCareerReply(state, results, source)
    appendPartialWarnings(reply, results)
    reply.debug = { intent: planValue.intent, steps: debugSteps }
    return reply
  }
  if (planValue.intent === 'CAREER_DIRECTION') {
    const reply = buildDirectionReply(state, source)
    appendPartialWarnings(reply, results)
    reply.debug = { intent: planValue.intent, steps: debugSteps }
    return reply
  }
  if (!first) {
    const p = messagePayload('没有得到结果', '这次请求没有产生可读取的结果，请换一种说法再试。', [], source)
    p.reply.debug = { intent: planValue.intent, steps: debugSteps }
    return p.reply
  }
  // 多步计划中优先展示成功的结构化结果，并把后续失败如实补充出来，避免“第一步成功就宣称全部完成”。
  const primary = results.find(r => r.ok && r.view) ?? results.find(r => r.ok) ?? first
  if (!primary.ok) {
    return {
      id: '', kind: 'error', icon: 'plan', title: '这次没能完成',
      sections: [{ kind: 'text', text: friendlyError(primary) }],
      links: [], note: '你可以换一种说法，或直接打开对应页面手动查看。',
      debug: { intent: planValue.intent, steps: debugSteps },
      source,
    }
  }
  const reply = primary.view ? viewReply(primary.view, primary, source) : infoReply(primary, source)
  appendPartialWarnings(reply, results)
  reply.debug = { intent: planValue.intent, steps: debugSteps }
  return reply
}

function appendPartialWarnings(reply: AssistantReply, results: AgentToolResult[]): void {
  const failed = results.filter(r => !r.ok)
  if (!failed.length) return
  const messages = [...new Set(failed.map(friendlyError))].slice(0, 2)
  reply.sections.push({
    kind: 'text',
    tone: 'warn',
    text: `有 ${failed.length} 个只读步骤没有完成：${messages.join('；')} 其余结果仍然可用。`,
  })
  reply.note = [reply.note, '未完成的步骤没有修改任何资料或申请。'].filter(Boolean).join(' ')
}

export function readableText(text: string): string {
  return text
    .replace(/（[A-Za-z]{1,4}\d+[A-Za-z0-9-]*）/g, '')
    .replace(/\s*[（(][A-Za-z]{1,4}\d+[A-Za-z0-9-]*[）)]/g, '')
    .replace(/申请\s+[A-Za-z]{1,4}\d+[A-Za-z0-9-]*/g, '这条申请')
    .replace(/版本\s+[A-Za-z]{1,4}\d+[A-Za-z0-9-]*/g, '这个版本')
    .replace(/岗位\s+[A-Za-z]{1,4}\d+[A-Za-z0-9-]*/g, '这个岗位')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

function friendlyError(result: AgentToolResult): string {
  const error = result.error ?? result.summary
  if (/不唯一|多个/.test(error)) return '匹配到不止一个对象，请补充公司或岗位名称后再试。'
  if (/未找到/.test(error)) return '没有找到对应的记录。请换一个公司、岗位或简历名称再试。'
  if (/未绑定|母版/.test(error)) return '这条申请还没有锁定可用的岗位简历版本，暂时不能继续。'
  return '这次查询没有完成，请稍后重试或换一种说法。'
}

function linksFromResult(result: AgentToolResult): ReplyLink[] {
  return (result.links ?? []).map((l, i) => ({ label: l.label, href: l.href, primary: i === 0 }))
}

function infoReply(result: AgentToolResult, source: string): AssistantReply {
  const text = readableText(result.summary)
  return {
    id: '', kind: 'info', icon: 'plan',
    title: '查询结果',
    sections: [
      { kind: 'text', text },
      ...(result.bullets?.length ? [{ kind: 'list' as const, items: result.bullets.map(readableText) }] : []),
    ],
    links: linksFromResult(result), source,
  }
}

export function viewReply(view: AgentView, result: AgentToolResult, source: string): AssistantReply {
  switch (view.kind) {
    case 'MATCH': {
      const sections: ReplySection[] = []
      if (view.supported.length) {
        sections.push({ kind: 'list', title: '你的优势', tone: 'ok', items: view.supported.map(x => x.evidence ? `${x.text} · 证据：${x.evidence}` : x.text) })
      }
      if (view.partial.length) {
        sections.push({
          kind: 'rows', title: '需要补强',
          rows: view.partial.map(x => ({
            primary: x.text,
            secondary: x.reason,
            meta: x.evidence ? `已有证据：${x.evidence}` : undefined,
            tone: 'warn',
          })),
        })
      }
      if (view.missing.length) {
        sections.push({ kind: 'rows', title: '暂未覆盖', rows: view.missing.map(x => ({ primary: x.text, secondary: x.reason, tone: 'bad' })) })
      }
      if (!sections.length) sections.push({ kind: 'text', text: 'JD 没有解析出可核对的要求，请打开匹配页人工判断。' })
      return {
        id: '', kind: 'answer', icon: 'match', title: '岗位匹配分析', subtitle: `${view.jobLabel} × ${view.versionName}`,
        stats: [
          { value: String(view.supported.length), label: '已支持', tone: 'ok' },
          { value: String(view.partial.length), label: '部分支持', tone: 'warn' },
          { value: String(view.missing.length), label: '缺失', tone: 'bad' },
        ],
        sections, links: linksFromResult(result),
        note: `${view.ruleLabel}；结论来自冻结版本，仅作准备参考，请人工复核。`, source,
      }
    }
    case 'AUDIT': {
      const toneOf = (level: string): ReplyTone => level === '强证据' ? 'ok' : level === '信息不足' ? 'bad' : 'warn'
      return {
        id: '', kind: 'answer', icon: 'resume', title: '简历诊断', subtitle: `${view.versionName}${view.jobLabel ? ` · ${view.jobLabel}` : ' · 通用 / 母版'}`,
        stats: [{ value: String(view.overall), label: '综合分' }],
        sections: [
          { kind: 'text', text: view.verdict },
          { kind: 'bars', title: '维度得分', bars: view.dimensions.map(d => ({ label: d.label, value: d.score, note: d.note })) },
          ...(view.fixes.length ? [{
            kind: 'rows' as const, title: '优先关注',
            rows: view.fixes.map(f => ({
              primary: f.title, secondary: f.finding, meta: f.advice, badge: f.level, tone: toneOf(f.level),
            })),
          }] : []),
        ],
        links: linksFromResult(result),
        note: `${view.ruleLabel}；诊断只读，不会修改主简历、冻结版本或申请记录。`, source,
      }
    }
    case 'EVENTS': {
      return {
        id: '', kind: 'answer', icon: 'calendar', title: '近期安排',
        subtitle: `未来 ${view.days} 天 · ${view.items.length} 项已确认`,
        stats: [{ value: String(view.items.length), label: '项安排', tone: view.items.length ? 'warn' : 'muted' }],
        sections: view.items.length ? [{
          kind: 'rows', title: '按时间排序',
          rows: view.items.map(e => ({
            primary: `${e.typeLabel} · ${e.title}`,
            secondary: `${e.startText}${e.company ? ` · ${e.company}` : ''}${e.resumeName ? ` · 简历「${e.resumeName}」` : ''}`,
            meta: e.deadlineText ? `截止 ${e.deadlineText}` : undefined,
            href: e.href,
          })),
        }] : [{ kind: 'text', text: `未来 ${view.days} 天没有已确认的面试、测评或截止事项。` }],
        links: linksFromResult(result),
        note: '只展示你已确认保存的事件；时间以原通知和你设置的时区为准。', source,
      }
    }
    case 'APPLICATIONS': {
      return {
        id: '', kind: 'answer', icon: 'apply', title: '申请进度', subtitle: `共 ${view.items.length} 条申请`,
        stats: [{ value: String(view.items.length), label: '条申请' }],
        sections: view.items.length ? [{
          kind: 'rows',
          rows: view.items.map(a => ({
            primary: `${a.company} · ${a.title}`,
            secondary: `简历：${a.versionName ?? '未绑定'}${a.eventCount ? ` · ${a.eventCount} 项安排` : ''}`,
            badge: `${a.stageLabel} · ${a.submissionLabel}`,
            href: a.href,
          })),
        }] : [{ kind: 'text', text: '当前空间还没有申请记录。' }],
        links: linksFromResult(result),
        note: '“回执声明”只表示来源方回执，不代表本应用独立核验投递结果。', source,
      }
    }
    case 'VERSIONS': {
      return {
        id: '', kind: 'answer', icon: 'versions', title: '简历版本', subtitle: `共 ${view.items.length} 个冻结版本`,
        stats: [{ value: String(view.items.length), label: '个版本' }],
        sections: view.items.length ? [{
          kind: 'rows',
          rows: view.items.map(v => ({
            primary: v.name,
            secondary: `${v.jobLabel} · 冻结于 ${v.frozenAt}`,
            meta: v.reviewedCount ? `${v.reviewedCount} 条审核表达` : '未记录审核表达',
            href: v.href,
          })),
        }] : [{ kind: 'text', text: '还没有冻结的简历版本。' }],
        links: linksFromResult(result),
        note: '冻结版本只读；修改会发现新版本，不会覆盖历史投递使用的版本。', source,
      }
    }
    case 'PROFILE': {
      const sections: ReplySection[] = []
      if (view.pendingTitles.length) {
        sections.push({ kind: 'list', title: '待确认资料', tone: 'warn', items: view.pendingTitles })
      } else {
        sections.push({ kind: 'text', text: '没有待确认资料。' })
      }
      if (view.missing.length) {
        sections.push({ kind: 'rows', title: '信息不完整', rows: view.missing.map(m => ({ primary: m.title, meta: `缺${m.missing}`, href: '#/resume/master' })) })
      }
      if (view.noneLabels.length) {
        sections.push({ kind: 'text', text: `已明确声明没有的经历：${view.noneLabels.join('、')}。` })
      }
      sections.push({ kind: 'text', text: view.contactAuthorized ? '联系方式导出：已授权（只在你确认的网申导出中包含）。' : '联系方式导出：未授权，默认不导出。' })
      return {
        id: '', kind: 'answer', icon: 'profile', title: '资料概况',
        stats: [
          { value: String(view.confirmed), label: '已确认', tone: 'ok' },
          { value: String(view.pending), label: '待确认', tone: view.pending ? 'warn' : 'muted' },
          { value: String(view.rejected), label: '已拒绝', tone: 'muted' },
        ],
        sections, links: linksFromResult(result),
        note: '只读取资料状态，不展示或导出联系方式内容。', source,
      }
    }
    case 'JOB': {
      return {
        id: '', kind: 'answer', icon: 'job', title: `${view.company} · ${view.title}`, subtitle: view.region || '地区未填',
        sections: [
          { kind: 'text', text: `JD：${view.jd}${view.jdTruncated ? '（已截断，完整内容请打开岗位页面）' : ''}` },
          { kind: 'text', text: `来源方声明：${view.verified ? '已核验' : '未声明核验'}；本应用未独立复核官方职位。` },
          ...(view.sourceUrl ? [{ kind: 'text' as const, text: `来源：${view.sourceUrl}` }] : []),
        ],
        links: linksFromResult(result),
        note: '岗位信息以来源方页面为准，请投递前自行核对。', source,
      }
    }
    case 'PRACTICE': {
      const gaps = [...new Set(view.items.flatMap(x => x.gaps))].slice(0, 5)
      const drills = view.items[0]?.drills ?? []
      return {
        id: '', kind: 'answer', icon: 'interview', title: '面试复盘', subtitle: `最近 ${view.items.length} 场练习`,
        stats: view.items[0] ? [{ value: String(view.items[0].score), label: '最近得分' }] : [],
        sections: [
          ...(view.items.length ? [{
            kind: 'rows' as const,
            rows: view.items.map(x => ({
              primary: x.jobLabel,
              secondary: `${x.modeLabel} · ${x.providerLabel} · 答 ${x.answered}/${x.maxTurns} 题`,
              meta: x.reviewReady ? '复盘已生成' : '复盘未生成',
              badge: x.reviewReady ? '已复盘' : '未复盘',
              tone: x.reviewReady ? 'ok' as const : 'muted' as const,
            })),
          }] : []),
          ...(gaps.length ? [{ kind: 'list' as const, title: '薄弱知识点', tone: 'warn' as const, items: gaps }] : []),
          ...(drills.length ? [{ kind: 'list' as const, title: '复习建议', items: drills }] : []),
        ],
        links: linksFromResult(result),
        note: '只读当前空间的练习记录，不调用模型，也不跨空间读取。', source,
      }
    }
    case 'WEAK': {
      const hasData = view.topics.length || view.exercise.count
      return {
        id: '', kind: 'answer', icon: 'weak', title: '薄弱知识点',
        stats: [
          { value: String(view.topics.length), label: '面试薄弱点', tone: view.topics.length ? 'warn' : 'muted' },
          { value: String(view.exercise.count), label: '练习组数' },
          { value: view.exercise.count ? `${view.exercise.average}%` : '—', label: '平均正确率' },
        ],
        sections: hasData ? [
          ...(view.topics.length ? [{
            kind: 'rows' as const, title: '面试中反复出现',
            rows: view.topics.map(t => ({
              primary: t.gap, secondary: [t.jobs.join('、'), t.drill].filter(Boolean).join(' · ') || undefined, meta: `${t.count} 次`,
            })),
          }] : []),
          ...(view.exercise.wrongTags.length ? [{
            kind: 'list' as const, title: '原创练习错题标签',
            items: view.exercise.wrongTags.map(t => `${t.tag}（${t.count} 次）`),
          }] : []),
          ...(view.recommendations.length ? [{
            kind: 'list' as const, title: '推荐复习',
            items: view.recommendations.map(r => `${r.tag}：${r.prompt}`),
          }] : []),
        ] : [{ kind: 'text', text: '当前空间还没有可汇总的练习复盘或原创练习记录。' }],
        links: linksFromResult(result),
        note: '来自你已保存的模拟面试与练习记录，本地汇总，不代表能力测评结果。', source,
      }
    }
    default:
      return infoReply(result, source)
  }
}

export function clarificationPayload(planValue: AgentPlan, source = RULE_SOURCE): AssistantPayload {
  const choices: AgentChoice[] = planValue.choices ?? []
  const payload: AssistantPayload = {
    reply: {
      id: '', kind: 'clarify', icon: 'plan', title: '需要你确认一下',
      sections: [{ kind: 'text', text: readableText(planValue.clarification ?? '请补充一点信息，我再继续。') }],
      links: [], source,
    },
  }
  if (choices.length) {
    payload.choices = {
      options: choices.slice(0, 4).map(c => ({
        label: readableText(c.label),
        description: c.description ? readableText(c.description) : undefined,
        text: c.value,
      })),
    }
  }
  return payload
}

export function refusalPayload(planValue: AgentPlan, source = RULE_SOURCE): AssistantPayload {
  return {
    reply: {
      id: '', kind: 'refused', icon: 'plan', title: '这件事我不能代做',
      sections: [{ kind: 'text', text: planValue.refused ?? '这个操作超出了助手权限。' }],
      links: [], note: '助手只提供只读查询与待确认的准备任务；删除、覆盖和真实提交必须由你在页面手动完成。', source,
    },
  }
}

export function executeAgentPlan(
  planValue: AgentPlan, state: AppState, now: number, storageMode: 'demo' | 'personal',
): AgentToolResult[] {
  return planValue.steps.map(s => runAgentTool(s, { state, now, storageMode }))
}
