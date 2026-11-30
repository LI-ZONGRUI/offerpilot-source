// 批次 A：个人存储损坏/迁移保护与跨公司通知隔离。
import { describe, it, expect, afterEach, vi } from 'vitest'
import { buildSeed } from '../src/core/seed'
import { parseNotice, dedupDecision, autoAssociateApplicationId } from '../src/core/notice'
import type { Application, Job, RecruitmentEvent } from '../src/core/types'

function fakeStorage(init: Record<string, string> = {}, failKeys: string[] = []) {
  const map = new Map(Object.entries(init))
  const ls: Storage = {
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => {
      if (failKeys.includes(k)) throw new Error(`模拟写入失败：${k}`)
      map.set(k, String(v))
    },
    removeItem: (k: string) => { map.delete(k) },
    clear: () => map.clear(),
    key: (i: number) => [...map.keys()][i] ?? null,
    get length() { return map.size },
  }
  vi.stubGlobal('localStorage', ls)
  return map
}

function draft(raw: string) {
  const r = parseNotice(raw)
  if (!r.ok) throw new Error(r.error)
  return r.draft
}

const J1: Job = { id: 'J1', company: '甲公司（虚构）', title: '数据工程师', region: '', jdOriginal: '', sourceUrl: '', verified: false }
const J2: Job = { id: 'J2', company: '乙公司（虚构）', title: '商业分析师', region: '', jdOriginal: '', sourceUrl: '', verified: false }
const A1: Application = { id: 'A1', jobId: 'J1', resumeVersionId: null, submissionState: 'NOT_SUBMITTED', progressStage: 'APPLIED', stageSource: 'MANUAL', history: [] }
const A2: Application = { id: 'A2', jobId: 'J2', resumeVersionId: null, submissionState: 'NOT_SUBMITTED', progressStage: 'APPLIED', stageSource: 'MANUAL', history: [] }

const unlinkedEvent = (): RecruitmentEvent => ({
  id: 'E-A', applicationId: null, messageId: 'N-1', type: 'INTERVIEW', title: '面试',
  startUtc: '2026-12-02T07:00:00.000Z', timezone: 'Asia/Hong_Kong', rawTimeText: '2026-12-02 15:00 HKT',
  rawText: '公司：甲公司（虚构） 面试 2026-12-02 15:00 HKT 通知编号 N-1', status: 'CONFIRMED', history: [],
  sourceMessages: [{ messageId: 'N-1', rawText: '公司：甲公司（虚构） 面试 2026-12-02 15:00 HKT 通知编号 N-1', receivedAt: '2026-11-27T00:00:00Z' }],
})

