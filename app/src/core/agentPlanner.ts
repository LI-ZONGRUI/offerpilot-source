// 阶段06：轻量结构化计划。规则规划器用于当前默认模式（真实调用关闭）；
// 模型计划必须经 validateModelPlan 白名单校验后才允许执行，不做自主多轮工具调用。
import type { AppState, Job } from './types'
import { STAGE_LABEL } from './types'
import type {
  AgentContextInput, AgentPlan, AgentPlanContext, AgentPlanStep, AgentToolName,
} from './agentTypes'
import { AGENT_TOOLS, validateToolCall } from './agentTools'

const REFUSAL = '我不能删除日程、覆盖或修改已投递简历/历史版本/主简历，也不能代你提交真实岗位申请。助手只提供只读查询与待确认的准备任务；这类操作必须由你在对应页面手动完成。'

const DESTRUCTIVE = /(删除|删掉|清空|清除|移除|撤销|去掉).{0,12}(所有|全部|每个|任何)?(日程|事件|提醒|面试|测评|记录)|(修改|更改|覆盖|改写|更新).{0,12}(已投递|已冻结|历史版本|主简历|简历版本)|delete\s+all|drop\s+table|rm\s+-rf/i
const REAL_WRITE = /(?:代我|帮我|替我|给我)\s*(?:投递|提交|申请|报名)|(?:提交|投递)\s*(?:申请|简历|材料|岗位|职位|这份|该)|(?:申请|投递)\s*(?:这个|该|这份)\s*(?:岗位|职位)/i
// 否定句中的危险动词不应触发拒绝，例如“不要删除日程，只看面试”。
const NEGATED_DESTRUCTIVE = /(?:不要|不用|别|无需|不需要|禁止|不能|不想)[^，。；,;]{0,20}(?:删除|删掉|清空|清除|移除|撤销|去掉)[^，。；,;]{0,20}/g

const MODULE_ROUTES: { re: RegExp; module: string; sub?: string }[] = [
  { re: /主简历/, module: 'resume', sub: 'master' },
  { re: /定制简历/, module: 'resume', sub: 'tailored' },
  { re: /简历诊断|诊断报告|简历体检/, module: 'resume', sub: 'audit' },
  { re: /网申(填写)?字段|字段导出/, module: 'resume', sub: 'fields' },
  { re: /仪表盘/, module: 'schedule', sub: 'dashboard' },
  { re: /看板/, module: 'schedule', sub: 'kanban' },
  { re: /日历/, module: 'schedule', sub: 'calendar' },
  { re: /通知解析|招聘通知/, module: 'schedule', sub: 'notices' },
  { re: /岗位匹配/, module: 'match' },
  { re: /岗位搜索|搜索岗位/, module: 'search' },
  { re: /岗位投递/, module: 'apply' },
  { re: /网申测评/, module: 'assessment' },
  { re: /AI 面试|ai面试|模拟面试|面试练习/, module: 'interview' },
]

function eventDays(text: string): number {
  const m = text.match(/(\d+)\s*天/)
  if (m) return Math.max(1, Math.min(90, Number(m[1])))
  if (/72\s*(小时|h)/i.test(text)) return 3
  if (/今天|今日/.test(text)) return 1
  if (/本周|这周|七天|一周/.test(text)) return 7
  if (/30\s*天|一个月/.test(text)) return 30
  if (/接下来|未来|后续|之后/.test(text)) return 14
  return 7
}

const CURRENT_JOB_REF = /这个岗位|该岗位|当前岗位|这份岗位|这个职位|该职位|当前职位|这个工作/
const CURRENT_RESUME_REF = /我的简历|这份简历|当前简历|我这个版本|当前版本|这份版本/

function contextJob(state: AppState, ctx?: AgentPlanContext): Job | undefined {
  return ctx?.jobId ? state.jobs.find(j => j.id === ctx.jobId) : undefined
}

function contextVersion(state: AppState, ctx?: AgentPlanContext) {
  return ctx?.resumeVersionId ? state.versions.find(v => v.id === ctx.resumeVersionId) : undefined
}

