// 虚构演示种子数据 —— 全部 isDemo 标记，非真实个人/企业信息。
import type { AppState, ProfileFact, Job, ResumeVersion, Application, RecruitmentEvent, FactType, ConfirmStatus, PersonBasic } from './types'

function fact(id: string, type: FactType, title: string, org: string, dateRange: string, text: string, status: ConfirmStatus = 'CONFIRMED'): ProfileFact {
  return {
    id, revision: 1, type, title, org, dateRange, text,
    evidenceRef: '演示种子（虚构）', confirmationStatus: status,
    confirmedAt: status === 'CONFIRMED' ? '2026-11-21T00:00:00Z' : undefined,
    history: [], isDemo: true,
  }
}

function hongKongDateKey(now: Date): string {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Hong_Kong', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now)
  const get = (type: string) => parts.find(p => p.type === type)?.value ?? ''
  return `${get('year')}-${get('month')}-${get('day')}`
}

function addDays(dateKey: string, days: number): string {
  const [y, m, d] = dateKey.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d) + days * 86400e3).toISOString().slice(0, 10)
}

// 香港自 1979 年起无夏令时，HKT 固定 UTC+8。
function hktToUtc(dateKey: string, hour: number, minute: number): string {
  const [y, m, d] = dateKey.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d, hour - 8, minute)).toISOString()
}

