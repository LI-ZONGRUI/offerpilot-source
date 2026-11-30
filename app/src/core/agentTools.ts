// 阶段06：全局 Agent 工具注册表。全部为只读查询或“进入业务流程”的准备工作，
// 不提供任何删除、覆盖、投递或直接写库的工具；执行前由程序校验工具名、参数与关联 ID。
import type { AppState, Application, Job, RecruitmentEvent, ResumeVersion } from './types'
import { EVENT_TYPE_LABEL, FACT_TYPE_LABEL, STAGE_LABEL, SUBMISSION_LABEL } from './types'
import { fmtLocal, fmtUtc } from './notice'
import { analyzeJobMatch } from './jobMatch'
import { auditLevelLabel, auditResume } from './resumeAudit'
import { validatePracticeContext, practiceModeLabel, summarizePracticeProviders } from './practice'
import { buildWeakTopicDigest } from './assessment'
import { loadPracticeSessions } from './practiceStore'
import { exerciseStats, recommendExercises } from './exercise'
import { attemptsForSpace, loadExerciseAttempts } from './exerciseStore'
import type { ExerciseTrack } from './exerciseBank'
import { JOBHUNTER_SOURCES, isHttpUrl } from './jobSource'
import type { AgentPendingAction, AgentToolContext, AgentToolName, AgentToolResult, AgentToolSpec, AgentPlanStep } from './agentTypes'
import { isActiveFact } from './dedup'

// 推荐必须以目标岗位方向为依据；无法确定唯一方向时不跨轨猜题。
function inferExerciseTrack(text: string): ExerciseTrack | null {
  const t = text.toLowerCase()
  const agentHits = ['agent', '智能体', 'llm', '大模型', 'rag', '检索增强', 'prompt', '提示词', 'langchain', 'langgraph', 'function calling', 'ai 应用', 'ai应用', 'aigc', '多模态'].filter(k => t.includes(k)).length
  const baHits = ['数据分析', '商业分析', 'business analyst', 'sql', 'tableau', 'power bi', '指标', '报表', '统计', '数据产品', '电商', '运营分析', '漏斗'].filter(k => t.includes(k)).length
  if (!agentHits && !baHits) return null
  return agentHits >= baHits ? 'agent' : 'ba'
}

function targetExerciseTrack(state: AppState, appId: string): ExerciseTrack | null {
  if (appId) {
    const app = state.applications.find(a => a.id === appId)
    const job = app ? state.jobs.find(j => j.id === app.jobId) : undefined
    return job ? inferExerciseTrack(`${job.title} ${job.jdOriginal}`) : null
  }
  const tracks = new Set(
    state.jobs.map(j => inferExerciseTrack(`${j.title} ${j.jdOriginal}`)).filter((t): t is ExerciseTrack => !!t),
  )
  return tracks.size === 1 ? [...tracks][0] : null
}

export const AGENT_TOOLS: AgentToolSpec[] = [
  {
    name: 'get_profile_summary', label: '资料概况', permission: 'READ',
    description: '读取已确认/待确认资料数量、缺失字段与联系方式导出授权状态；不返回联系方式内容。',
    params: [],
  },
  {
    name: 'list_resume_versions', label: '简历版本', permission: 'READ',
    description: '查询已冻结的简历版本，可按岗位筛选；返回版本 id、名称、关联岗位、冻结时间。',
    params: [{ name: 'jobQuery', type: 'string', description: '岗位公司或名称关键词（可选）' }],
  },
  {
    name: 'get_job_details', label: '岗位详情', permission: 'READ',
    description: '读取目标岗位的公司、职位、地区、JD 原文与来源方核验声明。',
    params: [
      { name: 'jobId', type: 'string', description: '岗位 id（与 query 二选一）' },
      { name: 'query', type: 'string', description: '公司或职位关键词（与 jobId 二选一）' },
    ],
  },
  {
    name: 'list_applications', label: '申请进度', permission: 'READ',
    description: '查询申请、阶段、提交状态、绑定的冻结简历版本及关联事件，可按公司/岗位筛选。',
    params: [{ name: 'query', type: 'string', description: '公司、岗位或版本关键词（可选）' }],
  },
  {
    name: 'list_upcoming_events', label: '近期日程', permission: 'READ',
    description: '查询未来一段时间内的面试、笔试、测评、截止等已确认事件。',
    params: [
      { name: 'days', type: 'number', description: '未来天数，1–90，默认 7' },
      { name: 'types', type: 'string[]', description: '事件类型过滤，如 ["INTERVIEW","ASSESSMENT"]' },
    ],
  },
  {
    name: 'analyze_job_match', label: '岗位匹配分析', permission: 'READ',
    description: '按指定岗位与冻结简历版本，用本地规则分析已支持、部分支持与缺失要求；证据返回 factId@revision。',
    params: [
      { name: 'jobId', type: 'string', required: true, description: '岗位 id' },
      { name: 'resumeVersionId', type: 'string', required: true, description: '冻结简历版本 id' },
    ],
  },
  {
    name: 'audit_resume', label: '简历诊断', permission: 'READ',
    description: '只读诊断指定冻结简历版本，返回维度分、逐条证据和 STAR/FAB 追问；不修改任何资料。',
    params: [{ name: 'resumeVersionId', type: 'string', required: true, description: '冻结简历版本 id' }],
  },
  {
    name: 'start_mock_interview', label: '准备模拟面试', permission: 'PREPARE',
    description: '校验申请绑定岗位与简历版本后，准备进入模拟面试页；不自动答题、不写练习记录、不调用模型。',
    params: [{ name: 'applicationId', type: 'string', required: true, description: '申请 id；程序解析其绑定的 jobId 与 resumeVersionId' }],
  },
  {
    name: 'get_practice_review', label: '练习复盘', permission: 'READ',
    description: '读取当前空间独立存储中的模拟面试记录、逐题得分、知识薄弱点与复习清单；可按申请或场次筛选。不读取另一空间，不调用模型。',
    params: [
      { name: 'applicationId', type: 'string', description: '申请 id（可选）' },
      { name: 'sessionId', type: 'string', description: '练习场次 id（可选）' },
    ],
  },
  {
    name: 'get_weak_topics', label: '薄弱知识点', permission: 'READ',
    description: '汇总当前空间模拟面试复盘中的薄弱知识点、原创练习结果与错题标签，可按申请筛选；不调用模型、不写练习记录。',
    params: [{ name: 'applicationId', type: 'string', description: '申请 id（可选）' }],
  },
  {
    name: 'search_jobs', label: '准备岗位搜索', permission: 'PREPARE',
    description: '准备进入岗位搜索页并带入关键词/地区/来源；只读已收录岗位库，Agent 不抓取网页、不写入岗位库。',
    params: [
      { name: 'keyword', type: 'string', description: '搜索关键词（可选）' },
      { name: 'location', type: 'string', description: '地区（可选）' },
      { name: 'source', type: 'string', description: '来源：ncss / shixiseng / websites / api（可选）' },
    ],
  },
  {
    name: 'prepare_application', label: '准备投递材料', permission: 'PREPARE',
    description: '校验岗位与同岗位冻结版本，准备投递材料单和 L2 人工填写入口；不提交申请、不登录账号、不修改资料。',
    params: [
      { name: 'jobId', type: 'string', description: '岗位 id（可选，与 query 二选一）' },
      { name: 'query', type: 'string', description: '公司或职位关键词（可选，与 jobId 二选一）' },
      { name: 'resumeVersionId', type: 'string', description: '该岗位的冻结版本 id（可选，缺省取该岗位最近冻结版本）' },
    ],
  },
  {
    name: 'prepare_resume_tailoring', label: '准备简历定制', permission: 'PREPARE',
    description: '为指定岗位或最近的测评岗位生成“待确认定制任务”，只进入定制简历页，不自动改写或冻结版本。',
    params: [
      { name: 'jobId', type: 'string', description: '岗位 id（可选）' },
      { name: 'query', type: 'string', description: '公司或职位关键词（可选）' },
    ],
  },
  {
    name: 'prepare_notice_extraction', label: '准备通知解析', permission: 'PREPARE',
    description: '生成“待确认通知解析任务”，进入通知解析页；可携带用户已粘贴的原文。不直接写日程。',
    params: [{ name: 'rawText', type: 'string', description: '用户提供的通知原文（可选，≤6000 字符）' }],
  },
  {
    name: 'navigate_to_module', label: '打开模块', permission: 'NAVIGATE',
    description: '跳转到本应用内的指定页面（白名单路由），不打开任意外部地址。',
    params: [
      { name: 'module', type: 'string', required: true, description: '模块：resume / schedule / match / search / apply / assessment / interview' },
      { name: 'sub', type: 'string', description: '子页面：master / tailored / audit / fields / dashboard / kanban / calendar / notices' },
    ],
  },
]