describe('A1 存储损坏与迁移保护', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  it('个人 key 非法 JSON：保留原字符串，不写空态，暴露可解释状态', async () => {
    const raw = '{broken'
    const kv = fakeStorage({ 'offerpilot.mode': 'personal', 'offerpilot.personal.v1': raw })
    vi.resetModules()
    const store = await import('../src/core/store')
    expect(store.getStorageIssue()?.kind).toBe('corrupt')
    expect(store.getStorageIssue()?.key).toBe('offerpilot.personal.v1')
    store.setState(s => ({ ...s, person: { ...s.person, name: '不应写回' } }))
    expect(kv.get('offerpilot.personal.v1')).toBe(raw)
    expect(store.retryActiveStorage()).toBe(false)
    expect(kv.get('offerpilot.personal.v1')).toBe(raw)
  })

  it('个人 key 版本不兼容：失败关闭，不覆盖原数据', async () => {
    const raw = JSON.stringify({ version: 2, person: {}, facts: [], jobs: [], versions: [], applications: [], events: [] })
    const kv = fakeStorage({ 'offerpilot.mode': 'personal', 'offerpilot.personal.v1': raw })
    vi.resetModules()
    const store = await import('../src/core/store')
    expect(store.getStorageIssue()?.kind).toBe('incompatible')
    store.setState(s => ({ ...s, person: { ...s.person, name: '不应写回' } }))
    expect(kv.get('offerpilot.personal.v1')).toBe(raw)
  })

  it('个人空间为空时允许迁移旧数据', async () => {
    const legacy = buildSeed()
    legacy.facts = [{ ...legacy.facts[0], id: 'F-REAL', isDemo: false }]
    const kv = fakeStorage({ 'offerpilot.v1': JSON.stringify(legacy) })
    vi.resetModules()
    const store = await import('../src/core/store')
    const { imported } = store.migrateLegacyToPersonal()
    expect(imported.facts.map(f => f.id)).toEqual(['F-REAL'])
    expect(store.getStorageMode()).toBe('personal')
    expect(store.legacyDecision()).toBe('migrated')
    expect(JSON.parse(kv.get('offerpilot.personal.v1')!).facts.map((f: { id: string }) => f.id)).toEqual(['F-REAL'])
  })

  it('个人空间已有有效数据：默认阻止覆盖，原个人数据与旧 key 不变', async () => {
    const personal = buildSeed()
    personal.person = { ...personal.person, name: '已有个人资料', isDemo: false }
    const legacy = buildSeed()
    legacy.facts = [{ ...legacy.facts[0], id: 'F-REAL', isDemo: false }]
    const personalRaw = JSON.stringify(personal)
    const legacyRaw = JSON.stringify(legacy)
    const kv = fakeStorage({ 'offerpilot.personal.v1': personalRaw, 'offerpilot.v1': legacyRaw })
    vi.resetModules()
    const store = await import('../src/core/store')
    expect(() => store.migrateLegacyToPersonal()).toThrow('阻止覆盖')
    expect(kv.get('offerpilot.personal.v1')).toBe(personalRaw)
    expect(kv.get('offerpilot.v1')).toBe(legacyRaw)
    expect(store.legacyDecision()).toBeNull()
  })

  it('个人模式下重复迁移明确拒绝，内存与磁盘保持一致', async () => {
    const legacy = buildSeed()
    legacy.facts = [{ ...legacy.facts[0], id: 'F-REAL', isDemo: false }]
    const kv = fakeStorage({ 'offerpilot.v1': JSON.stringify(legacy) })
    vi.resetModules()
    const store = await import('../src/core/store')
    store.migrateLegacyToPersonal()
    const raw = kv.get('offerpilot.personal.v1')!
    expect(() => store.migrateLegacyToPersonal()).toThrow('个人模式')
    expect(kv.get('offerpilot.personal.v1')).toBe(raw)
    expect(JSON.parse(raw)).toEqual(JSON.parse(JSON.stringify(store.getState())))
  })

  it('迁移状态标记写入失败：不得留下 migrated 标记', async () => {
    const legacy = buildSeed()
    legacy.facts = [{ ...legacy.facts[0], id: 'F-REAL', isDemo: false }]
    const kv = fakeStorage({ 'offerpilot.v1': JSON.stringify(legacy) }, ['offerpilot.legacy.decision'])
    vi.resetModules()
    const store = await import('../src/core/store')
    expect(() => store.migrateLegacyToPersonal()).toThrow('迁移状态标记失败')
    expect(kv.get('offerpilot.legacy.decision')).toBeUndefined()
    expect(kv.get('offerpilot.v1')).toBeTruthy()
  })
})

describe('A2 通知归属与跨公司隔离', () => {
  it('公司提示不匹配时，系统只有一个申请也不自动关联', () => {
    expect(autoAssociateApplicationId([A1], [J1], '乙公司（虚构）')).toBe('')
  })

  it('公司精确匹配但岗位不匹配时不自动关联', () => {
    expect(autoAssociateApplicationId([A1, A2], [J1, J2], '甲公司（虚构）', '另一个岗位')).toBe('')
  })

  it('无公司/岗位提示且只有一个申请时允许回退', () => {
    expect(autoAssociateApplicationId([A1], [J1])).toBe('A1')
  })

  it('两家公司都使用普通 N-1，未关联通知不得匹配对方事件为改期', () => {
    const d = draft('公司：乙公司（虚构） 面试 2026-12-09 15:00 HKT 通知编号 N-1')
    expect(dedupDecision([unlinkedEvent()], d, '乙公司（虚构）', '商业分析师', null).kind).toBe('new')
  })

  it('未关联 + 普通 messageId 的取消通知不再返回对方事件候选', () => {
    const d = draft('公司：乙公司（虚构） 取消原定面试 2026-12-02 15:00 HKT 通知编号 N-1')
    expect(dedupDecision([unlinkedEvent()], d, '乙公司（虚构）', '商业分析师', null).kind).toBe('new')
  })

  it('未关联 + 相同真实 messageUid 仍可判重；内容不同则冲突', () => {
    const raw = '公司：甲公司（虚构） 面试 2026-12-02 15:00 HKT\nMessage-ID: <uid-9>'
    const e = unlinkedEvent()
    e.rawText = raw
    e.sourceMessages = [{ messageId: null, messageUid: 'uid-9', rawText: raw, receivedAt: '2026-11-27T00:00:00Z' }]
    expect(dedupDecision([e], draft(raw), '甲公司（虚构）', '数据工程师', null).kind).toBe('duplicate')
    const changed = draft('公司：甲公司（虚构） 面试 2026-12-03 15:00 HKT\nMessage-ID: <uid-9>')
    expect(dedupDecision([e], changed, '甲公司（虚构）', '数据工程师', null).kind).toBe('conflict')
  })
})