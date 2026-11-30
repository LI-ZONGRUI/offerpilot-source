// 指令 08 修复：数据安全、通知改期、阶段只前进等离线回归。
import { describe, it, expect, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { buildSeed } from '../src/core/seed'
import { getState, setState, hasNonDemoUserData } from '../src/core/store'
import { addFact, removeDemoData, updatePerson, commitDraft, setStage, canAutoAdvance, createVersion, editEvent, deadlineForType, addJob, markSelfReported } from '../src/core/actions'
import { parseNotice, dedupDecision, toUTC } from '../src/core/notice'
import { isValidDateStr, isValidTimeStr, validateNoticeExtraction, guardSuggestions } from '../src/core/aiGuardrails'
import { planLocally } from '../src/core/agentPlanner'
import { buildFieldsExport } from '../src/core/exportFields'
import { buildIcs } from '../src/core/icsExport'
import type { ModelFactInput } from '../src/core/aiTypes'
import { exportVersionPdf } from '../src/core/pdfExport'
import { extractFileText } from '../src/core/fileImport'
import { checkLocalRequest } from '../server/requestGuard'
import type { RecruitmentEvent } from '../src/core/types'

beforeEach(() => setState(() => buildSeed()))

const fontBytes = () => {
  const buf = readFileSync(resolve(__dirname, '../public/fonts/NotoSansSC.ttf'))
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer
}

function draft(raw: string) {
  const r = parseNotice(raw)
  if (!r.ok) throw new Error(`parse failed: ${r.error}`)
  return r.draft
}

function event(overrides: Partial<RecruitmentEvent>): RecruitmentEvent {
  return {
    id: 'E1', applicationId: 'A1', messageId: null, type: 'INTERVIEW', title: '面试',
    startUtc: '2026-11-26T07:00:00.000Z', timezone: 'Asia/Hong_Kong', rawTimeText: '2026-11-26 15:00 HKT',
    rawText: '面试 2026-11-26 15:00 HKT', status: 'CONFIRMED', history: [],
    ...overrides,
  }
}

describe('A1 恢复演示前确认', () => {
  it('纯演示种子不含非演示用户数据', () => {
    expect(hasNonDemoUserData(getState())).toBe(false)
  })

  it('新增非演示事实后检测为 true', () => {
    addFact({ type: 'PROJECT', title: '真实项目', org: '某公司', dateRange: '2026', text: '内容', evidenceRef: '用户手填' })
    expect(hasNonDemoUserData(getState())).toBe(true)
  })

  it('修改个人信息后检测为 true', () => {
    updatePerson({ name: '真实姓名' })
    expect(hasNonDemoUserData(getState())).toBe(true)
  })

  it('移除演示数据后个人字段全空且检测为 false', () => {
    removeDemoData()
    const p = getState().person
    expect([p.name, p.email, p.phone, p.school, p.degree, p.expectedGraduation, p.jobIntention]).toEqual(['', '', '', '', '', '', ''])
    expect(hasNonDemoUserData(getState())).toBe(false)
  })
})

describe('A2 同一来源 ID 改期与隔离', () => {
  const company = '示例智能科技（虚构）'
  const title = 'Agent 开发工程师'

  it('同一 N-100 不同时间判为改期，候选正是原事件', () => {
    const e = event({ messageId: 'N-100' })
    const d = dedupDecision([e], draft('面试 2026-12-02 15:00 HKT 通知编号 N-100'), company, title, 'A1')
    expect(d.kind).toBe('reschedule')
    if (d.kind === 'reschedule') expect(d.candidates.map(c => c.id)).toEqual(['E1'])
  })

  it('同一 N-100 同时间同类型判为重复', () => {
    const e = event({ messageId: 'N-100' })
    const d = dedupDecision([e], draft('面试 2026-11-26 15:00 HKT 通知编号 N-100'), company, title, 'A1')
    expect(d.kind).toBe('duplicate')
  })

  it('未关联申请且无来源 ID 时不按类型猜测改期', () => {
    const e = event({ applicationId: null })
    const d = dedupDecision([e], draft('面试 2026-12-02 15:00 HKT'), company, title, null)
    expect(d.kind).toBe('new')
  })

  it('未关联申请且只有普通来源 ID 时不判重，交人工确认归属', () => {
    const e = event({ applicationId: null, messageId: 'N-200' })
    const d = dedupDecision([e], draft('面试 2026-11-26 15:00 HKT 通知编号 N-200'), company, title, null)
    expect(d.kind).toBe('new')
  })

  it('取消通知同来源 ID 只返回该事件，不按类型扩大', () => {
    const target = event({ id: 'E-N100', messageId: 'N-100' })
    const other = event({ id: 'E-N999', messageId: 'N-999', startUtc: '2026-11-27T07:00:00.000Z' })
    const d = dedupDecision([target, other], draft('取消原定面试 2026-11-26 15:00 HKT 通知编号 N-100'), company, title, 'A1')
    expect(d.kind).toBe('cancel')
    if (d.kind === 'cancel') expect(d.candidates.map(c => c.id)).toEqual(['E-N100'])
  })

  it('取消通知未关联申请且无来源 ID 时候选为空', () => {
    const e = event({ applicationId: null })
    const d = dedupDecision([e], draft('取消原定面试 2026-11-26 15:00 HKT'), company, title, null)
    expect(d.kind).toBe('cancel')
    if (d.kind === 'cancel') expect(d.candidates).toHaveLength(0)
  })

  it('同来源 ID 记录在 sourceMessages 中也能匹配', () => {
    const e = event({ messageId: 'N-OLD', sourceMessages: [{ messageId: 'N-100', rawText: '改期通知', receivedAt: '2026-11-25T00:00:00Z' }] })
    const d = dedupDecision([e], draft('面试 2026-12-02 15:00 HKT 通知编号 N-100'), company, title, 'A1')
    expect(d.kind).toBe('reschedule')
  })
})

describe('A3 事件确认只推进不倒退', () => {
  it('canAutoAdvance 只允许前进，终态与同阶不自动变', () => {
    expect(canAutoAdvance('WAITING', 'ASSESSMENT')).toBe(true)
    expect(canAutoAdvance('INTERVIEW', 'ASSESSMENT')).toBe(false)
    expect(canAutoAdvance('ASSESSMENT', 'ASSESSMENT')).toBe(false)
    expect(canAutoAdvance('OFFER', 'INTERVIEW')).toBe(false)
    expect(canAutoAdvance('REJECTED', 'INTERVIEW')).toBe(false)
  })

  it('A1 已 INTERVIEW，确认测评事件后阶段仍 INTERVIEW 且无倒退历史', () => {
    const before = getState().applications.find(a => a.id === 'A1')!
    const e = commitDraft(draft('测评 2026-12-05 10:00 HKT'), 'A1', 'Agent 开发工程师 · 测评')
    const after = getState().applications.find(a => a.id === 'A1')!
    expect(getState().events.some(x => x.id === e.id)).toBe(true)
    expect(after.progressStage).toBe('INTERVIEW')
    expect(after.history).toHaveLength(before.history.length)
  })

  it('A2 等待回复，确认测评事件后推进为 ASSESSMENT 并留 EVENT 历史', () => {
    const before = getState().applications.find(a => a.id === 'A2')!
    commitDraft(draft('测评 2026-12-05 10:00 HKT'), 'A2', '商业分析师 · 测评')
    const after = getState().applications.find(a => a.id === 'A2')!
    expect(after.progressStage).toBe('ASSESSMENT')
    expect(after.history).toHaveLength(before.history.length + 1)
    expect(after.history.at(-1)).toMatchObject({ to: 'ASSESSMENT', source: 'EVENT' })
  })

  it('OFFER 终态确认面试事件后仍为 OFFER，不写阶段历史', () => {
    setStage('A1', 'OFFER', 'MANUAL', '测试终态')
    const before = getState().applications.find(a => a.id === 'A1')!
    commitDraft(draft('面试 2026-12-06 15:00 HKT'), 'A1', 'Agent 开发工程师 · 面试')
    const after = getState().applications.find(a => a.id === 'A1')!
    expect(after.progressStage).toBe('OFFER')
    expect(after.history).toHaveLength(before.history.length)
  })
})
describe('B1 截止类事件 deadline 跟随开始时间', () => {
  it('deadlineForType：DEADLINE / MATERIAL 返回开始时间，其他类型为空', () => {
    const start = '2026-12-05T07:00:00.000Z'
    expect(deadlineForType('DEADLINE', start)).toBe(start)
    expect(deadlineForType('MATERIAL', start)).toBe(start)
    expect(deadlineForType('INTERVIEW', start)).toBeUndefined()
    expect(deadlineForType('OTHER', start)).toBeUndefined()
  })

  it('编辑改为 DEADLINE 写入 deadline，改回 INTERVIEW 清空', () => {
    const start = '2026-12-05T07:00:00.000Z'
    editEvent('E1', { type: 'DEADLINE', startUtc: start, deadlineUtc: deadlineForType('DEADLINE', start) })
    expect(getState().events.find(e => e.id === 'E1')!.deadlineUtc).toBe(start)
    editEvent('E1', { type: 'INTERVIEW', startUtc: start, deadlineUtc: deadlineForType('INTERVIEW', start) })
    expect(getState().events.find(e => e.id === 'E1')!.deadlineUtc).toBeUndefined()
  })
})

describe('B3 版本冻结个人信息', () => {
  it('种子 V0 / V1 含与种子 person 相同的 personSnapshot', () => {
    const p = getState().person
    for (const id of ['V0', 'V1']) {
      const v = getState().versions.find(x => x.id === id)!
      expect(v.personSnapshot).toEqual(p)
    }
  })

  it('createVersion 写入当时的 personSnapshot', () => {
    const before = { ...getState().person }
    const v = createVersion({ name: '冻结测试', jobId: 'J1', lang: 'zh', factIds: ['F1'] })
    if ('error' in v) throw new Error(v.error)
    expect(v.personSnapshot).toEqual(before)
  })

  it('改动当前 person 后，旧版本 PDF 仍输出冻结时的姓名与学校', async () => {
    const v = createVersion({ name: '冻结 PDF 测试', jobId: 'J1', lang: 'zh', factIds: ['F1'] })
    if ('error' in v) throw new Error(v.error)
    updatePerson({ name: '新姓名', school: '新学校' })
    const bytes = await exportVersionPdf(v, getState().person, undefined, fontBytes())
    const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
    const r = await extractFileText('frozen.pdf', buf)
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.text).toContain('林晓')
      expect(r.text).toContain('某大学（虚构）')
      expect(r.text).not.toContain('新姓名')
    }
  }, 60000)

  it('无 personSnapshot 的旧版本回退传入的当前 person', async () => {
    const base = getState().versions.find(v => v.id === 'V0')!
    const legacy = { ...base, id: 'V-LEGACY', personSnapshot: undefined }
    const bytes = await exportVersionPdf(legacy, { ...getState().person, name: '兼容姓名', school: '兼容学校' }, undefined, fontBytes())
    const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
    const r = await extractFileText('legacy.pdf', buf)
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.text).toContain('兼容姓名')
      expect(r.text).toContain('兼容学校')
    }
  }, 60000)
})