export const TOOL_MAP = new Map(AGENT_TOOLS.map(t => [t.name, t]))

const ALLOWED_ROUTES: Record<string, string> = {
  'resume/master': '#/resume/master',
  'resume/tailored': '#/resume/tailored',
  'resume/audit': '#/resume/audit',
  'resume/fields': '#/resume/fields',
  'schedule/dashboard': '#/schedule/dashboard',
  'schedule/kanban': '#/schedule/kanban',
  'schedule/calendar': '#/schedule/calendar',
  'schedule/notices': '#/schedule/notices',
  'match/': '#/match',
  'search/': '#/search',
  'apply/': '#/apply',
  'assessment/': '#/assessment',
  'interview/': '#/interview',
}

export function routeForModule(module: string, sub = ''): string | null {
  return ALLOWED_ROUTES[`${module}/${sub}`] ?? null
}

function norm(s: string): string { return s.trim().toLowerCase() }

export function jobLabel(j: Job): string { return `${j.company} · ${j.title}` }

export function matchJobs(state: AppState, query: string): Job[] {
  const q = norm(query)
  if (!q) return []
  return state.jobs.filter(j => norm(`${j.company} ${j.title}`).includes(q) || q.includes(norm(j.title)) || q.includes(norm(j.company)))
}

function matchApplications(state: AppState, query: string): Application[] {
  const q = norm(query)
  if (!q) return []
  return state.applications.filter(a => {
    const j = state.jobs.find(x => x.id === a.jobId)
    const v = state.versions.find(x => x.id === a.resumeVersionId)
    return norm(`${a.id} ${j ? `${j.company} ${j.title}` : ''} ${v?.name ?? ''}`).includes(q)
      || (j ? q.includes(norm(j.title)) || q.includes(norm(j.company)) : false)
  })
}

function jobOf(state: AppState, app: Application): Job | undefined {
  return state.jobs.find(j => j.id === app.jobId)
}

function versionOf(state: AppState, app: Application): ResumeVersion | undefined {
  return state.versions.find(v => v.id === app.resumeVersionId)
}

function eventLabel(e: RecruitmentEvent, state: AppState): string {
  const app = e.applicationId ? state.applications.find(a => a.id === e.applicationId) : undefined
  const job = app ? jobOf(state, app) : undefined
  const version = app ? versionOf(state, app) : undefined
  const relation = app
    ? `（申请 ${app.id} · 简历 ${version ? `${version.name}（${version.id}）` : app.resumeVersionId ? `${app.resumeVersionId}（记录缺失）` : '未绑定'}）`
    : '（未关联申请）'
  return `${EVENT_TYPE_LABEL[e.type]} · ${fmtLocal(e.startUtc, e.timezone)} · ${e.title}${job ? `（${job.company}）` : ''}${relation}`
}

function resolveJob(state: AppState, args: Record<string, unknown>): { job?: Job; error?: string } {
  if (typeof args.jobId === 'string' && args.jobId) {
    const job = state.jobs.find(j => j.id === args.jobId)
    return job ? { job } : { error: `未找到岗位 ${args.jobId}` }
  }
  if (typeof args.query === 'string' && args.query.trim()) {
    const hits = matchJobs(state, args.query)
    if (hits.length === 1) return { job: hits[0] }
    if (!hits.length) return { error: `未找到与「${args.query}」匹配的岗位，请提供更准确的公司或职位名称。` }
    return { error: `「${args.query}」匹配到多个岗位：${hits.map(jobLabel).join('；')}。请指定具体岗位。` }
  }
  return {}
}

