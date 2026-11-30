// 指令 07C：交付红线闭环回归（外部 ID/幂等、版本锁定、通知重放、存储隔离、JD 数字、旧快照警示）。
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { buildSeed } from '../src/core/seed'
import { getState, setState } from '../src/core/store'
import {
  addJob, importApplication, importVersion, createApplication, bindVersion,
  createVersion, markSelfReported, addFact, reviseFact, confirmFact,
} from '../src/core/actions'
import { validateJobInput, validateApplicationInput, validateVersionInput } from '../src/core/contractImport'
import { parseNotice, dedupDecision, buildEvent, rescheduleEvent, noticeMessageUid } from '../src/core/notice'
import { buildFieldsExport } from '../src/core/exportFields'
import { guardSuggestions } from '../src/core/aiGuardrails'
import { exportVersionPdf } from '../src/core/pdfExport'
import { extractFileText } from '../src/core/fileImport'
import type { ModelFactInput } from '../src/core/aiTypes'
import type { ResumeVersion } from '../src/core/types'

beforeEach(() => setState(() => buildSeed()))

const sample = (name: string) => JSON.parse(readFileSync(resolve(__dirname, '../../docs/integration/samples', name), 'utf-8')) as Record<string, unknown>

function draft(raw: string) {
  const r = parseNotice(raw)
  if (!r.ok) throw new Error(r.error)
  return r.draft
}

describe('07C-1 外部稳定 ID 与幂等导入（Job → ResumeVersion → Application 全链路）', () => {
  const jobInput = () => ({
    id: 'JOB-EXT-9001', company: '外部公司（虚构）', title: '数据工程师', region: '远程',
    jdOriginal: 'Python 数据管线', sourceUrl: 'https://example.invalid/job-9001', verified: true,
    verifiedAt: '2026-11-20T00:00:00Z',
  })

  it('Job/ResumeVersion/Application 外部 ID 原样保留，重复导入不产生第二条', () => {
    const jv = validateJobInput(jobInput())
    if (!jv.ok) throw new Error(jv.error)
    const j1 = addJob(jv.value)
    const j2 = addJob(jv.value)
    expect(j1.id).toBe('JOB-EXT-9001')
    expect(j2.id).toBe('JOB-EXT-9001')
    expect(getState().jobs.filter(j => j.id === 'JOB-EXT-9001')).toHaveLength(1)

    const rawVersion = sample('resume-version.json')
    const vv = validateVersionInput({ ...rawVersion, id: 'VER-EXT-9001', jobId: 'JOB-EXT-9001', isDemo: false })
    if (!vv.ok) throw new Error(vv.error)
    const v1 = importVersion(vv.value)
    const v2 = importVersion(vv.value)
    expect(v1.id).toBe('VER-EXT-9001')
    expect(v2.id).toBe('VER-EXT-9001')
    expect(getState().versions.filter(v => v.id === 'VER-EXT-9001')).toHaveLength(1)

    const rawApp = sample('application.json')
    const av = validateApplicationInput({
      ...rawApp, id: 'APP-EXT-9001', jobId: 'JOB-EXT-9001', resumeVersionId: 'VER-EXT-9001',
      submissionState: 'SELF_REPORTED', progressStage: 'APPLIED', isDemo: false,
    })
    if (!av.ok) throw new Error(av.error)
    const a1 = importApplication(av.value)
    const a2 = importApplication(av.value)
    expect(a1.id).toBe('APP-EXT-9001')
    expect(a2.id).toBe('APP-EXT-9001')
    expect(getState().applications.filter(a => a.id === 'APP-EXT-9001')).toHaveLength(1)
    expect(a1.jobId).toBe('JOB-EXT-9001')
    expect(a1.resumeVersionId).toBe('VER-EXT-9001')
    expect(getState().versions.find(v => v.id === a1.resumeVersionId)!.jobId).toBe(a1.jobId)
  })

  it('同 ID 内容冲突拒绝覆盖，原记录不被改写', () => {
    const jv = validateJobInput(jobInput())
    if (!jv.ok) throw new Error(jv.error)
    addJob(jv.value)
    expect(() => addJob({ ...jv.value, title: '被篡改的岗位' })).toThrow('已存在但内容不同')

    const vv = validateVersionInput({ ...sample('resume-version.json'), id: 'VER-EXT-9001', jobId: 'JOB-EXT-9001', isDemo: false })
    if (!vv.ok) throw new Error(vv.error)
    importVersion(vv.value)
    expect(() => importVersion({ ...vv.value, name: '被篡改的版本' })).toThrow('已存在但内容不同')

    const av = validateApplicationInput({
      ...sample('application.json'), id: 'APP-EXT-9001', jobId: 'JOB-EXT-9001', resumeVersionId: 'VER-EXT-9001',
      submissionState: 'SELF_REPORTED', progressStage: 'APPLIED', isDemo: false,
    })
    if (!av.ok) throw new Error(av.error)
    importApplication(av.value)
    expect(() => importApplication({ ...av.value, progressStage: 'INTERVIEW' })).toThrow('已存在但内容不同')
    expect(getState().applications.find(a => a.id === 'APP-EXT-9001')!.resumeVersionId).toBe('VER-EXT-9001')
  })
})

