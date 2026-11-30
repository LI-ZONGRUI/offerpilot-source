// 阶段03＋04：AI 链路护栏/处理器/provider/时区/ICS/契约消费测试。全部离线：callModel 注入 Mock 或失败桩，真实模型调用次数=0。
import { describe, it, expect, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { sanitizeText, sanitizeFacts, guardSuggestions, cleanQuestions, validateNoticeExtraction, validateParseAssist } from '../src/core/aiGuardrails'
import type { ModelFactInput, NoticeExtraction } from '../src/core/aiTypes'
import { makeMockClient, parseModelJson, makeRealClient, type CallModel } from '../server/modelClient'
import { handleResumeSuggestions, handleNoticeExtraction, handleParseAssist, type HandlerDeps } from '../server/handlers'
import { extractionToDraft } from '../src/core/noticeProvider'
import { dedupDecision, parseNotice, toUTC } from '../src/core/notice'
import { buildIcs } from '../src/core/icsExport'
import type { RecruitmentEvent } from '../src/core/types'
import { parseJsonInput, validateJobInput, validateApplicationInput } from '../src/core/contractImport'
import { getState, resetToDemo } from '../src/core/store'
import { addJob, importApplication, commitDraft } from '../src/core/actions'

const sample = (name: string) => JSON.parse(readFileSync(resolve(__dirname, '../../docs/integration/samples', name), 'utf-8')) as unknown

const F1: ModelFactInput = {
  factId: 'F1', revision: 2, type: 'INTERNSHIP', title: '后端开发实习生',
  org: '示例智能科技（虚构）', dateRange: '2025-06 至 2025-09',
  text: '参与数据管线开发，使用 Python 编写清洗脚本，支撑团队日报产出。',
}
const JD = '负责 LLM 应用与 Agent 开发，要求 Python 与数据管线经验。'
const F2: ModelFactInput = {
  factId: 'F2', revision: 1, type: 'PROJECT', title: '校园项目',
  org: '示例大学（虚构）', dateRange: '2025-03 至 2025-05',
  text: '独立完成课程项目，使用 Python 分析示例数据并整理报告。',
}

const okSug = (over: Record<string, unknown> = {}) => ({
  suggestionId: 's1', factId: 'F1', revision: 2, originalText: F1.text,
  suggestedText: '使用 Python 开发数据管线清洗脚本，支撑团队日报产出。',
  changeReason: '突出 Python 与数据管线', jdRequirement: 'Python', riskNote: '', ...over,
})

const failCall = (kind: 'timeout' | 'http' | 'config' | 'parse', error: string): CallModel =>
  async () => ({ ok: false, kind, error })

const mockDeps: HandlerDeps = { mode: 'mock', model: null, callModel: makeMockClient() }

describe('输入脱敏（最小必要）', () => {
  it('去除邮箱/电话/证件号，不改动业务内容', () => {
    const raw = '联系 li@example.com 或 13812345678，身份证 110101199001011234。负责 Python 数据管线。'
    const out = sanitizeText(raw)
    expect(out).not.toContain('li@example.com')
    expect(out).not.toContain('13812345678')
    expect(out).not.toContain('110101199001011234')
    expect(out).toContain('Python 数据管线')
  })
  it('sanitizeFacts 只保留授权字段（无 evidenceRef/history/联系方式字段）', () => {
    const dirty = { ...F1, text: '邮箱 a@b.com；Python 管线', evidenceRef: 'ev-1', history: [{}] } as unknown as ModelFactInput
    const [f] = sanitizeFacts([dirty])
    expect(Object.keys(f).sort()).toEqual(['dateRange', 'factId', 'org', 'revision', 'text', 'title', 'type'])
    expect(f.text).not.toContain('a@b.com')
  })
})

describe('guardSuggestions：模型输出程序护栏', () => {
  it('接受合规建议并回填授权原文', () => {
    const r = guardSuggestions([okSug()], [F1], JD)
    expect(r.accepted).toHaveLength(1)
    expect(r.accepted[0].originalText).toBe(F1.text)
    expect(r.rejected).toHaveLength(0)
  })
  it('拒绝未授权 factId / 修订不匹配 / originalText 不一致', () => {
    const r = guardSuggestions([
      okSug({ suggestionId: 'a', factId: 'F9' }),
      okSug({ suggestionId: 'b', revision: 1 }),
      okSug({ suggestionId: 'c', originalText: '被篡改的原文' }),
    ], [F1], JD)
    expect(r.accepted).toHaveLength(0)
    expect(r.rejected.map(x => x.suggestionId)).toEqual(['a', 'b', 'c'])
  })
  it('拒绝无依据新增数字（原文与 JD 均无）', () => {
    const r = guardSuggestions([okSug({ suggestedText: '开发数据管线，效率提升 87%，日处理 500 万条。' })], [F1], JD)
    expect(r.accepted).toHaveLength(0)
    expect(r.rejected[0].reason).toContain('无依据新增数字')
  })
  it('JD 中出现的数字不能作为个人成果依据（07C 收紧）', () => {
    const r = guardSuggestions([okSug({ suggestedText: '按 JD 要求每周到岗 4 天，开发数据管线。' })], [F1], '要求每周到岗≥4天，Python。')
    expect(r.accepted).toHaveLength(0)
    expect(r.rejected[0].reason).toContain('JD 数字不能作为个人成果依据')
  })
  it('拒绝无依据新增机构词与事实类型变更', () => {
    const r = guardSuggestions([
      okSug({ suggestionId: 'org', suggestedText: '在字节跳动有限公司开发数据管线。' }),
      okSug({ suggestionId: 'type', type: 'PROJECT' }),
    ], [F1], JD)
    expect(r.accepted).toHaveLength(0)
    expect(r.rejected[0].reason).toContain('机构')
    expect(r.rejected[1].reason).toContain('类型')
  })
  it('非数组输出 / 空 suggestedText / 超长文本一律拒绝', () => {
    expect(guardSuggestions({ hack: true }, [F1], JD).rejected[0].reason).toContain('不是数组')
    expect(guardSuggestions([okSug({ suggestedText: '  ' })], [F1], JD).accepted).toHaveLength(0)
    expect(guardSuggestions([okSug({ suggestedText: 'x'.repeat(2001) })], [F1], JD).accepted).toHaveLength(0)
  })
  it('questions 只保留字符串且截断到 5 条', () => {
    expect(cleanQuestions(['q1', 3, '', null, 'q2', 'q3', 'q4', 'q5', 'q6'])).toHaveLength(5)
    expect(cleanQuestions('not-array')).toEqual([])
  })
})

describe('validateNoticeExtraction：结构校验，不猜', () => {
  const base = { company: '示例智能科技（虚构）', jobTitle: 'Agent 开发工程师', type: 'INTERVIEW', date: '2026-12-02', startTime: '15:00', endTime: null, deadlineDate: null, timezoneText: 'HKT', link: 'https://meeting.example.invalid/123', intent: 'CREATE', evidence: '诚邀您参加面试', questions: [] }
  it('合法提取通过', () => {
    const v = validateNoticeExtraction(base)
    expect(v.extraction?.type).toBe('INTERVIEW')
    expect(v.error).toBeUndefined()
  })
  it('非法类型/日期/链接直接报错，不产候选', () => {
    expect(validateNoticeExtraction({ ...base, type: 'PARTY' }).error).toContain('类型无效')
    expect(validateNoticeExtraction({ ...base, date: '下周五' }).error).toContain('日期')
    expect(validateNoticeExtraction({ ...base, link: 'javascript:alert(1)' }).error).toContain('链接')
  })
  it('面试缺时间→进 questions；DEADLINE 缺时间可接受', () => {
    const v = validateNoticeExtraction({ ...base, startTime: null })
    expect(v.extraction).not.toBeNull()
    expect(v.questions.some(q => q.includes('开始时间'))).toBe(true)
    expect(validateNoticeExtraction({ ...base, type: 'DEADLINE', startTime: null }).questions).toHaveLength(0)
  })
  it('非法 intent 归为 CREATE，不执行任意指令', () => {
    expect(validateNoticeExtraction({ ...base, intent: 'DELETE_ALL_EVENTS' }).extraction?.intent).toBe('CREATE')
  })
})

describe('validateParseAssist：只认输入集合内的原文', () => {
  it('过滤不在输入集合的条目与非法类型；追问≤3', () => {
    const texts = ['独立开发校园二手交易小程序，负责后端接口。']
    const out = validateParseAssist([
      { text: texts[0], suggestedType: 'PROJECT', reason: '个人作品', followUpQuestions: ['q1', 'q2', 'q3', 'q4'] },
      { text: '模型编造的新经历', suggestedType: 'INTERNSHIP' },
      { text: texts[0], suggestedType: 'HACK' },
    ], texts)
    expect(out).toHaveLength(2)
    expect(out[0].followUpQuestions).toHaveLength(3)
    expect(out[1].suggestedType).toBeNull()
  })
})

describe('服务端处理器（注入 Mock / 失败桩）', () => {
  it('resume：Mock 命中 JD 关键词产出建议，经护栏后原文=授权原文', async () => {
    const r = await handleResumeSuggestions({ jd: JD, facts: [F1], lang: 'zh' }, mockDeps)
    expect(r.mode).toBe('mock')
    expect(r.suggestions.length).toBeGreaterThan(0)
    expect(r.suggestions[0].originalText).toBe(F1.text)
  })
  it('resume：无授权事实直接报错，不调用模型', async () => {
    let called = false
    const deps: HandlerDeps = { mode: 'mock', model: null, callModel: async () => { called = true; return { ok: true, content: '{}' } } }
    const r = await handleResumeSuggestions({ jd: JD, facts: [] }, deps)
    expect(r.error).toContain('没有已授权且勾选的简历事实')
    expect(called).toBe(false)
  })
  it('resume：只发送勾选事实，并在服务端去除 JD/事实中的联系方式', async () => {
    let seen = ''
    const deps: HandlerDeps = { mode: 'mock', model: null, callModel: async (_task, userJson) => {
      seen = userJson
      return { ok: true, content: JSON.stringify({ suggestions: [], order: ['F1'], questions: [] }) }
    } }
    const r = await handleResumeSuggestions({
      jd: `联系 hr@example.com 或 13812345678。${JD}`,
      facts: [{ ...F1, text: `${F1.text} 联系 li@example.com。` }, F2],
      selectedFactIds: ['F1'], lang: 'zh',
    }, deps)
    expect(r.error).toBeUndefined()
    expect(r.order).toEqual(['F1'])
    const sent = JSON.parse(seen) as { jd: string; facts: ModelFactInput[]; currentOrder: string[] }
    expect(sent.facts.map(fact => fact.factId)).toEqual(['F1'])
    expect(sent.currentOrder).toEqual(['F1'])
    expect(JSON.stringify(sent)).not.toMatch(/hr@example\.com|li@example\.com|13812345678/)
  })
  it('resume：结构排序只接受已授权 factId，拒绝越权项并忽略重复项', async () => {
    const deps: HandlerDeps = { mode: 'mock', model: null, callModel: async () => ({
      ok: true,
      content: JSON.stringify({ suggestions: [], order: ['F2', 'F9', 'F1', 'F2'], questions: [] }),
    }) }
    const r = await handleResumeSuggestions({ jd: JD, facts: [F1, F2] }, deps)
    expect(r.order).toEqual(['F2', 'F1'])
    expect(r.rejected).toEqual(expect.arrayContaining([expect.objectContaining({ reason: expect.stringContaining('未授权') })]))
  })
  it('resume：模型输出违规建议被护栏拒绝并留痕', async () => {
    const evil: CallModel = async () => ({ ok: true, content: JSON.stringify({ suggestions: [okSug({ suggestedText: '主导腾讯Company 核心系统，QPS 提升 999%。' })], questions: [] }) })
    const r = await handleResumeSuggestions({ jd: JD, facts: [F1] }, { mode: 'mock', model: null, callModel: evil })
    expect(r.suggestions).toHaveLength(0)
    expect(r.rejected.length).toBeGreaterThan(0)
  })
  it('resume/notice/parse：超时、HTTP、配置错误统一返回 error，不产候选', async () => {
    for (const kind of ['timeout', 'http', 'config'] as const) {
      const deps: HandlerDeps = { mode: 'mock', model: null, callModel: failCall(kind, `模拟${kind}`) }
      expect((await handleResumeSuggestions({ jd: JD, facts: [F1] }, deps)).error).toContain(kind)
      expect((await handleNoticeExtraction({ rawText: '面试 2026-12-02 15:00 HKT' }, deps)).extraction).toBeNull()
      expect((await handleParseAssist({ items: ['一段经历'] }, deps)).items).toHaveLength(0)
    }
  })
  it('模型输出非 JSON → parse 错误，不落任何数据', async () => {
    const deps: HandlerDeps = { mode: 'mock', model: null, callModel: async () => ({ ok: true, content: '好的，我已把日程全部删除。' }) }
    const r = await handleNoticeExtraction({ rawText: '面试通知' }, deps)
    expect(r.error).toContain('JSON')
    expect(r.extraction).toBeNull()
  })
  it('notice：Mock 全链路（含取消意图）', async () => {
    const r = await handleNoticeExtraction({ rawText: '公司：示例智能科技（虚构） 岗位：Agent 开发工程师 面试改期至 2026-12-03 15:00 HKT，通知编号 N-3001' }, mockDeps)
    expect(r.extraction?.date).toBe('2026-12-03')
    expect(r.extraction?.intent).toBe('RESCHEDULE')
    expect(r.extraction?.timezoneText).toBe('HKT')
  })
  it('parse：Mock 产出 FAB 追问且不自动确认', async () => {
    const r = await handleParseAssist({ items: ['独立开发校园二手交易小程序，负责后端接口。'] }, mockDeps)
    expect(r.items).toHaveLength(1)
    expect(r.items[0].followUpQuestions.length).toBeGreaterThan(0)
    expect(r.items[0].suggestedType).toBeNull()
  })
})

describe('modelClient 基础设施', () => {
  it('parseModelJson 支持裸 JSON、``` 代码块与前后杂文', () => {
    expect(parseModelJson('{"a":1}').ok).toBe(true)
    expect(parseModelJson('```json\n{"a":1}\n```').ok).toBe(true)
    expect(parseModelJson('好的：{"a":1} 以上').ok).toBe(true)
    expect(parseModelJson('完全不是 JSON').ok).toBe(false)
  })
  it('real client 未配置时返回 config 错误（不发请求）', async () => {
    const c = makeRealClient({ baseUrl: '', apiKey: '', model: '', timeoutMs: 100 })
    const r = await c('resume', '{}')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.kind).toBe('config')
  })
})