function latestAssessmentTarget(state: AppState, now: number): { job?: Job; event?: RecruitmentEvent; error?: string } {
  const assessments = state.events
    .filter(e => e.status === 'CONFIRMED' && e.type === 'ASSESSMENT' && new Date(e.startUtc).getTime() >= now)
    .sort((a, b) => a.startUtc.localeCompare(b.startUtc))
  for (const e of assessments) {
    if (e.applicationId) {
      const app = state.applications.find(a => a.id === e.applicationId)
      const job = app ? jobOf(state, app) : undefined
      if (job) return { job, event: e }
    }
    const byTitle = matchJobs(state, e.title)
    if (byTitle.length === 1) return { job: byTitle[0], event: e }
  }
  const stageApp = state.applications.find(a => a.progressStage === 'ASSESSMENT')
  const stageJob = stageApp ? jobOf(state, stageApp) : undefined
  if (stageJob) return { job: stageJob }
  return { error: '没有找到进行中的测评岗位。请指定岗位名称，或先在「招聘通知解析」中确认测评通知。' }
}

export function validateToolCall(tool: unknown, args: unknown, state: AppState): string | null {
  if (typeof tool !== 'string' || !TOOL_MAP.has(tool as AgentToolName)) return `未注册的工具：${String(tool)}`
  const spec = TOOL_MAP.get(tool as AgentToolName)!
  if (args === null || typeof args !== 'object' || Array.isArray(args)) return `工具 ${spec.name} 的参数必须是对象`
  const obj = args as Record<string, unknown>
  const allowed = new Set(spec.params.map(p => p.name))
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) return `工具 ${spec.name} 不接受参数 ${key}`
  }
  for (const p of spec.params) {
    const v = obj[p.name]
    if (v === undefined) {
      if (p.required) return `工具 ${spec.name} 缺少参数 ${p.name}`
      continue
    }
    if (p.type === 'string' && (typeof v !== 'string' || v.length > 6000)) return `参数 ${p.name} 类型或长度非法`
    if (p.type === 'number' && (typeof v !== 'number' || !Number.isFinite(v))) return `参数 ${p.name} 必须是数字`
    if (p.type === 'string[]' && (!Array.isArray(v) || v.some(x => typeof x !== 'string' || x.length > 40) || v.length > 8)) return `参数 ${p.name} 必须是字符串数组`
  }
  if (spec.name === 'list_upcoming_events' && obj.days !== undefined) {
    const d = obj.days as number
    if (d < 1 || d > 90) return 'days 超出范围（1–90）'
  }
  if (spec.name === 'list_upcoming_events' && obj.types !== undefined) {
    const valid = ['INTERVIEW', 'WRITTEN_TEST', 'ASSESSMENT', 'MATERIAL', 'DEADLINE', 'OTHER']
    if ((obj.types as string[]).some(t => !valid.includes(t))) return 'types 含未知事件类型'
  }
  if (spec.name === 'navigate_to_module') {
    const module = String(obj.module ?? '')
    const sub = typeof obj.sub === 'string' ? obj.sub : ''
    if (!routeForModule(module, sub)) return `不允许跳转到 ${module}${sub ? `/${sub}` : ''}`
  }
  if (spec.name === 'get_job_details' && typeof obj.jobId === 'string' && obj.jobId) {
    if (!state.jobs.some(j => j.id === obj.jobId)) return `未找到岗位 ${obj.jobId}`
  }
  if (spec.name === 'prepare_resume_tailoring' && typeof obj.jobId === 'string' && obj.jobId) {
    if (!state.jobs.some(j => j.id === obj.jobId)) return `未找到岗位 ${obj.jobId}`
  }
  if (spec.name === 'analyze_job_match') {
    const jobId = String(obj.jobId ?? '')
    const versionId = String(obj.resumeVersionId ?? '')
    if (!jobId) return 'analyze_job_match 缺少参数 jobId'
    if (!versionId) return 'analyze_job_match 缺少参数 resumeVersionId'
    const job = state.jobs.find(j => j.id === jobId)
    if (!job) return `未找到岗位 ${jobId}`
    const version = state.versions.find(v => v.id === versionId)
    if (!version) return `未找到简历版本 ${versionId}`
    if (version.jobId !== null && version.jobId !== job.id) {
      return `跨岗位版本：版本 ${version.id} 绑定 ${version.jobId}，不能用于岗位 ${job.id} 的匹配分析`
    }
  }
  if (spec.name === 'audit_resume') {
    const versionId = String(obj.resumeVersionId ?? '')
    if (!versionId) return 'audit_resume 缺少参数 resumeVersionId'
    if (!state.versions.some(v => v.id === versionId)) return `未找到简历版本 ${versionId}`
  }
  if (spec.name === 'start_mock_interview') {
    const appId = String(obj.applicationId ?? '')
    if (!appId) return 'start_mock_interview 缺少参数 applicationId'
    const check = validatePracticeContext(state, { applicationId: appId })
    if (!check.ok) return check.error
  }
  if (spec.name === 'get_practice_review') {
    if (typeof obj.applicationId === 'string' && obj.applicationId
      && !state.applications.some(a => a.id === obj.applicationId)) {
      return `未找到申请 ${obj.applicationId}`
    }
    if (typeof obj.sessionId === 'string' && obj.sessionId.length > 80) return '参数 sessionId 长度非法'
  }
  if (spec.name === 'get_weak_topics') {
    if (typeof obj.applicationId === 'string' && obj.applicationId
      && !state.applications.some(a => a.id === obj.applicationId)) {
      return `未找到申请 ${obj.applicationId}`
    }
  }
  if (spec.name === 'search_jobs') {
    if (typeof obj.source === 'string' && obj.source
      && !JOBHUNTER_SOURCES.includes(obj.source as typeof JOBHUNTER_SOURCES[number])) {
      return `不支持的岗位来源：${obj.source}`
    }
    if (typeof obj.keyword === 'string' && obj.keyword.length > 80) return '参数 keyword 长度非法'
    if (typeof obj.location === 'string' && obj.location.length > 80) return '参数 location 长度非法'
  }
  if (spec.name === 'prepare_application') {
    if (typeof obj.jobId === 'string' && obj.jobId && !state.jobs.some(j => j.id === obj.jobId)) {
      return `未找到岗位 ${obj.jobId}`
    }
    if (typeof obj.resumeVersionId === 'string' && obj.resumeVersionId) {
      const version = state.versions.find(v => v.id === obj.resumeVersionId)
      if (!version) return `未找到简历版本 ${obj.resumeVersionId}`
      if (version.jobId === null) return '母版简历不能作为投递附件，请使用该岗位的冻结定制版本'
      if (typeof obj.jobId === 'string' && obj.jobId && version.jobId !== obj.jobId) {
        return `版本 ${version.id} 绑定岗位 ${version.jobId}，不能用于岗位 ${obj.jobId}`
      }
    }
  }
  return null
}

