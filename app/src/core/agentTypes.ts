// 阶段06：全局 Agent 共享类型。计划由规则或模型产出，工具白名单与参数校验由程序强制执行。
import type { AiMode } from './aiTypes'

export type AgentPermission = 'READ' | 'PREPARE' | 'NAVIGATE'

export type AgentToolName =
  | 'get_profile_summary'
  | 'list_resume_versions'
  | 'get_job_details'
  | 'list_applications'
  | 'list_upcoming_events'
  | 'analyze_job_match'
  | 'audit_resume'
  | 'start_mock_interview'
  | 'get_practice_review'
  | 'get_weak_topics'
  | 'search_jobs'
  | 'prepare_application'
  | 'prepare_resume_tailoring'
  | 'prepare_notice_extraction'
  | 'navigate_to_module'

export type AgentParamType = 'string' | 'number' | 'string[]'

export interface AgentToolParam {
  name: string
  type: AgentParamType
  required?: boolean
  description: string
}

export interface AgentToolSpec {
  name: AgentToolName
  label: string
  description: string
  permission: AgentPermission
  params: AgentToolParam[]
}

export interface AgentPlanStep {
  tool: AgentToolName
  args: Record<string, unknown>
  reason?: string
}

// 追问时给用户的可读选项；value 由界面作为下一条输入发送，避免让用户输入内部 ID。
export interface AgentChoice {
  label: string
  description?: string
  value: string
}

export interface AgentPlan {
  intent: string
  steps: AgentPlanStep[]
  clarification?: string
  choices?: AgentChoice[]
  refused?: string
}

// 待审核任务：Agent 只准备、不落库；用户确认后仅进入现有业务流程。
export interface AgentPendingAction {
  kind: 'RESUME_TAILORING' | 'NOTICE_EXTRACTION' | 'MOCK_INTERVIEW' | 'JOB_SEARCH' | 'APPLICATION_PREP'
  title: string
  detail: string
  route: string
  context?: Record<string, string>
  acceptLabel: string
}

export interface AgentToolLink { label: string; href: string }

// 面向用户的展示数据：只含名称、时间、结论与跳转，不含工具名、参数或内部 ID。
export interface AgentMatchView {
  kind: 'MATCH'
  jobLabel: string
  versionName: string
  ruleLabel: string
  supported: { text: string; evidence?: string }[]
  partial: { text: string; reason: string; evidence?: string }[]
  missing: { text: string; reason: string }[]
}

export interface AgentAuditView {
  kind: 'AUDIT'
  versionName: string
  jobLabel: string | null
  overall: number
  ruleLabel: string
  verdict: string
  dimensions: { label: string; score: number; note: string }[]
  fixes: { level: string; title: string; finding: string; advice: string }[]
}

export interface AgentEventsView {
  kind: 'EVENTS'
  days: number
  items: {
    id: string
    typeLabel: string
    title: string
    startText: string
    deadlineText?: string
    company?: string
    resumeName?: string
    href: string
  }[]
}

export interface AgentApplicationsView {
  kind: 'APPLICATIONS'
  items: {
    id: string
    company: string
    title: string
    stageLabel: string
    submissionLabel: string
    versionName: string | null
    eventCount: number
    href: string
  }[]
}

export interface AgentVersionsView {
  kind: 'VERSIONS'
  items: { id: string; name: string; jobLabel: string; frozenAt: string; reviewedCount: number; href: string }[]
}

export interface AgentProfileView {
  kind: 'PROFILE'
  confirmed: number
  pending: number
  rejected: number
  pendingTitles: string[]
  missing: { title: string; missing: string }[]
  noneLabels: string[]
  contactAuthorized: boolean
}

export interface AgentJobView {
  kind: 'JOB'
  jobId: string
  company: string
  title: string
  region: string
  jd: string
  jdTruncated: boolean
  sourceUrl: string
  verified: boolean
}

export interface AgentPracticeView {
  kind: 'PRACTICE'
  items: {
    jobLabel: string
    modeLabel: string
    providerLabel: string
    score: number
    answered: number
    maxTurns: number
    gaps: string[]
    reviewReady: boolean
    drills: string[]
  }[]
}

export interface AgentWeakView {
  kind: 'WEAK'
  topics: { gap: string; count: number; jobs: string[]; drill?: string }[]
  exercise: { count: number; average: number; wrongTags: { tag: string; count: number }[] }
  recommendations: { tag: string; prompt: string }[]
}

export type AgentView =
  | AgentMatchView | AgentAuditView | AgentEventsView | AgentApplicationsView
  | AgentVersionsView | AgentProfileView | AgentJobView | AgentPracticeView | AgentWeakView

export interface AgentToolResult {
  tool: AgentToolName
  ok: boolean
  summary: string
  bullets?: string[]
  links?: AgentToolLink[]
  pending?: AgentPendingAction
  view?: AgentView
  error?: string
}

export interface AgentPlanResponse {
  mode: AiMode
  model: string | null
  plan: AgentPlan | null
  error?: string
}

// 当前页面已经选中的业务对象；只传稳定 ID，由本地校验存在性，避免让用户重新输入。
export interface AgentPlanContext {
  jobId?: string
  resumeVersionId?: string
  applicationId?: string
}

export interface AgentContextInput {
  module: string
  sub: string
  current?: AgentPlanContext
  jobs: { id: string; company: string; title: string }[]
  applications: { id: string; jobId: string; stage: string; versionId: string | null }[]
  versions: { id: string; name: string; jobId: string | null }[]
  events: { id: string; type: string; title: string; startUtc: string; status: string }[]
}

export interface AgentToolContext {
  state: import('./types').AppState
  now: number
  storageMode?: 'demo' | 'personal'
}