describe('07C-2 已投递简历版本绑定锁定', () => {
  it('投递前可换同岗位定制版本，投递后拒绝改绑且保留提交版本', () => {
    const a = createApplication('J1', 'V1')
    const vNew = createVersion({ name: '同岗新版本', jobId: 'J1', lang: 'zh', factIds: ['F1'] })
    if ('error' in vNew) throw new Error(vNew.error)
    bindVersion(a.id, vNew.id)
    expect(getState().applications.find(x => x.id === a.id)!.resumeVersionId).toBe(vNew.id)

    markSelfReported(a.id)
    expect(() => bindVersion(a.id, 'V1')).toThrow('版本已锁定')
    const after = getState().applications.find(x => x.id === a.id)!
    expect(after.resumeVersionId).toBe(vNew.id)
    expect(after.submissionState).toBe('SELF_REPORTED')
  })

  it('既有演示投递记录保持原绑定且不可改绑，不被新版本回写', () => {
    const before = getState().applications.find(x => x.id === 'A1')!
    expect(before.resumeVersionId).toBe('V1')
    const vNew = createVersion({ name: '投后新版本', jobId: 'J1', lang: 'zh', factIds: ['F1'] })
    if ('error' in vNew) throw new Error(vNew.error)
    expect(() => bindVersion('A1', vNew.id)).toThrow('版本已锁定')
    const after = getState().applications.find(x => x.id === 'A1')!
    expect(after.resumeVersionId).toBe('V1')
    expect(after.isDemo).toBe(true)
  })

  it('导入的已投递申请同样不可改绑', () => {
    const av = validateApplicationInput({
      ...sample('application.json'), id: 'APP-EXT-LOCK', jobId: 'J1', resumeVersionId: 'V1',
    })
    if (!av.ok) throw new Error(av.error)
    importApplication(av.value)
    expect(() => bindVersion('APP-EXT-LOCK', 'V0')).toThrow('版本已锁定')
  })
})

describe('07C-3 历史通知重放 / 消息唯一 ID 冲突 / 申请隔离', () => {
  const company = '示例智能科技（虚构）'
  const title = 'Agent 开发工程师'
  const M1 = '面试 2026-12-02 15:00 HKT\nMessage-ID: <m-1@example.invalid>'
  const M2 = '面试改期至 2026-12-05 15:00 HKT\nMessage-ID: <m-2@example.invalid>'

  const chain = () => {
    const d1 = draft(M1)
    const e1 = buildEvent(d1, 'A1', title)
    const d2 = draft(M2)
    const e2 = rescheduleEvent(e1, d2)
    return { d1, d2, e2 }
  }

  it('M1→M2 改期后重放 M1：判为历史重放，绝不改回旧时间', () => {
    const { d1, e2 } = chain()
    expect(e2.startUtc).toBe('2026-12-05T07:00:00.000Z')
    const r = dedupDecision([e2], d1, company, title, 'A1')
    expect(r.kind).toBe('duplicate')
    if (r.kind === 'duplicate') {
      expect(r.reason).toContain('历史通知重放')
      expect(r.event.id).toBe(e2.id)
      expect(r.event.startUtc).toBe('2026-12-05T07:00:00.000Z')
    }
  })

  it('同一真实消息唯一 ID 携带矛盾内容：按冲突处理，不当作改期', () => {
    const d1 = draft(M1)
    const e1 = buildEvent(d1, 'A1', title)
    expect(noticeMessageUid(M1)).toBe('m-1@example.invalid')
    const contradictory = draft('面试 2026-12-09 15:00 HKT\nMessage-ID: <m-1@example.invalid>')
    const r = dedupDecision([e1], contradictory, company, title, 'A1')
    expect(r.kind).toBe('conflict')
    if (r.kind === 'conflict') {
      expect(r.event.id).toBe(e1.id)
      expect(r.reason).toContain('消息唯一 ID')
    }
  })

  it('旧式通知编号不同时间仍按改期处理（保留既有行为）', () => {
    const e = buildEvent(draft('面试 2026-12-02 15:00 HKT 通知编号 N-100'), 'A1', title)
    const r = dedupDecision([e], draft('面试 2026-12-08 15:00 HKT 通知编号 N-100'), company, title, 'A1')
    expect(r.kind).toBe('reschedule')
    if (r.kind === 'reschedule') expect(r.candidates.map(c => c.id)).toEqual([e.id])
  })

  it('未关联/不同申请不互相判重合并', () => {
    const e = buildEvent(draft(M1), 'A1', title)
    const other = dedupDecision([e], draft(M1), company, title, 'A2')
    expect(other.kind).toBe('new')
    const unlinked = dedupDecision([{ ...e, applicationId: null }], draft(M1), company, title, 'A1')
    expect(unlinked.kind).toBe('new')
  })
})