function profileSummary(state: AppState): AgentToolResult {
  const confirmed = state.facts.filter(f => isActiveFact(f) && f.confirmationStatus === 'CONFIRMED')
  const pending = state.facts.filter(f => isActiveFact(f) && f.confirmationStatus === 'PENDING')
  const rejected = state.facts.filter(f => isActiveFact(f) && f.confirmationStatus === 'REJECTED')
  const missing = confirmed.filter(f => !f.dateRange || !f.org)
  const none = state.noneDeclarations ?? []
  const bullets = [
    `已确认资料 ${confirmed.length} 条；待确认 ${pending.length} 条${pending.length ? `（${pending.slice(0, 5).map(f => f.title).join('、')}${pending.length > 5 ? '…' : ''}）` : ''}；已拒绝 ${rejected.length} 条。`,
    missing.length ? `信息不完整：${missing.slice(0, 5).map(f => `「${f.title}」${!f.dateRange ? '缺时间' : '缺机构'}`).join('；')}。` : '已确认资料的时间与机构字段完整。',
    `明确声明“无某类经历”：${none.length ? none.map(t => FACT_TYPE_LABEL[t]).join('、') : '无'}。`,
    `联系方式导出授权：${state.exportContactAuthorized ? '已授权（仅在用户确认的网申导出中包含）' : '未授权（默认不导出）'}。`,
    '以上只读取资料状态，不输出联系方式内容，也不会修改资料。',
  ]
  return {
    tool: 'get_profile_summary', ok: true,
    summary: `资料概况：已确认 ${confirmed.length} 条 / 待确认 ${pending.length} 条。`,
    bullets,
    view: {
      kind: 'PROFILE',
      confirmed: confirmed.length,
      pending: pending.length,
      rejected: rejected.length,
      pendingTitles: pending.slice(0, 5).map(f => f.title),
      missing: missing.slice(0, 6).map(f => ({ title: f.title, missing: !f.dateRange ? '时间' : '机构' })),
      noneLabels: none.map(t => FACT_TYPE_LABEL[t]),
      contactAuthorized: !!state.exportContactAuthorized,
    },
    links: [{ label: '去主简历逐条确认', href: '#/resume/master' }, { label: '网申字段', href: '#/resume/fields' }],
  }
}