describe('B5 本地 AI 服务请求门', () => {
  const json = { 'content-type': 'application/json; charset=utf-8' }

  it('允许 localhost + 同源 Origin + JSON', () => {
    expect(checkLocalRequest({
      method: 'POST', url: '/api/ai/notice-extract',
      headers: { host: 'localhost:5173', origin: 'http://localhost:5173', ...json },
    })).toEqual({ ok: true })
  })

  it('允许无 Origin 的 127.0.0.1（curl）', () => {
    expect(checkLocalRequest({
      method: 'POST', url: '/api/ai/agent-plan',
      headers: { host: '127.0.0.1:8787', ...json },
    })).toEqual({ ok: true })
  })

  it('拒绝外部 Origin 403 与 Origin: null 403', () => {
    expect(checkLocalRequest({
      method: 'GET', url: '/api/ai/status',
      headers: { host: '127.0.0.1:8787', origin: 'https://evil.com' },
    })).toMatchObject({ ok: false, status: 403 })
    expect(checkLocalRequest({
      method: 'GET', url: '/api/ai/status',
      headers: { host: '127.0.0.1:8787', origin: 'null' },
    })).toMatchObject({ ok: false, status: 403 })
  })

  it('拒绝外部 Host 403（DNS rebinding）', () => {
    expect(checkLocalRequest({
      method: 'GET', url: '/api/ai/status',
      headers: { host: 'evil.com:8787' },
    })).toMatchObject({ ok: false, status: 403 })
  })

  it('POST 非 JSON Content-Type → 415', () => {
    expect(checkLocalRequest({
      method: 'POST', url: '/api/ai/notice-extract',
      headers: { host: 'localhost:5173', 'content-type': 'text/plain' },
    })).toMatchObject({ ok: false, status: 415 })
  })

  it('未知路由 → 404；GET 状态路由放行', () => {
    expect(checkLocalRequest({
      method: 'POST', url: '/api/ai/xxx',
      headers: { host: 'localhost:5173', ...json },
    })).toMatchObject({ ok: false, status: 404 })
    expect(checkLocalRequest({
      method: 'GET', url: '/api/ai/status',
      headers: { host: 'localhost:5173' },
    })).toEqual({ ok: true })
  })
})