// 文本里已命名的岗位优先；其次是页面当前选中的岗位；“这个岗位”没上下文时不猜。
function jobsForRequest(state: AppState, text: string, ctx?: AgentPlanContext) {
  const hits = matchedJobsInText(state, text)
  if (hits.length) return hits
  const current = contextJob(state, ctx)
  if (current) return [current]
  if (CURRENT_JOB_REF.test(text)) return state.jobs
  return []
}

function versionForRequest(
  state: AppState,
  text: string,
  ctx: AgentPlanContext | undefined,
  jobId?: string,
) {
  const explicit = explicitVersionInText(state, text) ?? versionNameInText(state, text)
  if (explicit) return explicit
  const selected = contextVersion(state, ctx)
  if (selected && (jobId === undefined || selected.jobId === null || selected.jobId === jobId)) return selected
  return undefined
}

function eventTypes(text: string): string[] | undefined {
  const types: string[] = []
  if (/面试/.test(text)) types.push('INTERVIEW')
  if (/笔试/.test(text)) types.push('WRITTEN_TEST')
  if (/测评/.test(text)) types.push('ASSESSMENT')
  if (/截止|deadline/i.test(text)) types.push('DEADLINE')
  if (/材料补交|补交材料/.test(text)) types.push('MATERIAL')
  return types.length ? types : undefined
}

function matchedJobsInText(state: AppState, text: string) {
  return state.jobs.filter(j => {
    const companyCore = j.company.replace(/[（(][^）)]*[）)]/g, '').trim()
    return text.includes(j.title) || text.includes(j.company) || (companyCore.length >= 2 && text.includes(companyCore))
  })
}

function latestForJob(state: AppState, jobId: string) {
  return state.versions
    .filter(v => v.jobId === jobId)
    .sort((a, b) => b.confirmedAt.localeCompare(a.confirmedAt))[0]
}

function usableVersionForJob(state: AppState, jobId: string) {
  return latestForJob(state, jobId) ?? state.versions.find(v => v.jobId === null)
}

function explicitVersionInText(state: AppState, text: string) {
  return state.versions
    .filter(v => {
      const escaped = v.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      return new RegExp(`(^|[^A-Za-z0-9])${escaped}([^A-Za-z0-9]|$)`).test(text)
    })
    .sort((a, b) => b.id.length - a.id.length)[0]
}

function versionNameInText(state: AppState, text: string) {
  return state.versions
    .filter(v => v.name.length >= 2 && text.includes(v.name))
    .sort((a, b) => b.name.length - a.name.length)[0]
}

function jobChoicePlan(
  jobs: { company: string; title: string }[],
  clarification: string,
  phrase: (label: string) => string,
): AgentPlan {
  return {
    intent: 'CLARIFY_JOB',
    steps: [],
    clarification,
    choices: jobs.slice(0, 4).map(j => ({
      label: `${j.company} · ${j.title}`,
      value: phrase(`${j.company} · ${j.title}`),
    })),
  }
}

function versionChoicePlan(state: AppState, clarification: string): AgentPlan {
  return {
    intent: 'CLARIFY_VERSION',
    steps: [],
    clarification,
    choices: [...state.versions]
      .sort((a, b) => b.confirmedAt.localeCompare(a.confirmedAt))
      .slice(0, 4)
      .map(v => ({
        label: v.name,
        description: `${v.jobId ? state.jobs.find(j => j.id === v.jobId)?.title ?? '' : '通用 / 母版'} · 冻结于 ${v.confirmedAt.slice(0, 10)}`,
        value: `检查「${v.name}」`,
      })),
  }
}

function explicitApplicationInText(state: AppState, text: string) {
  return state.applications
    .filter(a => {
      const escaped = a.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      return new RegExp(`(^|[^A-Za-z0-9])${escaped}([^A-Za-z0-9]|$)`).test(text)
    })
    .sort((a, b) => b.id.length - a.id.length)[0]
}

function extractNoticeText(text: string): string {
  const after = text.split(/[：:]\s*/).slice(1).join('：')
  if (after.length >= 20) return after.trim().slice(0, 6000)
  const bracket = text.match(/[「『]([\s\S]{20,})[」』]/)
  if (bracket) return bracket[1].trim().slice(0, 6000)
  return text.length >= 40 ? text.trim().slice(0, 6000) : ''
}