export function runAgentTool(step: AgentPlanStep, ctx: AgentToolContext): AgentToolResult {
  const { state, now } = ctx
  const invalid = validateToolCall(step.tool, step.args ?? {}, state)
  if (invalid) return { tool: step.tool, ok: false, summary: invalid, error: invalid }
  const args = (step.args ?? {}) as Record<string, unknown>

  try {
    switch (step.tool) {
      case 'get_profile_summary':
        return profileSummary(state)

      case 'list_resume_versions': {
        const jobQuery = typeof args.jobQuery === 'string' ? args.jobQuery : ''
        let jobs: Job[] = state.jobs
        if (jobQuery) {
          jobs = matchJobs(state, jobQuery)
          if (!jobs.length) return { tool: step.tool, ok: false, summary: `未找到与「${jobQuery}」匹配的岗位。`, error: `未找到与「${jobQuery}」匹配的岗位。` }
          if (jobs.length > 1) return { tool: step.tool, ok: false, summary: `匹配到多个岗位：${jobs.map(jobLabel).join('；')}，请指定。`, error: '岗位不唯一' }
        }
        const ids = new Set(jobs.map(j => j.id))
        const versions = state.versions.filter(v => v.jobId === null ? !jobQuery : ids.has(v.jobId))
        if (!versions.length) return { tool: step.tool, ok: true, summary: '暂无匹配的简历版本。', bullets: ['可在「定制简历」中审核并冻结新版本。'] }
        return {
          tool: step.tool, ok: true,
          summary: `共 ${versions.length} 个简历版本${jobQuery ? `（岗位：${jobs[0].company} · ${jobs[0].title}）` : ''}。`,
          bullets: versions.map(v => {
            const j = v.jobId ? state.jobs.find(x => x.id === v.jobId) : undefined
            return `${v.name}（${v.id}）· ${j ? jobLabel(j) : '通用/母版'} · 冻结于 ${v.confirmedAt.slice(0, 10)}${v.reviewedContent?.length ? ` · ${v.reviewedContent.length} 条审核表达` : ''}`
          }),
          view: {
            kind: 'VERSIONS',
            items: versions.map(v => {
              const j = v.jobId ? state.jobs.find(x => x.id === v.jobId) : undefined
              return {
                id: v.id,
                name: v.name,
                jobLabel: j ? jobLabel(j) : '通用 / 母版',
                frozenAt: v.confirmedAt.slice(0, 10),
                reviewedCount: v.reviewedContent?.length ?? 0,
                href: `#/resume/audit/${v.id}`,
              }
            }),
          },
          links: [{ label: '定制简历', href: '#/resume/tailored' }],
        }
      }

      case 'get_job_details': {
        const { job, error } = resolveJob(state, args)
        if (!job) return { tool: step.tool, ok: false, summary: error ?? '未找到岗位。', error }
        const jd = job.jdOriginal.length > 400 ? `${job.jdOriginal.slice(0, 400)}…` : job.jdOriginal
        return {
          tool: step.tool, ok: true,
          summary: `${jobLabel(job)}（${job.id}）· ${job.region || '地区未填'}。`,
          bullets: [
            `JD：${jd}`,
            `来源方声明：${job.verified ? '已核验（本应用未独立复核官方职位）' : '未声明核验'}${job.sourceUrl ? `；来源：${job.sourceUrl}` : '；未提供来源链接'}`,
          ],
          view: {
            kind: 'JOB',
            jobId: job.id,
            company: job.company,
            title: job.title,
            region: job.region,
            jd,
            jdTruncated: job.jdOriginal.length > 400,
            sourceUrl: job.sourceUrl,
            verified: job.verified,
          },
          links: [{ label: '按此岗位定制简历', href: `#/resume/tailored/${job.id}` }],
        }
      }

      case 'list_applications': {
        const query = typeof args.query === 'string' ? args.query : ''
        const apps = query ? matchApplications(state, query) : state.applications
        if (!apps.length) return { tool: step.tool, ok: false, summary: `未找到与「${query}」匹配的申请。`, error: `未找到与「${query}」匹配的申请。` }
        const bullets = apps.map(a => {
          const j = jobOf(state, a)
          const v = versionOf(state, a)
          const evs = state.events.filter(e => e.applicationId === a.id)
          const versionText = v ? `${v.name}（${v.id}）` : a.resumeVersionId ? `${a.resumeVersionId}（记录缺失）` : '未绑定简历版本'
          const evText = evs.length ? `；事项：${evs.map(e => `${EVENT_TYPE_LABEL[e.type]} ${fmtLocal(e.startUtc, e.timezone)}`).join('、')}` : ''
          return `${a.id} · ${j ? jobLabel(j) : a.jobId} · 阶段 ${STAGE_LABEL[a.progressStage]}（${SUBMISSION_LABEL[a.submissionState]}）· 简历 ${versionText}${evText}`
        })
        return {
          tool: step.tool, ok: true,
          summary: `找到 ${apps.length} 个申请${query ? `（匹配：${query}）` : ''}。`,
          bullets,
          view: {
            kind: 'APPLICATIONS',
            items: apps.map(a => {
              const j = jobOf(state, a)
              const v = versionOf(state, a)
              return {
                id: a.id,
                company: j?.company ?? '岗位记录缺失',
                title: j?.title ?? a.jobId,
                stageLabel: STAGE_LABEL[a.progressStage],
                submissionLabel: SUBMISSION_LABEL[a.submissionState],
                versionName: v?.name ?? null,
                eventCount: state.events.filter(e => e.applicationId === a.id).length,
                href: `#/schedule/kanban/${a.id}`,
              }
            }),
          },
          links: apps.length === 1 ? [{ label: '申请详情', href: `#/schedule/kanban/${apps[0].id}` }] : [{ label: '投递进度看板', href: '#/schedule/kanban' }],
        }
      }

      case 'list_upcoming_events': {
        const days = typeof args.days === 'number' ? args.days : 7
        const types = Array.isArray(args.types) ? args.types as string[] : []
        const end = now + days * 86400e3
        const events = state.events
          .filter(e => e.status === 'CONFIRMED')
          .filter(e => !types.length || types.includes(e.type))
          .filter(e => {
            const t = new Date(e.startUtc).getTime()
            const d = e.deadlineUtc ? new Date(e.deadlineUtc).getTime() : NaN
            return (t >= now && t <= end) || (!Number.isNaN(d) && d >= now && d <= end)
          })
          .sort((a, b) => a.startUtc.localeCompare(b.startUtc))
          .slice(0, 10)
        if (!events.length) return {
          tool: step.tool, ok: true,
          summary: `未来 ${days} 天内没有符合条件的已确认事件。`,
          bullets: ['可粘贴招聘通知，确认后事件会出现在日历。'],
          links: [
            { label: '打开日历', href: '#/schedule/calendar' },
            { label: '粘贴招聘通知', href: '#/schedule/notices' },
          ],
        }
        return {
          tool: step.tool, ok: true,
          summary: `未来 ${days} 天内共 ${events.length} 项${types.length ? `（${types.map(t => EVENT_TYPE_LABEL[t as keyof typeof EVENT_TYPE_LABEL] ?? t).join('/')}）` : ''}。`,
          bullets: events.map(e => eventLabel(e, state)),
          view: {
            kind: 'EVENTS',
            days,
            items: events.map(e => {
              const app = e.applicationId ? state.applications.find(a => a.id === e.applicationId) : undefined
              const job = app ? jobOf(state, app) : undefined
              const version = app ? versionOf(state, app) : undefined
              return {
                id: e.id,
                typeLabel: EVENT_TYPE_LABEL[e.type],
                title: e.title,
                startText: fmtLocal(e.startUtc, e.timezone),
                deadlineText: e.deadlineUtc ? fmtLocal(e.deadlineUtc, e.timezone) : undefined,
                company: job?.company,
                resumeName: version?.name,
                href: `#/schedule/calendar/${e.id}`,
              }
            }),
          },
          links: [{ label: '查看日历', href: '#/schedule/calendar' }],
        }
      }

      case 'analyze_job_match': {
        const jobId = String(args.jobId)
        const versionId = String(args.resumeVersionId)
        const job = state.jobs.find(j => j.id === jobId)!
        const version = state.versions.find(v => v.id === versionId)!
        const match = analyzeJobMatch(job, version)
        const line = (prefix: string, r: (typeof match.requirements)[number]) => {
          const e = r.evidence[0]
          return `${prefix}：${r.text}${e ? `（证据 ${e.factId}@${e.revision}）` : '（无版本证据）'}`
        }
        const bullets = [
          `规则：${match.ruleLabel}；${match.supported.length} 已支持 / ${match.partial.length} 部分支持 / ${match.missing.length} 缺失。`,
          ...match.supported.slice(0, 3).map(r => line('已支持', r)),
          ...match.partial.slice(0, 3).map(r => line('部分支持', r)),
          ...match.missing.slice(0, 3).map(r => line('缺失', r)),
        ]
        if (!match.requirements.length) bullets.push('JD 没有解析出可核对要求；请打开匹配页人工判断。')
        return {
          tool: step.tool, ok: true,
          summary: `岗位匹配：${jobLabel(job)} × ${version.name}（${version.id}）· 已支持 ${match.supported.length} / 部分 ${match.partial.length} / 缺失 ${match.missing.length}。`,
          bullets,
          view: {
            kind: 'MATCH',
            jobLabel: jobLabel(job),
            versionName: version.name,
            ruleLabel: match.ruleLabel,
            supported: match.supported.map(r => ({
              text: r.text,
              evidence: r.evidence.slice(0, 2).map(e => `《${e.title}》· 修订 ${e.revision}`).join('；'),
            })),
            partial: match.partial.map(r => ({
              text: r.text,
              reason: r.reason,
              evidence: r.evidence.slice(0, 2).map(e => `《${e.title}》· 修订 ${e.revision}`).join('；'),
            })),
            missing: match.missing.map(r => ({ text: r.text, reason: r.reason })),
          },
          links: [
            { label: '打开匹配结果', href: `#/match/${job.id}/${version.id}` },
            { label: '去定制简历', href: `#/resume/tailored/${job.id}` },
          ],
        }
      }

      case 'audit_resume': {
        const version = state.versions.find(v => v.id === String(args.resumeVersionId))!
        const job = version.jobId ? state.jobs.find(j => j.id === version.jobId) ?? null : null
        const audit = auditResume(version, job)
        const bullets = [
          `综合 ${audit.overall} 分（${audit.ruleLabel}）。${audit.verdict}`,
          `维度：${audit.dimensions.map(d => `${d.label} ${d.score}`).join('；')}。`,
          ...audit.evidence.slice(0, 3).map(e => `${auditLevelLabel(e.level)} · ${e.title}（证据 ${e.factId}@${e.revision}）`),
          '诊断只读，不会修改 ProfileFact / ResumeVersion / Application。',
        ]
        return {
          tool: step.tool, ok: true,
          summary: `简历诊断：${version.name}（${version.id}）${audit.overall} 分${job ? ` · ${jobLabel(job)}` : ' · 母版/未绑定岗位'}。`,
          bullets,
          view: {
            kind: 'AUDIT',
            versionName: version.name,
            jobLabel: job ? jobLabel(job) : null,
            overall: audit.overall,
            ruleLabel: audit.ruleLabel,
            verdict: audit.verdict,
            dimensions: audit.dimensions.map(d => ({ label: d.label, score: d.score, note: d.note })),
            fixes: audit.evidence.slice(0, 3).map(e => ({
              level: auditLevelLabel(e.level),
              title: e.title,
              finding: e.finding,
              advice: e.suggestions[0] ?? '',
            })),
          },
          links: [{ label: '打开诊断报告', href: `#/resume/audit/${version.id}` }],
        }
      }

      case 'get_practice_review': {
        const storageMode = ctx.storageMode ?? 'demo'
        const loaded = loadPracticeSessions()
        if (!loaded.ok) return { tool: step.tool, ok: false, summary: loaded.error ?? '读取练习记录失败。', error: loaded.error }
        let sessions = loaded.sessions.filter(x => x.isDemo === (storageMode === 'demo'))
        const appId = typeof args.applicationId === 'string' ? args.applicationId : ''
        const sessionId = typeof args.sessionId === 'string' ? args.sessionId : ''
        if (appId) sessions = sessions.filter(x => x.applicationId === appId)
        if (sessionId) sessions = sessions.filter(x => x.sessionId === sessionId)
        if (!sessions.length) {
          return {
            tool: step.tool, ok: true,
            summary: `当前${storageMode === 'demo' ? '演示' : '个人'}空间没有符合条件的练习记录。`,
            bullets: ['练习记录独立存储；可先在模拟面试页完成一场再复盘。'],
            links: [{ label: '打开模拟面试', href: '#/interview' }],
          }
        }
        const bullets = sessions.slice(0, 5).map(h => {
          const job = state.jobs.find(j => j.id === h.jobId)
          const gaps = h.review?.knowledgeGaps.length ? h.review.knowledgeGaps : h.knowledgeGaps
          return `${job ? jobLabel(job) : h.jobId}（${h.applicationId}）· ${practiceModeLabel(h.mode)} · ${summarizePracticeProviders(h).label} · ${h.feedback.overall} 分 · ${h.answers.length}/${h.maxTurns} 题；`
            + `${h.review ? '复盘已生成' : '复盘未生成'}；薄弱点：${gaps.length ? gaps.join('、') : '无'}`
        })
        const first = sessions[0]
        const drills = first.review?.drills.slice(0, 3) ?? []
        if (drills.length) bullets.push(...drills.map(d => `复习建议 · ${d.gap}：${d.question}`))
        bullets.push('以上只读当前空间的练习记录，不读取另一空间，也不调用模型。')
        return {
          tool: step.tool, ok: true,
          summary: `找到 ${sessions.length} 场练习记录${appId ? `（申请 ${appId}）` : ''}；最近一场 ${first.feedback.overall} 分。`,
          bullets,
          view: {
            kind: 'PRACTICE',
            items: sessions.slice(0, 5).map(h => {
              const job = state.jobs.find(j => j.id === h.jobId)
              const gaps = h.review?.knowledgeGaps.length ? h.review.knowledgeGaps : h.knowledgeGaps
              return {
                jobLabel: job ? jobLabel(job) : '岗位记录缺失',
                modeLabel: practiceModeLabel(h.mode),
                providerLabel: summarizePracticeProviders(h).label,
                score: h.feedback.overall,
                answered: h.answers.length,
                maxTurns: h.maxTurns,
                gaps,
                reviewReady: !!h.review,
                drills: h.review?.drills.slice(0, 3).map(d => `${d.gap}：${d.question}`) ?? [],
              }
            }),
          },
          links: [{ label: '打开模拟面试与记录', href: '#/interview' }],
        }
      }

      case 'get_weak_topics': {
        const storageMode = ctx.storageMode ?? 'demo'
        const loaded = loadPracticeSessions()
        if (!loaded.ok) return { tool: step.tool, ok: false, summary: loaded.error ?? '读取练习记录失败。', error: loaded.error }
        const appId = typeof args.applicationId === 'string' ? args.applicationId : ''
        const digest = buildWeakTopicDigest(loaded.sessions, {
          jobs: state.jobs, applicationId: appId || undefined, isDemo: storageMode === 'demo',
        })
        const exerciseLoaded = loadExerciseAttempts()
        const exerciseAttempts = exerciseLoaded.ok
          ? attemptsForSpace(exerciseLoaded.attempts, storageMode === 'demo')
          : []
        const exercise = exerciseStats(exerciseAttempts)
        if (!digest.sessionCount && !exercise.attemptCount) {
          return {
            tool: step.tool, ok: true,
            summary: `当前${storageMode === 'demo' ? '演示' : '个人'}空间没有可汇总的模拟面试复盘或原创练习记录。`,
            bullets: [
              '薄弱点来自模拟面试的逐题反馈；原创练习结果来自本机确定性评分。',
              ...(exerciseLoaded.ok ? [] : [`原创练习记录读取失败：${exerciseLoaded.error}`]),
            ],
            view: { kind: 'WEAK', topics: [], exercise: { count: 0, average: 0, wrongTags: [] }, recommendations: [] },
            links: [
              { label: '打开模拟面试', href: '#/interview' },
              { label: '打开原创练习', href: '#/assessment' },
            ],
          }
        }
        const weakTopics = digest.topics.map(t => t.gap)
        const track = targetExerciseTrack(state, appId)
        const recommendations = track
          ? recommendExercises({
            weakTopics,
            attempts: exerciseAttempts.filter(a => a.track === track),
            track,
            limit: 4,
          })
          : []
        const exerciseBullets: string[] = []
        if (exercise.attemptCount) {
          exerciseBullets.push(
            `原创练习 ${exercise.attemptCount} 组，平均正确率 ${exercise.averageScore}%${exercise.wrongTags.length ? `；错题标签：${exercise.wrongTags.map(t => `${t.tag}(${t.count})`).join('、')}` : '；暂无错题标签'}。`,
          )
        }
        if (recommendations.length) {
          exerciseBullets.push(`推荐练习：${recommendations.map(r => `${r.question.tag}「${r.question.prompt.slice(0, 36)}${r.question.prompt.length > 36 ? '…' : ''}」`).join('；')}`)
        } else if (!track) {
          exerciseBullets.push('未识别到唯一目标岗位方向，暂不推荐练习题；请绑定申请或明确具体岗位后再试。')
        }
        const topicBullets = digest.topics.slice(0, 6).map(t => `${t.gap}（${t.count} 次${t.jobLabels.length ? ` · ${t.jobLabels.join('、')}` : ''}）${t.drills[0] ? `；复习：${t.drills[0]}` : ''}`)
        const parts: string[] = []
        if (digest.sessionCount) parts.push(`${digest.sessionCount} 场模拟面试`)
        if (exercise.attemptCount) parts.push(`${exercise.attemptCount} 组原创练习`)
        const topicCount = new Set([...digest.topics.map(t => t.gap), ...exercise.wrongTags.map(t => t.tag)]).size
        const scope = appId ? `（面试复盘按申请 ${appId} 筛选；练习为当前空间）` : ''
        return {
          tool: step.tool, ok: true,
          summary: `${parts.join('、')}，汇总 ${topicCount} 个薄弱知识点${scope}。`,
          bullets: [
            ...topicBullets,
            ...exerciseBullets,
            ...(digest.sessionCount ? [digest.note] : []),
          ],
          view: {
            kind: 'WEAK',
            topics: digest.topics.slice(0, 6).map(t => ({
              gap: t.gap,
              count: t.count,
              jobs: t.jobLabels,
              drill: t.drills[0],
            })),
            exercise: {
              count: exercise.attemptCount,
              average: exercise.averageScore ?? 0,
              wrongTags: exercise.wrongTags,
            },
            recommendations: recommendations.map(r => ({ tag: r.question.tag, prompt: r.question.prompt })),
          },
          links: [{ label: '打开测评与原创练习', href: appId ? `#/assessment/app=${appId}` : '#/assessment' }],
        }
      }

      case 'search_jobs': {
        const keyword = typeof args.keyword === 'string' ? args.keyword.trim() : ''
        const location = typeof args.location === 'string' ? args.location.trim() : ''
        const source = typeof args.source === 'string' ? args.source.trim() : ''
        const params = new URLSearchParams()
        if (keyword) params.set('kw', keyword)
        if (location) params.set('loc', location)
        if (source) params.set('source', source)
        const query = params.toString()
        const pending: AgentPendingAction = {
          kind: 'JOB_SEARCH',
          title: '准备岗位搜索',
          detail: `${keyword || location || source ? `条件：${[keyword && `关键词「${keyword}」`, location && `地区「${location}」`, source && `来源 ${source}`].filter(Boolean).join('、')}。` : '未指定条件。'}确认后进入岗位搜索页，由你手动检索已收录岗位库或手动导入 JD；Agent 不抓取网页、不写入岗位库。`,
          route: `#/search${query ? `/${query}` : ''}`,
          context: { ...(keyword ? { kw: keyword } : {}), ...(location ? { loc: location } : {}), ...(source ? { source } : {}) },
          acceptLabel: '确认并打开岗位搜索',
        }
        return {
          tool: step.tool, ok: true,
          summary: '已准备岗位搜索入口（待确认）。',
          bullets: ['搜索只读已收录岗位；未连接时可手动导入 JD。来源字段不代表官方核验。'],
          pending,
        }
      }

      case 'prepare_application': {
        let job: Job | undefined
        let error: string | undefined
        if (typeof args.jobId === 'string' && args.jobId) {
          ({ job, error } = resolveJob(state, args))
        } else if (typeof args.query === 'string' && args.query.trim()) {
          ({ job, error } = resolveJob(state, args))
        } else {
          const latest = [...state.applications]
            .filter(a => !!a.resumeVersionId)
            .sort((a, b) => (b.submittedAt ?? '').localeCompare(a.submittedAt ?? ''))[0]
          if (latest) {
            job = state.jobs.find(j => j.id === latest.jobId)
            if (!job) error = `最近申请 ${latest.id} 的岗位 ${latest.jobId} 已不存在。`
          } else {
            error = '请指定要准备投递的岗位，或先创建带冻结版本的申请。'
          }
        }
        if (!job) return { tool: step.tool, ok: false, summary: error ?? '未找到目标岗位。', error }
        const requestedVersion = typeof args.resumeVersionId === 'string' && args.resumeVersionId
          ? state.versions.find(v => v.id === args.resumeVersionId)
          : undefined
        if (requestedVersion && requestedVersion.jobId !== job.id) {
          const msg = requestedVersion.jobId === null
            ? '母版简历不能作为投递附件，请使用该岗位的冻结定制版本。'
            : `版本 ${requestedVersion.id} 绑定岗位 ${requestedVersion.jobId}，与 ${job.id} 不一致。`
          return { tool: step.tool, ok: false, summary: msg, error: msg }
        }
        const version = requestedVersion ?? [...state.versions]
          .filter(v => v.jobId === job!.id)
          .sort((a, b) => b.confirmedAt.localeCompare(a.confirmedAt))[0]
        if (!version) {
          const msg = `岗位 ${job.id} 还没有冻结的定制版本；请先在「定制简历」审核并冻结。`
          return { tool: step.tool, ok: false, summary: msg, error: msg, links: [{ label: '去定制简历', href: `#/resume/tailored/${job.id}` }] }
        }
        const contradiction = (job.isDemo === true && version.isDemo === false)
          || (job.isDemo !== true && version.isDemo === true)
        if (contradiction) {
          const msg = '岗位与简历版本的演示身份不一致，已拒绝准备投递。'
          return { tool: step.tool, ok: false, summary: msg, error: msg }
        }
        const existing = state.applications.find(a => a.jobId === job!.id && a.resumeVersionId === version.id)
          ?? state.applications.find(a => a.jobId === job!.id)
        const route = existing && existing.resumeVersionId === version.id
          ? `#/apply/app=${existing.id}`
          : `#/apply/job=${job.id}&resume=${version.id}`
        const pending: AgentPendingAction = {
          kind: 'APPLICATION_PREP',
          title: `为「${jobLabel(job)}」准备投递材料`,
          detail: `岗位 ${job.id} · 冻结版本「${version.name}」（${version.id}）。${existing ? `已有申请 ${existing.id}（${SUBMISSION_LABEL[existing.submissionState]}），${existing.resumeVersionId && existing.resumeVersionId !== version.id ? `当前绑定 ${existing.resumeVersionId}，需先在页面核对换绑；` : ''}` : '确认后可在页面创建待投递申请（NOT_SUBMITTED）；'}本工具不会提交申请、不会登录招聘账号、不会写回执。`,
          route,
          context: { jobId: job.id, resumeVersionId: version.id, ...(existing ? { applicationId: existing.id } : {}) },
          acceptLabel: '确认并打开投递准备',
        }
        return {
          tool: step.tool, ok: true,
          summary: `已准备投递材料入口（待确认）：${jobLabel(job)} · ${version.name}（${version.id}）。`,
          bullets: [
            `L1 官方入口：${isHttpUrl(job.sourceUrl) ? '已提供来源链接，需本人登录核对' : '来源未提供链接，禁止凭样例链接投递'}。`,
            'L2 只生成材料准备单与字段清单；预填不等于提交。L3 自动提交本轮未实现。',
            '项目经历不得填成实习；未知个人信息必须留空询问本人。',
          ],
          pending,
          links: [{ label: '网申填写字段', href: '#/resume/fields' }],
        }
      }

      case 'start_mock_interview': {
        const check = validatePracticeContext(state, { applicationId: String(args.applicationId) })
        if (!check.ok) return { tool: step.tool, ok: false, summary: check.error, error: check.error }
        const { application, job, version, isDemo } = check.context
        const route = `#/interview/app=${application.id}&job=${job.id}&resume=${version.id}`
        const pending: AgentPendingAction = {
          kind: 'MOCK_INTERVIEW',
          title: `进入「${jobLabel(job)}」模拟面试`,
          detail: `申请 ${application.id} 已绑定岗位 ${job.id} 与版本「${version.name}」（${version.id}）。可选手题由本地规则生成，也可选择 AI 面试（Mock 或真实 DeepSeek，按服务端开关）；Agent 不会自动答题、不会调用模型，也不会代你保存练习记录。`,
          route,
          context: { applicationId: application.id, jobId: job.id, resumeVersionId: version.id, isDemo: isDemo ? 'true' : 'false' },
          acceptLabel: '确认并进入模拟面试',
        }
        return {
          tool: step.tool, ok: true,
          summary: `已准备模拟面试入口（待确认）：${jobLabel(job)} · ${version.name}（${version.id}）。`,
          bullets: ['程序已校验 application → job → resumeVersion 的绑定关系；跨岗位版本会被拒绝。'],
          pending,
        }
      }

      case 'prepare_resume_tailoring': {
        let job: Job | undefined
        let sourceEvent: RecruitmentEvent | undefined
        let error: string | undefined
        if (typeof args.jobId === 'string' && args.jobId) {
          ({ job, error } = resolveJob(state, args))
        } else if (typeof args.query === 'string' && args.query.trim()) {
          ({ job, error } = resolveJob(state, args))
        } else {
          ({ job, event: sourceEvent, error } = latestAssessmentTarget(state, now))
        }
        if (!job) return { tool: step.tool, ok: false, summary: error ?? '未找到目标岗位。', error }
        const confirmed = state.facts.filter(f => isActiveFact(f) && f.confirmationStatus === 'CONFIRMED').length
        const pending: AgentPendingAction = {
          kind: 'RESUME_TAILORING',
          title: `为「${jobLabel(job)}」准备定制简历`,
          detail: `目标岗位 ${job.id}；当前有 ${confirmed} 条已确认事实可选用${sourceEvent ? `（来源测评：${fmtUtc(sourceEvent.startUtc)}）` : ''}。确认后仅进入定制简历页，仍须逐条审核并手动冻结版本；不会修改主简历或历史版本。`,
          route: `#/resume/tailored/${job.id}`,
          context: { jobId: job.id },
          acceptLabel: '确认并进入定制简历',
        }
        return {
          tool: step.tool, ok: true,
          summary: `已准备简历定制任务（待确认）：${jobLabel(job)}。`,
          bullets: ['Agent 不会自动改写或冻结版本；审核与冻结点仍在定制简历页由你完成。'],
          pending,
        }
      }

      case 'prepare_notice_extraction': {
        const rawText = typeof args.rawText === 'string' ? args.rawText.trim().slice(0, 6000) : ''
        const pending: AgentPendingAction = {
          kind: 'NOTICE_EXTRACTION',
          title: '准备解析招聘通知',
          detail: rawText
            ? `已携带 ${rawText.length} 字符通知原文。确认后进入通知解析页，由你选择本地规则或 AI 提取，并逐项确认后才入库。`
            : '确认后进入通知解析页；请粘贴邮件原文，再由你选择本地规则或 AI 提取，确认后才入库。',
          route: '#/schedule/notices',
          context: rawText ? { rawText } : undefined,
          acceptLabel: '确认并进入通知解析',
        }
        return {
          tool: step.tool, ok: true,
          summary: '已准备通知解析任务（待确认），不会自动创建或改期事件。',
          pending,
        }
      }

      case 'navigate_to_module': {
        const module = String(args.module)
        const sub = typeof args.sub === 'string' ? args.sub : ''
        const route = routeForModule(module, sub)
        if (!route) return { tool: step.tool, ok: false, summary: '不在允许的页面白名单内。', error: '路由不在白名单内' }
        return {
          tool: step.tool, ok: true,
          summary: `可跳转到 ${module}${sub ? `/${sub}` : ''}。`,
          links: [{ label: '打开页面', href: route }],
        }
      }

      default:
        return { tool: step.tool, ok: false, summary: '未注册的工具。', error: '未注册的工具' }
    }
  } catch (e) {
    return { tool: step.tool, ok: false, summary: '工具执行失败。', error: (e as Error).message }
  }
}