function fakeStorage(init: Record<string, string> = {}) {
  const map = new Map(Object.entries(init))
  const ls: Storage = {
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => { map.set(k, String(v)) },
    removeItem: (k: string) => { map.delete(k) },
    clear: () => map.clear(),
    key: (i: number) => [...map.keys()][i] ?? null,
    get length() { return map.size },
  }
  vi.stubGlobal('localStorage', ls)
  return map
}

describe('07C-4 演示与个人资料独立存储隔离', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  it('首次启动进入空白个人空间；示例空间需显式进入，互不串写', async () => {
    const kv = fakeStorage()
    vi.resetModules()
    const store = await import('../src/core/store')
    expect(store.getStorageMode()).toBe('personal')
    expect(store.getState().facts).toHaveLength(0)
    expect(store.getState().versions).toHaveLength(0)
    expect(store.getState().person.name).toBe('')
    expect(kv.get('offerpilot.personal.v1')).toBeTruthy()
    expect(kv.get('offerpilot.demo.v1')).toBeUndefined()
    expect(kv.get('offerpilot.mode')).toBe('personal')

    vi.resetModules()
    const reloaded = await import('../src/core/store')
    expect(reloaded.getStorageMode()).toBe('personal')
    expect(reloaded.getState().facts).toHaveLength(0)

    store.switchStorageMode('demo')
    expect(store.getState().facts.length).toBeGreaterThan(0)
    expect(store.getState().person.isDemo).toBe(true)
    expect(kv.get('offerpilot.demo.v1')).toBeTruthy()

    store.switchStorageMode('personal')
    expect(store.getState().facts).toHaveLength(0)
    expect(store.getState().person.name).toBe('')

    store.setState(s => ({ ...s, facts: [{ ...buildSeed().facts[0], id: 'F-REAL', isDemo: false }] }))
    const personalRaw = kv.get('offerpilot.personal.v1')!
    store.resetToDemo()
    expect(store.getStorageMode()).toBe('demo')
    expect(store.getState().facts.some(f => f.id === 'F-REAL')).toBe(false)
    expect(kv.get('offerpilot.personal.v1')).toBe(personalRaw)

    store.switchStorageMode('personal')
    expect(store.getState().facts.some(f => f.id === 'F-REAL')).toBe(true)
  })

  it('旧版 key 只读保留：不自动迁移/覆盖，显式迁移只带非演示数据并清理悬空关联', async () => {
    const legacy = buildSeed()
    legacy.facts = [...legacy.facts, { ...legacy.facts[0], id: 'F-REAL', isDemo: false }]
    legacy.person = { ...legacy.person, name: '真实姓名', isDemo: false }
    legacy.applications = [...legacy.applications, {
      id: 'A-REAL-DANGLING', jobId: 'J1', resumeVersionId: 'V1', submissionState: 'SELF_REPORTED',
      progressStage: 'APPLIED', stageSource: 'IMPORT', history: [], isDemo: false,
    }]
    const legacyRaw = JSON.stringify(legacy)
    const kv = fakeStorage({ 'offerpilot.v1': legacyRaw })
    vi.resetModules()
    const store = await import('../src/core/store')

    expect(store.legacyPending()).toBe(true)
    expect(kv.get('offerpilot.v1')).toBe(legacyRaw)
    expect(store.getStorageMode()).toBe('demo')

    const cleaned = store.personalFromLegacy(store.readLegacyState()!)
    expect(cleaned.facts.map(f => f.id)).toEqual(['F-REAL'])
    expect(cleaned.jobs).toHaveLength(0)
    expect(cleaned.versions).toHaveLength(0)
    expect(cleaned.applications).toHaveLength(0)
    expect(cleaned.events).toHaveLength(0)
    expect(cleaned.person.name).toBe('真实姓名')
    expect(cleaned.demoSeeded).toBe(false)

    const { imported } = store.migrateLegacyToPersonal()
    expect(imported.facts.map(f => f.id)).toEqual(['F-REAL'])
    expect(kv.get('offerpilot.v1')).toBe(legacyRaw)
    expect(store.getStorageMode()).toBe('personal')
    expect(store.legacyDecision()).toBe('migrated')
    expect(kv.get('offerpilot.personal.v1')).toContain('F-REAL')
  })
})