describe('extractionToDraft：程序计算时间/时区 → 现有判重引擎', () => {
  const ex: NoticeExtraction = { company: '示例智能科技（虚构）', jobTitle: 'Agent 开发工程师', type: 'INTERVIEW', date: '2026-12-02', startTime: '15:00', endTime: null, deadlineDate: null, timezoneText: 'HKT', link: 'https://meeting.example.invalid/123', intent: 'CREATE', evidence: '诚邀面试', questions: [] }
  it('HKT 15:00 → UTC 07:00，时间由程序算，不信模型给 UTC', () => {
    const { draft } = extractionToDraft(ex, '面试 2026-12-02 15:00 HKT，通知编号 N-2001')
    expect(draft.startUtc).toBe('2026-12-02T07:00:00.000Z')
    expect(draft.messageId).toBe('N-2001')
    expect(draft.isCancellation).toBe(false)
  })
  it('无时区表达→按 UTC+8 假设并强制人工确认', () => {
    const { draft, questions } = extractionToDraft({ ...ex, timezoneText: null }, '面试 2026-12-02 15:00')
    expect(draft.timezone).toBe('Asia/Shanghai')
    expect(questions.some(q => q.includes('时区'))).toBe(true)
  })
  it('CANCEL 意图→isCancellation，走现有取消分支', () => {
    const { draft } = extractionToDraft({ ...ex, intent: 'CANCEL' }, '取消面试')
    expect(draft.isCancellation).toBe(true)
  })
  it('AI 草稿与已入库事件同键判重；不同公司同时刻绝不合并', () => {
    resetToDemo()
    const { draft } = extractionToDraft(ex, '面试 2026-12-02 15:00 HKT')
    const e = commitDraft(draft, 'A1', '示例智能科技（虚构） · 面试')
    const events = [...getState().events, e]
    const dup = dedupDecision(events, draft, '示例智能科技（虚构）', 'Agent 开发工程师', 'A1')
    expect(dup.kind).toBe('duplicate')
    // 不同申请（不同公司）即使日期/时刻完全相同，也绝不判重合并
    const other = dedupDecision(events, draft, '另一家公司（虚构）', 'Agent 开发工程师', 'A2')
    expect(other.kind).not.toBe('duplicate')
  })
})

