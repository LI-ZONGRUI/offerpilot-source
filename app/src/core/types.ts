// 共享数据协议 v0.1 —— 与 docs/INTEGRATION_CONTRACT.md 对齐。
// 红线：事实类型不因目标字段改变；三层不可变；提交状态≠进度阶段；未确认不落正式数据。

export type FactType =
  | 'INTERNSHIP' | 'EMPLOYMENT' | 'PROJECT' | 'ACADEMIC'
  | 'RESEARCH' | 'COMPETITION' | 'SKILL' | 'OTHER'

export type ConfirmStatus = 'PENDING' | 'CONFIRMED' | 'REJECTED'

export interface FactRevision {
  revision: number
  title: string
  org: string
  dateRange: string
  text: string
  type: FactType
  changedAt: string
  note?: string
}

export interface ProfileFact {
  id: string
  revision: number
  type: FactType
  title: string
  org: string
  dateRange: string
  text: string
  evidenceRef: string
  confirmationStatus: ConfirmStatus
  confirmedAt?: string
  history: FactRevision[]
  isDemo?: boolean
  archivedAt?: string
  archiveReason?: 'DUPLICATE' | 'MERGED' | 'USER'
  duplicateOfFactId?: string
}

export interface Job {
  id: string
  company: string
  title: string
  region: string
  jdOriginal: string
  sourceUrl: string
  // 来源方声明；本应用不做官方职位独立核验。
  verified: boolean
  verifiedAt?: string
  isDemo?: boolean
  // v0.3 可选来源字段：只记录来源方原值，缺失保持空，不推断。
  source?: string
  sourceLabel?: string
  externalId?: string
  salaryText?: string
  jobType?: string
  education?: string
  publishedAt?: string
  sourceFetchedAt?: string
}

export interface FactRef { factId: string; revision: number }

// 审核后的表达内容：与原始事实快照分离保存，主简历事实不被覆盖。
export interface ReviewedEntry {
  factId: string
  revision: number
  originalText: string
  finalText: string
  changeReason: string
  decision: 'ACCEPTED' | 'REJECTED' | 'EDITED'
  suggestionId?: string
}

export interface Suggestion {
  id: string
  kind: 'REORDER' | 'TEXT_EDIT'
  factId: string
  factRevision: number
  proposedText?: string
  reason: string
  source: 'RULE' | 'MODEL'
  targetIndex?: number
  // v0.3 新增（可选）：模型建议的 JD 对应要求与风险提示
  jdRequirement?: string
  riskNote?: string
}

export interface FrozenFact {
  factId: string
  revision: number
  type: FactType
  title: string
  org: string
  dateRange: string
  text: string
}

export interface ResumeVersion {
  id: string
  name: string
  jobId: string | null
  lang: 'zh' | 'en'
  template: 'single-column'
  factRefs: FactRef[]
  contentSnapshot: FrozenFact[]
  // v0.2 新增（可选，向后兼容）：审核后的表达内容。渲染时优先于快照原文。
  reviewedContent?: ReviewedEntry[]
  // 冻结时的个人信息；旧版本无此字段时回退当前 person（无法追溯历史个人信息）。
  personSnapshot?: PersonBasic
  confirmedAt: string
  isDemo?: boolean
}

export type SubmissionState = 'NOT_SUBMITTED' | 'SELF_REPORTED' | 'RECEIPT_CONFIRMED'
export type ProgressStage =
  | 'TO_APPLY' | 'APPLIED' | 'WAITING' | 'ASSESSMENT'
  | 'INTERVIEW' | 'OFFER' | 'REJECTED' | 'WITHDRAWN'
export type StageSource = 'MANUAL' | 'EVENT' | 'IMPORT'

export interface StageChange {
  at: string
  from: ProgressStage
  to: ProgressStage
  source: StageSource
  note?: string
}

export interface Application {
  id: string
  jobId: string
  resumeVersionId: string | null
  submissionState: SubmissionState
  progressStage: ProgressStage
  stageSource: StageSource
  submittedAt?: string
  // 来源方回执引用；存在不等于本应用独立核验。
  evidenceRef?: string
  history: StageChange[]
  isDemo?: boolean
}

export type EventType = 'INTERVIEW' | 'WRITTEN_TEST' | 'ASSESSMENT' | 'MATERIAL' | 'DEADLINE' | 'OTHER'

