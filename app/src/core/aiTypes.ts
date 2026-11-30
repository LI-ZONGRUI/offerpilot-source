// 阶段03：统一 AI 服务共享类型。服务端与前端共用；模型输出只是候选，须经程序校验＋用户审核。
import type { FactType, EventType } from './types'

export type AiMode = 'real' | 'mock' | 'unavailable'

export interface AiTokenUsage {
  promptTokens: number
  completionTokens: number
  totalTokens: number
  cacheHitTokens: number
  cacheMissTokens: number
  callsWithUsage: number
}

export interface AiStatus {
  mode: AiMode
  model: string | null
  callsUsedToday: number | null
  dailyLimit: number | null
  quotaScope?: 'shared_one_time_trial'
  realCallsUsed?: number
  realCallsLimit?: number
  realCallsRemaining?: number
  realTokenUsage?: AiTokenUsage
  note: string
}

// 发送给模型的事实：仅本次授权、已确认的最小字段。不含联系方式/证据/历史。
export interface ModelFactInput {
  factId: string
  revision: number
  type: FactType
  title: string
  org: string
  dateRange: string
  text: string
}

export interface ModelSuggestion {
  suggestionId: string
  factId: string
  revision: number
  originalText: string
  suggestedText: string
  changeReason: string
  jdRequirement: string
  riskNote: string
}

export interface ResumeSuggestionPayload {
  jd: string
  facts: ModelFactInput[]
  selectedFactIds: string[]
  lang: 'zh' | 'en'
}

export interface SuggestionResponse {
  mode: AiMode
  model: string | null
  suggestions: ModelSuggestion[]
  order: string[]
  questions: string[]
  rejected: { suggestionId: string; reason: string }[]
}

export interface NoticeExtraction {
  company: string | null
  jobTitle: string | null
  type: EventType
  date: string
  startTime: string | null
  endTime: string | null
  deadlineDate: string | null
  timezoneText: string | null
  link: string | null
  intent: 'CREATE' | 'RESCHEDULE' | 'CANCEL'
  evidence: string
  questions: string[]
}

export interface NoticeExtractionResponse {
  mode: AiMode
  model: string | null
  extraction: NoticeExtraction | null
  questions: string[]
  error?: string
}

export interface ParseAssistItem {
  text: string
  suggestedType: FactType | null
  reason: string
  followUpQuestions: string[]
}

export interface ParseAssistResponse {
  mode: AiMode
  model: string | null
  items: ParseAssistItem[]
  error?: string
}

// ---------- Stage 08B：真实 AI 面试（每轮答案最多一次模型请求） ----------

export type InterviewMode = 'knowledge' | 'project' | 'mixed'
export type InterviewDifficulty = 'basic' | 'standard' | 'deep'

export interface InterviewHistoryTurn {
  question: string
  answer: string
  score: number | null
  summary: string
  knowledgeGaps: string[]
}

export interface InterviewTurnPayload {
  job: { company: string; title: string }
  jd: string
  facts: ModelFactInput[]
  mode: InterviewMode
  difficulty: InterviewDifficulty
  question: string
  answer: string
  turn: number
  maxTurns: number
  history: InterviewHistoryTurn[]
}

export interface InterviewEvaluation {
  score: number
  summary: string
  strengths: string[]
  issues: string[]
  knowledgeGaps: string[]
  suggestions: string[]
}

export interface InterviewNextQuestion {
  text: string
  focus: string
  factId: string | null
  factRevision: number | null
}

export interface InterviewTurnResponse {
  mode: AiMode
  model: string | null
  evaluation: InterviewEvaluation | null
  nextQuestion: InterviewNextQuestion | null
  shouldEnd: boolean
  error?: string
}

export type AiModule = 'agent' | 'resume' | 'assessment' | 'interview'

export interface AiQuota {
  eligible: boolean
  claimed: boolean
  used: number
  remaining: number
  requestLimit: number
  globalReservedCny: number
  globalBudgetCny: number
  modelAuthorized: boolean
}

export interface AiGatewayMeta {
  module: AiModule
  quota: AiQuota
  fallback?: string
}

export interface AiTrialResponse {
  mode: AiMode
  model: string | null
  quota: AiQuota
  error?: string
}

export interface AiConsentResponse {
  modelAuthorized: boolean
  authorizedAt: string | null
  error?: string
}

export interface AgentConversationTurn {
  role: 'user' | 'assistant'
  content: string
  createdAt: string
}

export interface AgentToolObservation {
  tool: string
  ok: boolean
  summary: string
  bullets?: string[]
}

export interface AgentConversationPayload {
  text: string
  context: import('./agentTypes').AgentContextInput
  tools: { name: string; permission: string; description: string; params: { name: string; type: string; required: boolean }[] }[]
  history: AgentConversationTurn[]
  observations: AgentToolObservation[]
  facts: ModelFactInput[]
  job?: { id: string; company: string; title: string; jd: string }
}

export interface AgentConversationResponse {
  mode: AiMode
  model: string | null
  reply: string
  plan: import('./agentTypes').AgentPlan | null
  questions: string[]
  error?: string
}

export interface DynamicAssessmentPayload {
  job: { id: string; company: string; title: string }
  jd: string
  facts: ModelFactInput[]
  weakTopics: string[]
}

export interface DynamicExerciseQuestion {
  id: string
  prompt: string
  options: string[]
  answerIndex: number
  explanation: string
  tag: string
}

export interface DynamicAssessment {
  assessmentId: string
  jobId: string
  company: string
  title: string
  generatedAt: string
  provider: 'ai' | 'mock'
  model: string | null
  questions: DynamicExerciseQuestion[]
}

export interface DynamicAssessmentResponse {
  mode: AiMode
  model: string | null
  assessment: DynamicAssessment | null
  error?: string
}