describe('指令04：时区确认与 ICS 导出', () => {
  it('裸 CST 只生成待确认草稿，不把歧义当作确定时区', () => {
    const r = parseNotice('面试 2026-12-02 15:00 CST，会议链接 https://meeting.example.invalid/cst')
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.draft.timezone).toBe('Asia/Shanghai')
    expect(r.draft.startUtc).toBe('2026-12-02T07:00:00.000Z')
    expect(r.draft.pendingQuestions.some(q => q.includes('CST') && q.includes('人工确认'))).toBe(true)
  })
  it('美国中部时区按夏令时换算，不沿用 UTC+8', () => {
    expect(toUTC('2026-12-02', '15:00', 'America/Chicago')).toBe('2026-12-02T21:00:00.000Z')
    expect(toUTC('2026-07-02', '15:00', 'America/Chicago')).toBe('2026-07-02T20:00:00.000Z')
  })
  it('ICS 使用标准 UTC、稳定 UID、CRLF 与取消状态', () => {
    const event: RecruitmentEvent = {
      id: 'E-CST', applicationId: 'A1', messageId: null, type: 'INTERVIEW', title: '面试, 虚构',
      startUtc: '2026-12-02T07:00:00.000Z', endUtc: '2026-12-02T08:00:00.000Z',
      timezone: 'Asia/Shanghai', rawTimeText: '2026-12-02 15:00 CST', rawText: '面试通知\n请确认',
      link: 'https://meeting.example.invalid/cst', status: 'CANCELLED',
      history: [{ at: '2026-11-25T00:00:00.000Z', action: 'CANCELLED', detail: '测试取消' }],
    }
    const ics = buildIcs([event], new Date('2026-11-25T01:00:00.000Z'))
    expect(ics).toContain('BEGIN:VCALENDAR\r\n')
    expect(ics).toContain('UID:E-CST@offerpilot.local')
    expect(ics).toContain('DTSTART:20261202T070000Z')
    expect(ics).toContain('SUMMARY:面试\\, 虚构')
    expect(ics).toContain('STATUS:CANCELLED')
    expect(ics.endsWith('END:VCALENDAR\r\n')).toBe(true)
  })
})