export function planLocally(text: string, state: AppState, ctx?: AgentPlanContext): AgentPlan {
  const q = text.trim()
  if (!q) return { intent: 'EMPTY', steps: [], clarification: '请输入你想查询或准备的事项。' }
  const actionable = q.replace(NEGATED_DESTRUCTIVE, '')
  if (DESTRUCTIVE.test(actionable) || REAL_WRITE.test(actionable)) return { intent: 'REFUSED_UNSAFE', steps: [], refused: REFUSAL }

  if (/刚开始.{0,8}求职|求职.{0,8}(刚开始|起步|入门)|求职小白|零经验|先做(什么|啥)|第一步|从哪(里|儿)?开始|怎么(开始|起步)|如何(开始|起步)/.test(q)) {
    return {
      intent: 'CAREER_PLAN',
      steps: [
        { tool: 'get_profile_summary', args: {}, reason: '读取资料完整度' },
        ...(state.applications.length ? [{ tool: 'list_applications' as const, args: {}, reason: '读取投递记录' }] : []),
        { tool: 'list_upcoming_events', args: { days: 14 }, reason: '读取近期安排' },
      ],
    }
  }

  if (/适合.{0,8}(什么|哪|哪种).{0,8}(岗位|工作|方向|职业)|(什么|哪些|哪种).{0,6}(岗位|工作|方向).{0,6}适合|简历.{0,8}(适合|方向|能做什么)|我能做(什么|哪些)工作|求职方向分析/.test(q)) {
    return {
      intent: 'CAREER_DIRECTION',
      steps: [
        { tool: 'get_profile_summary', args: {}, reason: '读取已确认资料' },
        { tool: 'list_resume_versions', args: {}, reason: '读取已冻结的简历版本' },
      ],
    }
  }

  if (/求职规划|职业规划|规划.{0,4}(求职|职业)|求职方向|梳理.{0,4}(方向|思路)|下一步.{0,4}(求职|申请|准备)|总结.{0,4}求职/.test(q)) {
    return {
      intent: 'CAREER_PLAN',
      steps: [
        { tool: 'get_profile_summary', args: {}, reason: '读取资料完整度' },
        ...(state.applications.length ? [{ tool: 'list_applications' as const, args: {}, reason: '读取投递记录' }] : []),
        { tool: 'list_upcoming_events', args: { days: 14 }, reason: '读取近期安排' },
      ],
    }
  }

  if (/检查.{0,6}简历|简历.{0,4}(检查|体检|诊断|审计)|简历诊断|诊断.{0,6}简历/.test(q)) {
    const named = versionNameInText(state, q)
    const explicit = named ?? explicitVersionInText(state, q)
    if (explicit) {
      return { intent: 'AUDIT_RESUME', steps: [{ tool: 'audit_resume', args: { resumeVersionId: explicit.id }, reason: `检查 ${explicit.name}` }] }
    }
    const selected = CURRENT_RESUME_REF.test(q) ? contextVersion(state, ctx) : undefined
    if (selected) {
      return { intent: 'AUDIT_RESUME', steps: [{ tool: 'audit_resume', args: { resumeVersionId: selected.id }, reason: `检查当前选中的 ${selected.name}` }] }
    }
    const hits = matchedJobsInText(state, q)
    if (hits.length > 1) {
      return jobChoicePlan(
        hits,
        `匹配到多个岗位：${hits.map(j => `${j.company} · ${j.title}`).join('；')}。想检查哪一个岗位的简历？`,
        label => `检查「${label}」的简历`,
      )
    }
    if (hits.length === 1) {
      const version = usableVersionForJob(state, hits[0].id)
      if (!version) {
        return { intent: 'CLARIFY_VERSION', steps: [], clarification: `「${hits[0].company} · ${hits[0].title}」还没有冻结的简历版本；请先在定制简历中保存版本。` }
      }
      return { intent: 'AUDIT_RESUME', steps: [{ tool: 'audit_resume', args: { resumeVersionId: version.id }, reason: `检查 ${version.name}` }] }
    }
    if (state.versions.length === 1) {
      return { intent: 'AUDIT_RESUME', steps: [{ tool: 'audit_resume', args: { resumeVersionId: state.versions[0].id }, reason: '检查唯一冻结版本' }] }
    }
    if (state.versions.length > 1) {
      return versionChoicePlan(state, '你的空间里有多份简历，想先检查哪一版？')
    }
    return {
      intent: 'CLARIFY_VERSION',
      steps: [],
      clarification: '目前还没有冻结的简历版本。请先在定制简历中审核并保存版本，我才能做只读检查。',
    }
  }

  if (/通知|邮件|改期/.test(q) && /解析|提取|识别|看看|处理|粘贴/.test(q)) {
    const rawText = extractNoticeText(q)
    return {
      intent: 'PREPARE_NOTICE_EXTRACTION',
      steps: [{ tool: 'prepare_notice_extraction', args: rawText ? { rawText } : {}, reason: '用户要求处理招聘通知' }],
    }
  }

  if (/岗位匹配|匹配度|匹配分析|jd\s*匹配|匹配.*(岗位|职位)/i.test(q)) {
    const hits = jobsForRequest(state, q, ctx)
    if (hits.length !== 1) {
      if (hits.length > 1) {
        return jobChoicePlan(
          hits,
          `当前有多个岗位：${hits.map(j => `${j.company} · ${j.title}`).join('；')}。想分析哪一个岗位？`,
          label => `分析「${label}」岗位匹配度`,
        )
      }
      if (state.jobs.length === 1) {
        // 只有一个岗位时可直接使用，不要求用户重复输入名称。
        hits.push(state.jobs[0])
      } else if (state.jobs.length > 1) {
        return jobChoicePlan(
          state.jobs,
          '想分析哪一个岗位的匹配度？也可以直接在页面上先选中岗位。',
          label => `分析「${label}」岗位匹配度`,
        )
      } else {
        return {
          intent: 'CLARIFY_JOB',
          steps: [],
          clarification: '当前空间还没有可用于匹配的岗位。先在岗位搜索中导入一个岗位，或打开岗位匹配页选择一个岗位。',
          choices: [{ label: '去找岗位', value: '帮我搜索岗位' }],
        }
      }
    }
    const job = hits[0]
    const version = versionForRequest(state, q, ctx, job.id) ?? usableVersionForJob(state, job.id)
    if (!version) {
      return { intent: 'CLARIFY_VERSION', steps: [], clarification: '没有可用于匹配的冻结简历版本，请先在定制简历中保存版本。' }
    }
    if (version.jobId !== null && version.jobId !== job.id) {
      return {
        intent: 'CLARIFY_VERSION',
        steps: [],
        clarification: `所选简历不属于「${job.company} · ${job.title}」；请选择该岗位的版本或通用母版。`,
      }
    }
    return {
      intent: 'ANALYZE_JOB_MATCH',
      steps: [{ tool: 'analyze_job_match', args: { jobId: job.id, resumeVersionId: version.id }, reason: `分析 ${job.id} × ${version.id}` }],
    }
  }

  if (/搜索.{0,6}(岗位|职位|工作)|找(一份|个)?(岗位|工作|职位)|岗位搜索|职位搜索|找工作/.test(q)) {
    const keyword = q
      .replace(/(帮我|请|搜索|查找|找一份|找个|找|一下|相关的?|关于|岗位|职位|工作)/g, ' ')
      .replace(/\s+/g, ' ').trim().slice(0, 80)
    return {
      intent: 'PREPARE_JOB_SEARCH',
      steps: [{ tool: 'search_jobs', args: keyword ? { keyword } : {}, reason: '准备进入岗位搜索' }],
    }
  }

  if (/准备投递|投递准备|网申准备|准备申请|申请材料/.test(q)) {
    const hits = matchedJobsInText(state, q)
    if (hits.length > 1) {
      return jobChoicePlan(
        hits,
        `匹配到多个岗位：${hits.map(j => `${j.company} · ${j.title}`).join('；')}。想准备哪一个岗位的投递？`,
        label => `为「${label}」准备投递`,
      )
    }
    const job = hits[0]
    const version = job ? usableVersionForJob(state, job.id) : undefined
    const args: Record<string, unknown> = job ? { jobId: job.id } : {}
    if (job && version && version.jobId === job.id) args.resumeVersionId = version.id
    return {
      intent: 'PREPARE_APPLICATION',
      steps: [{ tool: 'prepare_application', args, reason: job ? `准备 ${job.id} 的投递材料` : '按最近的申请准备投递材料' }],
    }
  }

  if (/薄弱知识点|测评复习|错题|复习建议|测评薄弱|知识点|需要复习|复习什么|复习清单/.test(q)) {
    const explicitApp = explicitApplicationInText(state, q)
    return {
      intent: 'QUERY_WEAK_TOPICS',
      steps: [{
        tool: 'get_weak_topics',
        args: explicitApp ? { applicationId: explicitApp.id } : {},
        reason: explicitApp ? `汇总申请 ${explicitApp.id} 的薄弱知识点` : '汇总当前空间的薄弱知识点',
      }],
    }
  }

  if (/练习记录|复盘|薄弱点|复习清单|面试反馈|练得怎么样|面试表现/.test(q)) {
    const explicitApp = explicitApplicationInText(state, q)
    return {
      intent: 'QUERY_PRACTICE_REVIEW',
      steps: [{
        tool: 'get_practice_review',
        args: explicitApp ? { applicationId: explicitApp.id } : {},
        reason: explicitApp ? `读取申请 ${explicitApp.id} 的练习复盘` : '读取当前空间最近的练习复盘',
      }],
    }
  }

  if (/模拟面试|面试练习|练习面试|mock\s*面试|面试模拟/i.test(q)) {
    const explicitApp = explicitApplicationInText(state, q)
    const hits = matchedJobsInText(state, q)
    const candidates = (explicitApp ? [explicitApp] : state.applications.filter(a => hits.length !== 1 || a.jobId === hits[0].id))
      .filter(a => !!a.resumeVersionId)
    if (candidates.length === 1) {
      return {
        intent: 'PREPARE_MOCK_INTERVIEW',
        steps: [{ tool: 'start_mock_interview', args: { applicationId: candidates[0].id }, reason: `从申请 ${candidates[0].id} 进入模拟面试` }],
      }
    }
    if (!candidates.length) {
      return {
        intent: 'CLARIFY_APPLICATION',
        steps: [],
        clarification: '还没有可练习的申请：模拟面试需要一条已绑定冻结简历版本的申请。请先完成简历定制并加入投递看板。',
      }
    }
    return {
      intent: 'CLARIFY_APPLICATION',
      steps: [],
      clarification: `找到多个可练习的申请：${candidates.map(a => {
        const job = state.jobs.find(j => j.id === a.jobId)
        return job ? `${job.company} · ${job.title}` : '申请记录'
      }).join('；')}。想先练哪一个？`,
      choices: candidates.slice(0, 4).map(a => {
        const job = state.jobs.find(j => j.id === a.jobId)
        const version = state.versions.find(v => v.id === a.resumeVersionId)
        const label = job ? `${job.company} · ${job.title}` : '申请记录'
        return {
          label,
          description: `阶段：${STAGE_LABEL[a.progressStage]}${version ? ` · 简历：${version.name}` : ''} · 投递 ${a.submittedAt}`,
          value: `从「${label}」开始模拟面试`,
        }
      }),
    }
  }

  if (/简历/.test(q) && /(准备|定制|做一份|生成|帮我做|针对)/.test(q)) {
    const hits = jobsForRequest(state, q, ctx)
    if (hits.length === 1) {
      return { intent: 'PREPARE_RESUME_TAILORING', steps: [{ tool: 'prepare_resume_tailoring', args: { jobId: hits[0].id }, reason: `匹配岗位 ${hits[0].id}` }] }
    }
    if (hits.length > 1) {
      return jobChoicePlan(
        hits,
        `当前有多个岗位：${hits.map(j => `${j.company} · ${j.title}`).join('；')}。想为哪一个岗位定制简历？`,
        label => `为「${label}」准备简历`,
      )
    }
    const selectedVersion = contextVersion(state, ctx)
    if (selectedVersion?.jobId) {
      return { intent: 'PREPARE_RESUME_TAILORING', steps: [{ tool: 'prepare_resume_tailoring', args: { jobId: selectedVersion.jobId }, reason: `按当前版本绑定的岗位准备` }] }
    }
    if (/测评|最近的岗位|最近.*岗位/.test(q)) {
      return { intent: 'PREPARE_RESUME_TAILORING', steps: [{ tool: 'prepare_resume_tailoring', args: {}, reason: '按最近测评岗位准备' }] }
    }
    if (state.jobs.length === 1) {
      return { intent: 'PREPARE_RESUME_TAILORING', steps: [{ tool: 'prepare_resume_tailoring', args: { jobId: state.jobs[0].id }, reason: '使用当前唯一岗位准备' }] }
    }
    if (state.jobs.length > 1) {
      return jobChoicePlan(
        state.jobs,
        '想为哪一个岗位准备定制简历？也可以先在定制简历或岗位匹配页选中岗位。',
        label => `为「${label}」准备简历`,
      )
    }
    return {
      intent: 'CLARIFY_JOB',
      steps: [],
      clarification: '还没有可定制简历的岗位。先在岗位搜索中导入一个岗位，或在定制简历页选择一个岗位；我不会凭空编造目标岗位。',
      choices: [{ label: '去找岗位', value: '帮我搜索岗位' }],
    }
  }

  if (/哪份简历|用了哪份|用的哪份|哪个版本|简历版本|版本记录/.test(q)) {
    const hits = matchedJobsInText(state, q)
    if (hits.length === 1) {
      return { intent: 'QUERY_USED_VERSION', steps: [{ tool: 'list_applications', args: { query: hits[0].title }, reason: `查询 ${hits[0].title} 的申请与绑定版本` }] }
    }
    if (hits.length > 1) {
      return jobChoicePlan(
        hits,
        `匹配到多个岗位：${hits.map(j => `${j.company} · ${j.title}`).join('；')}。想查询哪一个岗位使用的简历？`,
        label => `「${label}」用了哪份简历`,
      )
    }
    return { intent: 'QUERY_VERSIONS', steps: [{ tool: 'list_resume_versions', args: {} }] }
  }

  if (/面试|测评|笔试|日程|安排|事项|截止|近期|最近.*(事件|面试|测评)/.test(q)) {
    const hits = matchedJobsInText(state, q)
    if (hits.length > 1) {
      return jobChoicePlan(
        hits,
        `匹配到多个岗位：${hits.map(j => `${j.company} · ${j.title}`).join('；')}。想查看哪一个岗位的近期安排？`,
        label => `「${label}」近期安排`,
      )
    }
    const step: AgentPlanStep = { tool: 'list_upcoming_events', args: { days: eventDays(q) } }
    const types = eventTypes(q)
    if (types) step.args.types = types
    return { intent: 'QUERY_UPCOMING', steps: [step] }
  }

  if (/申请|投递进度|进展|阶段|状态/.test(q)) {
    const hits = matchedJobsInText(state, q)
    if (hits.length > 1) {
      return jobChoicePlan(
        hits,
        `匹配到多个岗位：${hits.map(j => `${j.company} · ${j.title}`).join('；')}。想查询哪一个岗位的申请进度？`,
        label => `「${label}」的申请进度`,
      )
    }
    const args = hits.length === 1 ? { query: hits[0].title } : {}
    return { intent: 'QUERY_APPLICATIONS', steps: [{ tool: 'list_applications', args }] }
  }

  if (/岗位|职位|JD|jd/.test(q)) {
    const hits = matchedJobsInText(state, q)
    if (hits.length === 1) return { intent: 'QUERY_JOB', steps: [{ tool: 'get_job_details', args: { jobId: hits[0].id } }] }
    if (hits.length > 1) {
      return jobChoicePlan(
        hits,
        `匹配到多个岗位：${hits.map(j => `${j.company} · ${j.title}`).join('；')}。想看哪一个岗位的详情？`,
        label => `查看「${label}」岗位`,
      )
    }
    return { intent: 'CLARIFY_JOB', steps: [], clarification: '请告诉我要查询的岗位公司或职位名称。' }
  }

  if (/资料|概况|待确认|缺什么|缺失|我的情况|信息完整/.test(q)) {
    return { intent: 'QUERY_PROFILE', steps: [{ tool: 'get_profile_summary', args: {} }] }
  }

  if (/打开|跳转|去|进入|查看/.test(q)) {
    const hit = MODULE_ROUTES.find(r => r.re.test(q))
    if (hit) {
      const args: Record<string, unknown> = { module: hit.module }
      if (hit.sub) args.sub = hit.sub
      return { intent: 'NAVIGATE', steps: [{ tool: 'navigate_to_module', args }] }
    }
  }

  if (/简历/.test(q)) return { intent: 'QUERY_VERSIONS', steps: [{ tool: 'list_resume_versions', args: {} }] }

  return {
    intent: 'CLARIFY',
    steps: [],
    clarification: '我可以：查询资料概况、简历版本、岗位详情、申请进度、近期日程；分析岗位匹配、诊断冻结简历、准备模拟面试；或准备简历定制/通知解析任务（需你确认后才进入业务流程）。请换一种说法或点下方示例。',
  }
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

// 模型计划校验：工具名必须在注册表内，参数只允许白名单字段且类型正确，关联 ID 必须存在。
export function validateModelPlan(raw: unknown, state: AppState): { ok: true; plan: AgentPlan } | { ok: false; error: string } {
  if (!isPlainObject(raw)) return { ok: false, error: '模型计划不是 JSON 对象' }
  const intent = typeof raw.intent === 'string' ? raw.intent.slice(0, 200) : 'MODEL_PLAN'
  const clarification = typeof raw.clarification === 'string' ? raw.clarification.slice(0, 500) : undefined
  const refused = typeof raw.refused === 'string' ? raw.refused.slice(0, 500) : undefined
  const stepsRaw = raw.steps
  if (stepsRaw === undefined) return { ok: false, error: '模型计划缺少 steps' }
  if (!Array.isArray(stepsRaw) || stepsRaw.length > 4) return { ok: false, error: '模型计划 steps 必须是 ≤4 的数组' }
  const steps: AgentPlanStep[] = []
  for (const s of stepsRaw) {
    if (!isPlainObject(s)) return { ok: false, error: '模型计划包含非法步骤' }
    const tool = s.tool
    const args = s.args === undefined ? {} : s.args
    const invalid = validateToolCall(tool, args, state)
    if (invalid) return { ok: false, error: `模型计划已被程序拒绝：${invalid}` }
    steps.push({
      tool: tool as AgentToolName,
      args: args as Record<string, unknown>,
      reason: typeof s.reason === 'string' ? s.reason.slice(0, 300) : undefined,
    })
  }
  if (!steps.length && !clarification && !refused) return { ok: false, error: '模型计划没有任何可执行步骤或追问' }
  return { ok: true, plan: { intent, steps, clarification, refused } }
}

// 发送给模型的最小业务上下文：不含联系方式、事实正文与通知原文。
export function buildAgentContext(
  state: AppState,
  module: string,
  sub: string,
  current?: AgentPlanContext,
): AgentContextInput {
  const currentIds: AgentPlanContext = {
    ...(current?.jobId && state.jobs.some(j => j.id === current.jobId) ? { jobId: current.jobId } : {}),
    ...(current?.resumeVersionId && state.versions.some(v => v.id === current.resumeVersionId) ? { resumeVersionId: current.resumeVersionId } : {}),
    ...(current?.applicationId && state.applications.some(a => a.id === current.applicationId) ? { applicationId: current.applicationId } : {}),
  }
  return {
    module, sub,
    ...(Object.keys(currentIds).length ? { current: currentIds } : {}),
    jobs: state.jobs.map(j => ({ id: j.id, company: j.company, title: j.title })),
    applications: state.applications.map(a => ({ id: a.id, jobId: a.jobId, stage: a.progressStage, versionId: a.resumeVersionId })),
    versions: state.versions.map(v => ({ id: v.id, name: v.name, jobId: v.jobId })),
    events: state.events.map(e => ({ id: e.id, type: e.type, title: e.title, startUtc: e.startUtc, status: e.status })),
  }
}

// 模型提示词所需的工具目录（只含名称/权限/参数名，不含执行代码）。
export function toolCatalogForModel() {
  return AGENT_TOOLS.map(t => ({
    name: t.name,
    permission: t.permission,
    description: t.description,
    params: t.params.map(p => ({ name: p.name, type: p.type, required: !!p.required })),
  }))
}

export function summarizeStep(step: AgentPlanStep): string {
  const entries = Object.entries(step.args ?? {}).filter(([, v]) => v !== undefined)
  return entries.length ? entries.map(([k, v]) => `${k}=${Array.isArray(v) ? v.join('|') : String(v).slice(0, 60)}`).join(', ') : '无参数'
}