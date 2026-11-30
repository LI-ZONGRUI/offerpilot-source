// 07E 复审后批次 B：AI 草稿完整性、导入引用完整性、AI 脱敏边界、事实护栏。
import { describe, it, expect, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { buildSeed } from '../src/core/seed'
import { getState, setState } from '../src/core/store'
import {
  createApplication, importApplication, importVersion, removeDemoData,
} from '../src/core/actions'
import { validateApplicationInput, validateVersionInput } from '../src/core/contractImport'
import { extractionToDraft, draftHasBlocking, updateDraftTime } from '../src/core/noticeProvider'
import { effectiveText } from '../src/core/pdfExport'
import { guardSuggestions } from '../src/core/aiGuardrails'
import { handleNoticeExtraction, handleAgentPlan, type HandlerDeps } from '../server/handlers'
import type { NoticeExtraction, ModelFactInput } from '../src/core/aiTypes'
import type { Application, ResumeVersion } from '../src/core/types'

beforeEach(() => setState(() => buildSeed()))

const sample = (name: string) => JSON.parse(readFileSync(resolve(__dirname, '../../docs/integration/samples', name), 'utf-8')) as Record<string, unknown>

const ex = (over: Partial<NoticeExtraction> = {}): NoticeExtraction => ({
  company: '示例智能科技（虚构）', jobTitle: 'Agent 开发工程师', type: 'INTERVIEW',
  date: '2026-12-02', startTime: '15:00', endTime: null, deadlineDate: null,
  timezoneText: 'HKT', link: null, intent: 'CREATE', evidence: '', questions: [], ...over,
})

describe('B1 AI 草稿：真实消息 UID 与缺时间阻塞', () => {
  it('原文含 Message-ID：草稿保留真实 messageUid', () => {
    const raw = '面试 2026-12-02 15:00 HKT\nMessage-ID: <b1-uid@example.invalid>'
    expect(extractionToDraft(ex(), raw).draft.messageUid).toBe('b1-uid@example.invalid')
  })

  it('普通面试缺开始时间：不生成 23:59 可确认草稿，补齐后重算并解除阻塞', () => {
    const { draft } = extractionToDraft(ex({ startTime: null }), '面试 2026-12-02 HKT')
    expect(draft.time).toBe('')
    expect(draft.startUtc).toBe('')
    expect(draftHasBlocking(draft)).toBe(true)
    const fixed = updateDraftTime(draft, { time: '09:30' })
    expect(fixed.startUtc).toBe('2026-12-02T01:30:00.000Z')
    expect(fixed.rawTimeText).toContain('09:30')
    expect(draftHasBlocking(fixed)).toBe(false)
  })

  it('截止事件缺开始时间：暂按 23:59 但阻塞确认，补齐后 deadlineUtc 同步', () => {
    const { draft } = extractionToDraft(ex({ type: 'DEADLINE', startTime: null }), '材料提交截止 2026-12-02 HKT')
    expect(draft.time).toBe('23:59')
    expect(draft.deadlineUtc).toBe(draft.startUtc)
    expect(draftHasBlocking(draft)).toBe(true)
    const fixed = updateDraftTime(draft, { time: '18:00' })
    expect(fixed.startUtc).toBe('2026-12-02T10:00:00.000Z')
    expect(fixed.deadlineUtc).toBe(fixed.startUtc)
    expect(draftHasBlocking(fixed)).toBe(false)
  })
})

describe('B2 导入与引用完整性', () => {
  it('幽灵岗位：创建与导入申请均拒绝', () => {
    expect(() => createApplication('JOB-NOT-EXIST', null)).toThrow('不存在')
    const raw = sample('application.json')
    const av = validateApplicationInput({ ...raw, id: 'APP-GHOST', jobId: 'JOB-NOT-EXIST', isDemo: true })
    if (!av.ok) throw new Error(av.error)
    expect(() => importApplication(av.value)).toThrow('不存在')
  })

  it('jobId=null 母版可导入；非空岗位必须存在且 isDemo 身份一致', () => {
    const master = validateVersionInput({ ...sample('resume-version.json'), id: 'V-MASTER', jobId: null, isDemo: false })
    if (!master.ok) throw new Error(master.error)
    expect(importVersion(master.value).jobId).toBeNull()
    expect(() => importVersion({ ...master.value, id: 'V-BAD-JOB', jobId: 'JOB-NOT-EXIST' })).toThrow('不存在')
    expect(() => importVersion({ ...master.value, id: 'V-DEMO-MIX', jobId: 'J1' })).toThrow('isDemo 身份不一致')
  })

  it('factRefs 与快照必须按 factId+revision 一一对应', () => {
    const base = sample('resume-version.json') as Record<string, unknown>
    const refs = base.factRefs as { factId: string; revision: number }[]
    const snap = base.contentSnapshot as { factId: string; revision: number }[]
    expect(validateVersionInput({ ...base, factRefs: refs.slice(1) }).ok).toBe(false)
    expect(validateVersionInput({ ...base, contentSnapshot: snap.slice(1) }).ok).toBe(false)
    expect(validateVersionInput({ ...base, factRefs: [...refs.slice(1), { ...refs[0], revision: 2 }] }).ok).toBe(false)
  })

  it('畸形 reviewedContent / personSnapshot 拒绝，合法审核内容可导入并优先渲染', () => {
    const base = sample('resume-version.json') as Record<string, unknown>
    const first = (base.contentSnapshot as { factId: string; revision: number; text: string }[])[0]
    const reviewed = { factId: first.factId, revision: first.revision, originalText: first.text, finalText: '审核后表达', changeReason: '测试', decision: 'EDITED' as const }
    const good = validateVersionInput({ ...base, id: 'V-REVIEWED', reviewedContent: [reviewed], isDemo: true })
    if (!good.ok) throw new Error(good.error)
    const v = importVersion(good.value)
    expect(effectiveText(v, first.factId, first.text)).toBe('审核后表达')

    expect(validateVersionInput({ ...base, reviewedContent: [{ ...reviewed, finalText: '' }] }).ok).toBe(false)
    expect(validateVersionInput({ ...base, reviewedContent: [{ ...reviewed, revision: reviewed.revision + 1 }] }).ok).toBe(false)
    expect(validateVersionInput({ ...base, personSnapshot: { name: '缺字段' } }).ok).toBe(false)
  })

  it('畸形旧数据进入 effectiveText 时回退原文，不返回 undefined', () => {
    const base = getState().versions.find(v => v.id === 'V1')!
    const factId = base.contentSnapshot[0].factId
    const malformed = { ...base, reviewedContent: [{ factId, revision: 1, decision: 'EDITED', finalText: undefined }] } as unknown as ResumeVersion
    expect(effectiveText(malformed, factId, '原文')).toBe('原文')
  })

  it('演示数据删除遇到正式引用时整体中止且数据不变', () => {
    const before = getState()
    const formal: Application = {
      id: 'A-FORMAL-ON-DEMO', jobId: 'J1', resumeVersionId: null, submissionState: 'SELF_REPORTED',
      progressStage: 'APPLIED', stageSource: 'IMPORT', history: [], isDemo: false,
    }
    setState(s => ({ ...s, applications: [...s.applications, formal] }))
    const beforeRaw = JSON.stringify(getState())
    expect(() => removeDemoData()).toThrow('整体中止删除')
    expect(JSON.stringify(getState())).toBe(beforeRaw)
    expect(before.jobs.some(j => j.id === 'J1')).toBe(true)
  })

  it('正式版本引用演示事实快照时同样中止删除', () => {
    const demoFact = getState().facts.find(f => f.isDemo)!
    const v: ResumeVersion = {
      id: 'V-FORMAL-ON-DEMO', name: '正式引用演示', jobId: null, lang: 'zh', template: 'single-column',
      factRefs: [{ factId: demoFact.id, revision: demoFact.revision }],
      contentSnapshot: [{ factId: demoFact.id, revision: demoFact.revision, type: demoFact.type, title: demoFact.title, org: demoFact.org, dateRange: demoFact.dateRange, text: demoFact.text }],
      confirmedAt: '2026-11-27T00:00:00Z', isDemo: false,
    }
    setState(s => ({ ...s, versions: [...s.versions, v] }))
    expect(() => removeDemoData()).toThrow('演示事实快照')
  })
})

describe('B3 AI 载荷脱敏与上下文白名单', () => {
  it('通知模型载荷去除邮箱/手机号/证件号，调用方原文不被修改', async () => {
    const raw = '联系 demo@example.invalid 或 13800138000，证件 110101199001011234。面试 2026-12-02 15:00 HKT\nMessage-ID: <b3@example.invalid>'
    let payload = ''
    const deps: HandlerDeps = {
      mode: 'mock', model: null,
      callModel: async (_task, userJson) => {
        payload = userJson
        return { ok: true, content: JSON.stringify({ type: 'INTERVIEW', date: '2026-12-02', startTime: '15:00', timezoneText: 'HKT', intent: 'CREATE', questions: [] }) }
      },
    }
    const r = await handleNoticeExtraction({ rawText: raw }, deps)
    expect(r.extraction?.date).toBe('2026-12-02')
    expect(payload).not.toContain('demo@example.invalid')
    expect(payload).not.toContain('13800138000')
    expect(payload).not.toContain('110101199001011234')
    expect(payload).toContain('[邮箱已脱敏]')
    expect(raw).toContain('demo@example.invalid')
  })

  it('Agent context 仅保留白名单字段，额外敏感字段不进入模型载荷', async () => {
    let payload = ''
    const deps: HandlerDeps = {
      mode: 'mock', model: null,
      callModel: async (_task, userJson) => {
        payload = userJson
        return { ok: true, content: JSON.stringify({ intent: 'QUERY', steps: [{ tool: 'list_upcoming_events', args: { days: 7 } }] }) }
      },
    }
    const context = {
      module: 'schedule', sub: 'list',
      jobs: [{ id: 'J1', company: '示例智能科技（虚构）', title: 'Agent 开发工程师', jdOriginal: '机密 JD', email: 'x@y.invalid' }],
      applications: [{ id: 'A1', jobId: 'J1', stage: 'INTERVIEW', versionId: 'V1', rawText: '通知原文', facts: ['F1'] }],
      versions: [{ id: 'V1', name: '版本', jobId: 'J1', contentSnapshot: [{ text: '事实正文' }] }],
      events: [{ id: 'E1', type: 'INTERVIEW', title: '面试', startUtc: '2026-12-02T07:00:00.000Z', status: 'CONFIRMED', rawText: '原文' }],
      email: 'leak@example.invalid', rawText: '敏感通知', facts: [{ text: '事实正文' }],
    }
    const r = await handleAgentPlan({ text: '看看近期面试', context, tools: [] }, deps)
    expect(r.plan?.steps[0].tool).toBe('list_upcoming_events')
    expect(payload).not.toContain('leak@example.invalid')
    expect(payload).not.toContain('敏感通知')
    expect(payload).not.toContain('事实正文')
    expect(payload).not.toContain('机密 JD')
    expect(payload).toContain('Agent 开发工程师')
    expect(payload).toContain('2026-12-02T07:00:00.000Z')
  })
})

describe('B4 数字与机构名护栏', () => {
  const fact: ModelFactInput = { factId: 'F1', revision: 1, type: 'INTERNSHIP', title: '数据实习', org: '某科技公司（虚构）', dateRange: '2025', text: '负责数据清洗，输出周报。' }
  const sug = (suggestedText: string, originalText = fact.text) => ({
    suggestionId: 's1', factId: 'F1', revision: 1, originalText, suggestedText,
    changeReason: '', jdRequirement: '', riskNote: '',
  })

  it('全角数字与中文数量词无依据时拒绝', () => {
    expect(guardSuggestions([sug('效率提升３０％')], [fact], '30%').accepted).toHaveLength(0)
    expect(guardSuggestions([sug('覆盖三成用户')], [fact], '').accepted).toHaveLength(0)
    expect(guardSuggestions([sug('产出提升两倍')], [fact], '').accepted).toHaveLength(0)
  })

  it('原文已有对应数字/数量表达时允许', () => {
    const f = { ...fact, text: '负责数据清洗，效率提升 30%，覆盖三成用户。' }
    const r = guardSuggestions([sug('效率提升３０％，覆盖三成用户', f.text)], [f], '要求提升 50%')
    expect(r.accepted).toHaveLength(1)
  })

  it('裸机构名无授权依据时拒绝，原文含该机构时允许', () => {
    expect(guardSuggestions([sug('在字节跳动负责数据清洗')], [fact], '字节跳动').accepted).toHaveLength(0)
    const f = { ...fact, text: '在字节跳动实习，负责数据清洗。' }
    expect(guardSuggestions([sug('在字节跳动负责数据清洗', f.text)], [f], '').accepted).toHaveLength(1)
  })
})