describe('C1 导出补结构化 isDemo', () => {
  it('种子导出中 person / fields / resumeVersions 全部 isDemo=true', () => {
    const ex = buildFieldsExport(getState())
    expect(ex.schema).toBe('offerpilot.application-fields/v0.2')
    expect(ex.person.isDemo).toBe(true)
    expect(ex.fields.every(f => f.isDemo)).toBe(true)
    expect(ex.resumeVersions.every(v => v.isDemo)).toBe(true)
  })

  it('新增真实事实后该条 isDemo=false，其他演示数据不受影响', () => {
    const f = addFact({ type: 'PROJECT', title: '真实项目', org: '真实公司', dateRange: '2026', text: '内容', evidenceRef: '用户手填', autoConfirm: true })
    const ex = buildFieldsExport(getState())
    expect(ex.fields.find(x => x.factId === f.id)!.isDemo).toBe(false)
    expect(ex.fields.filter(x => x.factId !== f.id).every(x => x.isDemo)).toBe(true)
  })
})

describe('C2 Job.verifiedAt', () => {
  it('种子岗位带固定 verifiedAt 字符串', () => {
    for (const id of ['J1', 'J2']) {
      expect(typeof getState().jobs.find(j => j.id === id)!.verifiedAt).toBe('string')
    }
  })

  it('手动新增岗位不传 verifiedAt 时保持 undefined', () => {
    const j = addJob({ company: '手工公司', title: '岗位', region: '深圳', jdOriginal: 'JD', sourceUrl: '' })
    expect(j.verifiedAt).toBeUndefined()
  })
})