export interface EventChange {
  at: string
  action: 'CREATED' | 'RESCHEDULED' | 'CANCELLED' | 'EDITED'
  detail: string
}

// 同一招聘事件可能对应多封邮件：来源消息历史（v0.2 新增，可选向后兼容）。
// 07C：messageId 为通知编号/线索 ID，messageUid 为真实消息唯一 ID（如 Message-ID）；二者与事件 id 相互独立。
export interface SourceMessage {
  messageId: string | null
  messageUid?: string
  rawText: string
  receivedAt: string
}

export interface RecruitmentEvent {
  id: string
  applicationId: string | null
  messageId: string | null
  type: EventType
  title: string
  startUtc: string
  endUtc?: string
  deadlineUtc?: string
  timezone: string
  rawTimeText: string
  rawText: string
  link?: string
  status: 'CONFIRMED' | 'CANCELLED'
  history: EventChange[]
  sourceMessages?: SourceMessage[]
  isDemo?: boolean
}

export type MappingDecision = 'AUTO' | 'PENDING_USER' | 'BLOCKED'

export interface FieldMapping {
  sourceFactId: string
  // v0.1 缺失此字段的旧映射不得回填当前修订；必须重新确认或重建映射。
  sourceFactRevision: number
  sourceFactType: FactType
  targetSectionId: string | null
  employmentType?: 'INTERN' | 'FULL_TIME'
  decision: MappingDecision
  reason: string
}

export interface FormSection {
  id: string
  label: string
  accepts: FactType[]
  hasEmploymentTypeOption?: boolean
  required?: boolean
  ambiguous?: boolean
}

export interface FormSpec {
  sections: FormSection[]
  attachmentOnly?: boolean
}

export interface MappingIssue {
  kind: 'NO_COMPATIBLE_SECTION' | 'REQUIRED_UNMET' | 'AMBIGUOUS' | 'ATTACHMENT_VERSION_REQUIRED'
  factIds: string[]
  sectionId?: string
  message: string
  options: string[]
}

export interface PersonBasic {
  name: string
  email: string
  phone: string
  school: string
  degree: string
  expectedGraduation: string
  jobIntention: string
  isDemo?: boolean
}

// 字段供给状态：区分「表单没有该字段」「用户尚未提供」「用户明确没有该经历」「可用」
export type FieldAvailability = 'AVAILABLE' | 'NOT_PROVIDED' | 'NONE_DECLARED' | 'FIELD_ABSENT'

export interface WorkflowProgress {
  diagnosedVersionIds?: string[]
  matchedJobVersions?: string[]
  reviewedPracticeSessionIds?: string[]
  reviewedExerciseAttemptIds?: string[]
}

export interface AppState {
  version: 1
  person: PersonBasic
  facts: ProfileFact[]
  jobs: Job[]
  versions: ResumeVersion[]
  applications: Application[]
  events: RecruitmentEvent[]
  demoSeeded: boolean
  // v0.2 新增（可选，向后兼容）
  noneDeclarations?: FactType[]
  exportContactAuthorized?: boolean
  workflowProgress?: WorkflowProgress
}

export const FACT_TYPE_LABEL: Record<FactType, string> = {
  INTERNSHIP: '实习', EMPLOYMENT: '工作', PROJECT: '项目', ACADEMIC: '教育',
  RESEARCH: '科研', COMPETITION: '竞赛', SKILL: '技能', OTHER: '其他',
}

export const STAGE_LABEL: Record<ProgressStage, string> = {
  TO_APPLY: '待投递', APPLIED: '已投递', WAITING: '等待回复', ASSESSMENT: '测评',
  INTERVIEW: '面试', OFFER: 'Offer', REJECTED: '未通过', WITHDRAWN: '已撤回',
}

export const STAGE_ORDER: ProgressStage[] = [
  'TO_APPLY', 'APPLIED', 'WAITING', 'ASSESSMENT', 'INTERVIEW', 'OFFER', 'REJECTED', 'WITHDRAWN',
]

export const SUBMISSION_LABEL: Record<SubmissionState, string> = {
  NOT_SUBMITTED: '未提交', SELF_REPORTED: '自报已投', RECEIPT_CONFIRMED: '回执声明',
}

export const EVENT_TYPE_LABEL: Record<EventType, string> = {
  INTERVIEW: '面试', WRITTEN_TEST: '笔试', ASSESSMENT: '测评',
  MATERIAL: '材料补交', DEADLINE: '截止', OTHER: '其他',
}