describe('07C-4b 网申资料导出排除虚构演示项', () => {
  it('excludeDemo 时演示事实/版本/个人信息不进入导出，但保留来源含演示提示', () => {
    const ex = buildFieldsExport(getState(), { excludeDemo: true })
    expect(ex.fields).toHaveLength(0)
    expect(ex.resumeVersions).toHaveLength(0)
    expect(ex.person.name).toBe('')
    expect(ex.person.source).toContain('已排除演示')
    expect(ex.containsDemoData).toBe(true)

    const f = addFact({ type: 'PROJECT', title: '真实项目', org: '真实公司', dateRange: '2026', text: '内容', evidenceRef: '用户手填', autoConfirm: true })
    const v = createVersion({ name: '真实版本', jobId: 'J1', lang: 'zh', factIds: [f.id] })
    if ('error' in v) throw new Error(v.error)
    const ex2 = buildFieldsExport(getState(), { excludeDemo: true })
    expect(ex2.fields.map(x => x.factId)).toEqual([f.id])
    expect(ex2.resumeVersions.map(x => x.id)).toEqual([v.id])
    expect(ex2.fields.every(x => x.isDemo === false)).toBe(true)
    expect(ex2.resumeVersions.every(x => x.isDemo === false)).toBe(true)
  })
})

describe('07C-5 建议上下文：JD 数字非个人成果；事实修订后旧审核结果拒绝', () => {
  const fact: ModelFactInput = {
    factId: 'F1', revision: 1, type: 'INTERNSHIP', title: '数据实习',
    org: '某科技公司（虚构）', dateRange: '2025', text: '负责数据清洗，效率提升 12%。',
  }
  const sug = (suggestedText: string) => ({
    suggestionId: 's1', factId: 'F1', revision: 1, originalText: fact.text, suggestedText,
    changeReason: '', jdRequirement: '', riskNote: '',
  })

  it('JD 中的 30% 不能作为个人成果；事实原文已有 12% 可通过', () => {
    const r = guardSuggestions([sug('负责数据清洗，效率提升 30%。')], [fact], '要求效率提升 30%，Python。')
    expect(r.accepted).toHaveLength(0)
    expect(r.rejected[0].reason).toContain('JD 数字不能作为个人成果依据')

    const ok = guardSuggestions([sug('负责数据清洗，效率提升 12%，支撑日报。')], [fact], '要求效率提升 30%。')
    expect(ok.accepted).toHaveLength(1)
  })

  it('事实修订变化后，携带旧修订/旧原文的审核结果不能写入新版本', () => {
    const oldRevision = getState().facts.find(f => f.id === 'F1')!.revision
    const oldText = getState().facts.find(f => f.id === 'F1')!.text
    reviseFact('F1', { text: '补充：搭建转化看板' }, '07C 测试')
    confirmFact('F1')
    const r = createVersion({
      name: '旧审核', jobId: 'J1', lang: 'zh', factIds: ['F1'],
      reviewed: [{ factId: 'F1', revision: oldRevision, originalText: oldText, finalText: '旧表达', changeReason: '旧建议', decision: 'EDITED' }],
    })
    expect('error' in r).toBe(true)
    if ('error' in r) expect(r.error).toContain('不一致')
  })
})

describe('07C-6 旧版本缺少 personSnapshot 的导出警示', () => {
  const fontBytes = () => {
    const buf = readFileSync(resolve(__dirname, '../public/fonts/NotoSansSC.ttf'))
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer
  }

  it('回退当前个人资料时 PDF 明确注明不能作为当初投递文件复现', async () => {
    const base = getState().versions.find(v => v.id === 'V1')!
    const legacy: ResumeVersion = { ...base, id: 'V-LEGACY-07C', personSnapshot: undefined }
    const bytes = await exportVersionPdf(legacy, { ...getState().person, name: '当前姓名' }, undefined, fontBytes())
    const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
    const r = await extractFileText('legacy-07c.pdf', buf)
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.text).toContain('当前姓名')
      expect(r.text).toContain('未冻结个人信息')
      expect(r.text).toContain('不能作为当初投递文件的完整复现')
    }
  }, 60000)
})