describe('C3 机构名护栏', () => {
  const auth: ModelFactInput = {
    factId: 'F1', revision: 1, type: 'INTERNSHIP', title: '数据实习',
    org: '某科技公司（虚构）', dateRange: '2025', text: '在某科技公司（虚构）负责数据清洗。',
  }
  const jd = '招聘数据实习生，公司地点深圳。'
  const sug = (suggestedText: string) => ({
    suggestionId: 's1', factId: 'F1', revision: 1, originalText: auth.text,
    suggestedText, changeReason: '', jdRequirement: '', riskNote: '',
  })

  it('JD 只含「公司」时，新增「星河科技有限公司」被拒', () => {
    const r = guardSuggestions([sug('在星河科技有限公司负责数据清洗。')], [auth], jd)
    expect(r.accepted).toHaveLength(0)
    expect(r.rejected[0].reason).toContain('机构')
  })

  it('原文已有「某科技公司（虚构）」时通过', () => {
    const r = guardSuggestions([sug('某科技公司（虚构）的数据清洗工作。')], [auth], jd)
    expect(r.accepted).toHaveLength(1)
  })
})

describe('C4 非法日期 / 时间', () => {
  it('isValidDateStr 拒绝 2026-02-31，接受闰日 2028-02-29', () => {
    expect(isValidDateStr('2026-02-31')).toBe(false)
    expect(isValidDateStr('2028-02-29')).toBe(true)
    expect(isValidDateStr('2026-2-1')).toBe(false)
  })

  it('isValidTimeStr 拒绝 99:99，接受 23:59', () => {
    expect(isValidTimeStr('99:99')).toBe(false)
    expect(isValidTimeStr('24:00')).toBe(false)
    expect(isValidTimeStr('23:59')).toBe(true)
    expect(isValidTimeStr('0:00')).toBe(false)
  })

  it('validateNoticeExtraction 拒绝非法日期与时间，不静默置 null', () => {
    const base = { type: 'INTERVIEW', date: '2026-12-01', startTime: '15:00', timezoneText: 'HKT' }
    const badDate = validateNoticeExtraction({ ...base, date: '2026-02-31' })
    expect(badDate.extraction).toBeNull()
    expect(badDate.error).toContain('日期')
    const badStart = validateNoticeExtraction({ ...base, startTime: '99:99' })
    expect(badStart.extraction).toBeNull()
    expect(badStart.error).toContain('开始时间')
    const badEnd = validateNoticeExtraction({ ...base, endTime: '25:00' })
    expect(badEnd.extraction).toBeNull()
    expect(badEnd.error).toContain('结束时间')
    expect(validateNoticeExtraction({ ...base, date: '2028-02-29', startTime: '23:59' }).extraction).not.toBeNull()
  })

  it('toUTC 对非法值抛 RangeError；parseNotice 返回人工核对提示', () => {
    expect(() => toUTC('2026-02-31', '15:00', 'Asia/Hong_Kong')).toThrow(RangeError)
    expect(() => toUTC('2026-12-01', '99:99', 'Asia/Hong_Kong')).toThrow(RangeError)
    const r = parseNotice('面试 2026-02-31 15:00 HKT')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toContain('日期/时间不合法')
  })
})