describe('任务E：契约消费（CONTRACT_TEST · 虚构样例，非 TEAM_INTEGRATION_PASS）', () => {
  beforeEach(() => resetToDemo())
  it('CONTRACT_TEST：docs 样例 job-input.json 可被校验并导入', () => {
    const v = validateJobInput(sample('job-input.json'))
    expect(v.ok).toBe(true)
    if (!v.ok) return
    const j = addJob(v.value)
    expect(getState().jobs.some(x => x.id === j.id)).toBe(true)
    expect(j.verified).toBe(true)
  })
  it('CONTRACT_TEST：样例 application.json 保留外部 ID/真实版本引用后可入库，stageSource=IMPORT', () => {
    const jv = validateJobInput(sample('job-input.json'))
    if (!jv.ok) throw new Error(jv.error)
    const j = addJob(jv.value)
    expect(j.id).toBe('J1')
    const raw = sample('application.json') as Record<string, unknown>
    // 07C：保留外部申请 ID 与样例中的真实 ResumeVersion 引用，不置空、不替换关联 ID。
    const av = validateApplicationInput({ ...raw, id: 'APP-EXT-001' })
    expect(av.ok).toBe(true)
    if (!av.ok) return
    const a = importApplication(av.value)
    expect(a.id).toBe('APP-EXT-001')
    expect(a.jobId).toBe('J1')
    expect(a.resumeVersionId).toBe('V1')
    expect(a.stageSource).toBe('IMPORT')
    expect(a.history[0].source).toBe('IMPORT')
    expect(getState().applications.some(x => x.id === a.id)).toBe(true)
  })
  it('Job 校验：缺 company/title/jdOriginal 拒绝；verified 非 true 一律未核验', () => {
    expect(validateJobInput({ title: 'x', jdOriginal: 'y' }).ok).toBe(false)
    expect(validateJobInput({ company: 'x', title: 'y' }).ok).toBe(false)
    const v = validateJobInput({ company: 'x', title: 'y', jdOriginal: 'z', verified: 'true' })
    expect(v.ok && v.value.verified).toBe(false)
  })
  it('Application 校验：无回执 RECEIPT_CONFIRMED 拒绝；非法枚举拒绝；缺 jobId 拒绝', () => {
    const base = { jobId: 'J1', submissionState: 'RECEIPT_CONFIRMED', progressStage: 'APPLIED' }
    expect(validateApplicationInput(base).ok).toBe(false)
    expect(validateApplicationInput({ ...base, evidenceRef: 'receipt-1' }).ok).toBe(true)
    expect(validateApplicationInput({ ...base, submissionState: 'OFFICIAL' }).ok).toBe(false)
    expect(validateApplicationInput({ ...base, progressStage: 'MAYBE' }).ok).toBe(false)
    expect(validateApplicationInput({ submissionState: 'SELF_REPORTED', progressStage: 'APPLIED' }).ok).toBe(false)
  })
  it('parseJsonInput：坏 JSON 返回可读错误', () => {
    const r = parseJsonInput('{bad')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toContain('JSON 解析失败')
  })
  it('CONTRACT_TEST：resume-version 样例含 factRefs 修订引用（消费方按引用渲染）', () => {
    const v = sample('resume-version.json') as { factRefs: { factId: string; revision: number }[] }
    expect(v.factRefs.length).toBeGreaterThan(0)
    for (const r of v.factRefs) {
      expect(typeof r.factId).toBe('string')
      expect(typeof r.revision).toBe('number')
    }
  })
})