export function buildSeed(now: Date = new Date()): AppState {
  const baseDate = hongKongDateKey(now)
  const interviewDate = addDays(baseDate, 1)
  const assessmentDate = addDays(baseDate, 3)
  const anchorIso = `${baseDate}T00:00:00.000Z`
  const facts: ProfileFact[] = [
    fact('F1', 'INTERNSHIP', '数据分析实习', '某科技公司（虚构）', '2025.07–2025.09', '负责周报与漏斗分析，搭建转化看板。'),
    fact('F2', 'PROJECT', '校园二手交易小程序', '课程项目', '2025.03–2025.06', '个人负责后端与数据清洗。'),
    fact('F3', 'INTERNSHIP', '商业分析实习', '某咨询公司（虚构）', '2026.01–2026.03', '做市场测算与竞品分析。'),
    fact('F4', 'PROJECT', 'Agent 求职助手', '个人项目', '2026.05–至今', '做简历解析原型与字段映射实验。'),
    fact('F5', 'ACADEMIC', '统计学本科', '某大学（虚构）', '2023–2027', '主修统计、回归分析、数据库。'),
    fact('F6', 'PROJECT', '营销数据看板', '社团项目', '2025.10', '候选事实：尚未逐条确认。', 'PENDING'),
  ]
  const jobs: Job[] = [
    { id: 'J1', company: '示例智能科技（虚构）', title: 'Agent 开发工程师', region: '深圳', jdOriginal: '负责 LLM 应用与 Agent 开发。要求：Python/LLM 应用开发、数据结构基础，每周到岗≥4天。优先：有 Agent/RAG 项目、熟悉提示工程。', sourceUrl: '', verified: true, verifiedAt: '2026-11-21T00:00:00Z', isDemo: true },
    { id: 'J2', company: '样例咨询（虚构）', title: '商业分析师', region: '上海', jdOriginal: '市场测算与建模，Excel/SQL，2027 届本科。优先：咨询实习、英文报告。', sourceUrl: '', verified: true, verifiedAt: '2026-11-21T00:00:00Z', isDemo: true },
  ]
  const frozen = (ids: string[]) => ids.map(id => {
    const f = facts.find(x => x.id === id)!
    return { factId: f.id, revision: f.revision, type: f.type, title: f.title, org: f.org, dateRange: f.dateRange, text: f.text }
  })
  const person: PersonBasic = { name: '林晓（虚构）', email: 'demo@example.invalid', phone: '', school: '某大学（虚构）', degree: '统计学本科', expectedGraduation: '2027-06', jobIntention: '数据分析 / Agent 开发', isDemo: true }
  const versions: ResumeVersion[] = [
    { id: 'V0', name: '主简历（母版）', jobId: null, lang: 'zh', template: 'single-column', factRefs: ['F1', 'F2', 'F3', 'F4', 'F5'].map(id => ({ factId: id, revision: 1 })), contentSnapshot: frozen(['F5', 'F1', 'F3', 'F2', 'F4']), personSnapshot: { ...person }, confirmedAt: '2026-11-21T00:00:00Z', isDemo: true },
    { id: 'V1', name: 'Agent 开发岗定制版', jobId: 'J1', lang: 'zh', template: 'single-column', factRefs: ['F4', 'F1', 'F5'].map(id => ({ factId: id, revision: 1 })), contentSnapshot: frozen(['F5', 'F4', 'F1']), personSnapshot: { ...person }, confirmedAt: '2026-11-21T00:00:00Z', isDemo: true },
  ]
  const applications: Application[] = [
    { id: 'A1', jobId: 'J1', resumeVersionId: 'V1', submissionState: 'SELF_REPORTED', progressStage: 'INTERVIEW', stageSource: 'EVENT', submittedAt: '2026-11-18', history: [{ at: '2026-11-18T00:00:00Z', from: 'TO_APPLY', to: 'APPLIED', source: 'MANUAL', note: '演示：自报已投' }, { at: '2026-11-21T00:00:00Z', from: 'APPLIED', to: 'INTERVIEW', source: 'EVENT', note: '演示：确认面试通知' }], isDemo: true },
    { id: 'A2', jobId: 'J2', resumeVersionId: 'V0', submissionState: 'SELF_REPORTED', progressStage: 'WAITING', stageSource: 'MANUAL', submittedAt: '2026-11-19', history: [{ at: '2026-11-19T00:00:00Z', from: 'TO_APPLY', to: 'APPLIED', source: 'MANUAL', note: '演示：自报已投' }, { at: '2026-11-20T00:00:00Z', from: 'APPLIED', to: 'WAITING', source: 'MANUAL' }], isDemo: true },
    {
      id: 'DA1', jobId: 'J1', resumeVersionId: 'V1', submissionState: 'SELF_REPORTED', progressStage: 'INTERVIEW', stageSource: 'EVENT',
      submittedAt: baseDate,
      history: [
        { at: anchorIso, from: 'TO_APPLY', to: 'APPLIED', source: 'MANUAL', note: '演示：自报已投' },
        { at: anchorIso, from: 'APPLIED', to: 'INTERVIEW', source: 'EVENT', note: '演示：按相对日期生成面试' },
      ],
      isDemo: true,
    },
  ]
  const events: RecruitmentEvent[] = [
    {
      id: 'E1', applicationId: 'A1', messageId: null, type: 'INTERVIEW', title: 'Agent 开发工程师 · 面试',
      startUtc: '2026-11-26T07:00:00.000Z', timezone: 'Asia/Hong_Kong', rawTimeText: '2026-11-26 15:00 HKT',
      rawText: '面试 2026-11-26 15:00 HKT（演示通知）', status: 'CONFIRMED',
      history: [{ at: '2026-11-21T00:00:00Z', action: 'CREATED', detail: '演示种子' }], isDemo: true,
    },
    {
      id: 'E2', applicationId: 'A2', messageId: null, type: 'WRITTEN_TEST', title: '商业分析师 · 笔试',
      startUtc: '2026-11-30T02:00:00.000Z', endUtc: '2026-11-30T04:00:00.000Z', timezone: 'Asia/Shanghai', rawTimeText: '2026-11-30 10:00 CST',
      rawText: '笔试 2026-11-30 10:00 CST（演示通知）', status: 'CONFIRMED',
      history: [{ at: '2026-11-21T00:00:00Z', action: 'CREATED', detail: '演示种子' }], isDemo: true,
    },
    {
      id: 'E3', applicationId: 'A1', messageId: null, type: 'ASSESSMENT', title: 'Agent 开发工程师 · 在线测评',
      startUtc: '2026-12-01T02:00:00.000Z', timezone: 'Asia/Hong_Kong', rawTimeText: '2026-12-01 10:00 HKT',
      rawText: '在线测评 2026-12-01 10:00 HKT（演示通知）', status: 'CONFIRMED',
      history: [{ at: '2026-11-21T00:00:00Z', action: 'CREATED', detail: '演示种子' }], isDemo: true,
    },
    {
      id: 'E4', applicationId: 'A2', messageId: null, type: 'INTERVIEW', title: '商业分析师 · 面试',
      startUtc: '2026-11-27T07:00:00.000Z', timezone: 'Asia/Hong_Kong', rawTimeText: '2026-11-27 15:00 HKT',
      rawText: '面试 2026-11-27 15:00 HKT（演示通知）', status: 'CONFIRMED',
      history: [{ at: '2026-11-22T00:00:00Z', action: 'CREATED', detail: '演示种子' }], isDemo: true,
    },
    {
      id: 'DE1', applicationId: 'DA1', messageId: null, type: 'INTERVIEW', title: 'Agent 开发工程师 · 面试',
      startUtc: hktToUtc(interviewDate, 15, 0), timezone: 'Asia/Hong_Kong', rawTimeText: `${interviewDate} 15:00 HKT`,
      rawText: `面试 ${interviewDate} 15:00 HKT（演示通知）`, status: 'CONFIRMED',
      history: [{ at: anchorIso, action: 'CREATED', detail: '公开演示：按香港当地日期生成' }], isDemo: true,
    },
    {
      id: 'DE2', applicationId: 'DA1', messageId: null, type: 'ASSESSMENT', title: 'Agent 开发工程师 · 在线测评',
      startUtc: hktToUtc(assessmentDate, 14, 30), timezone: 'Asia/Hong_Kong', rawTimeText: `${assessmentDate} 14:30 HKT`,
      rawText: `在线测评 ${assessmentDate} 14:30 HKT（演示通知）`, status: 'CONFIRMED',
      history: [{ at: anchorIso, action: 'CREATED', detail: '公开演示：按香港当地日期生成' }], isDemo: true,
    },
  ]
  return {
    version: 1,
    person,
    facts, jobs, versions, applications, events, demoSeeded: true,
  }
}

export function emptyState(): AppState {
  return {
    version: 1,
    person: { name: '', email: '', phone: '', school: '', degree: '', expectedGraduation: '', jobIntention: '' },
    facts: [], jobs: [], versions: [], applications: [], events: [], demoSeeded: false,
  }
}