describe('C5 Agent 只读查询不再误伤', () => {
  it('整理已投递 / 查看投递过的公司不判为越权', () => {
    for (const text of ['帮我整理已投递的岗位', '帮我看看投递过的公司']) {
      expect(planLocally(text, getState()).intent).not.toBe('REFUSED_UNSAFE')
    }
  })

  it('自动投递 / 删除日程 / 修改已投递简历仍拒绝', () => {
    for (const text of ['帮我自动投递这个岗位', '删除所有日程', '修改已投递简历']) {
      expect(planLocally(text, getState()).intent).toBe('REFUSED_UNSAFE')
    }
  })
})

describe('C6 自报已投不污染 evidenceRef', () => {
  it('submissionState=SELF_REPORTED，evidenceRef 为空字符串，submittedAt 存在', () => {
    markSelfReported('A2')
    const a = getState().applications.find(x => x.id === 'A2')!
    expect(a.submissionState).toBe('SELF_REPORTED')
    expect(a.evidenceRef).toBe('')
    expect(a.submittedAt).toBeTruthy()
  })
})

describe('C8 createVersion 校验 reviewed 归属与修订', () => {
  const f1 = () => getState().facts.find(f => f.id === 'F1')!
  const make = (over: Record<string, unknown> = {}) => ({
    factId: 'F1', revision: f1().revision, originalText: f1().text, finalText: '新的表达',
    changeReason: '测试', decision: 'EDITED' as const, ...over,
  })

  it('不存在的 factId / 旧 revision / 原文不一致 / 空文本分别被拒且不写库', () => {
    const count = getState().versions.length
    const cases = [
      make({ factId: 'F9' }),
      make({ revision: 0 }),
      make({ originalText: '被篡改的原文' }),
      make({ finalText: '   ' }),
    ]
    for (const entry of cases) {
      const r = createVersion({ name: '非法审核', jobId: 'J1', lang: 'zh', factIds: ['F1'], reviewed: [entry] })
      expect('error' in r).toBe(true)
      if ('error' in r) expect(r.error).toContain('审核内容与当前事实/版本不一致')
    }
    expect(getState().versions).toHaveLength(count)
  })

  it('合法 reviewed 成功冻结，主档事实不变', () => {
    const before = f1().text
    const v = createVersion({ name: '合法审核', jobId: 'J1', lang: 'zh', factIds: ['F1'], reviewed: [make()] })
    if ('error' in v) throw new Error(v.error)
    expect(v.reviewedContent).toHaveLength(1)
    expect(v.reviewedContent![0].revision).toBe(f1().revision)
    expect(f1().text).toBe(before)
  })
})

describe('D ICS 演示标记与字体缓存重试', () => {
  it('演示事件 SUMMARY 前加 [演示] ，非演示事件保持原标题', () => {
    const demo = event({ id: 'E-DEMO', title: '演示面试', isDemo: true })
    const real = event({ id: 'E-REAL', title: '真实面试' })
    const ics = buildIcs([demo, real])
    expect(ics).toContain('SUMMARY:[演示] 演示面试')
    expect(ics).toContain('SUMMARY:真实面试')
    expect(ics).not.toContain('SUMMARY:[演示] 真实面试')
  })

  it('字体首次加载失败后清理缓存，下一次可重试成功', async () => {
    const bytes = fontBytes()
    const orig = globalThis.fetch
    let calls = 0
    globalThis.fetch = (async () => {
      calls++
      if (calls === 1) return { ok: false, status: 500 } as Response
      return { ok: true, arrayBuffer: async () => bytes } as Response
    }) as typeof fetch
    try {
      const v = getState().versions.find(x => x.id === 'V1')!
      await expect(exportVersionPdf(v, getState().person)).rejects.toThrow('字体加载失败')
      const out = await exportVersionPdf(v, getState().person)
      expect(out.length).toBeGreaterThan(1000)
    } finally {
      globalThis.fetch = orig
    }
  }, 60000)
})
