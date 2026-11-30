// 业务动作层测试：RES-01（版本快照不可变）与 APP-01（自报≠官方确认）。
import { describe, it, expect, beforeEach } from 'vitest'
import { getState, setState } from '../src/core/store'
import { buildSeed } from '../src/core/seed'
import { addFact, confirmFact, reviseFact, createVersion, markSelfReported, setStage, createApplication, bindVersion, importApplication } from '../src/core/actions'

beforeEach(() => setState(() => buildSeed()))

describe('RES-01 事实修订与版本快照', () => {
  it('修改已确认事实产生新修订并回到待确认，旧修订保留', () => {
    reviseFact('F1', { text: '补充：搭建转化看板' }, '测试修改')
    const f = getState().facts.find(x => x.id === 'F1')!
    expect(f.revision).toBe(2)
    expect(f.confirmationStatus).toBe('PENDING')
    expect(f.history.length).toBe(1)
    expect(f.history[0].text).toContain('漏斗分析')
  })

  it('含未确认事实时拒绝创建正式版本', () => {
    const v = createVersion({ name: 'x', jobId: null, lang: 'zh', factIds: ['F6'] })
    expect('error' in v).toBe(true)
  })

  it('版本确认后冻结快照：后续事实修订不影响已确认版本内容', () => {
    const v = createVersion({ name: '测试版', jobId: 'J1', lang: 'zh', factIds: ['F1', 'F5'] })
    if ('error' in v) throw new Error(v.error)
    const snapshotText = v.contentSnapshot.find(f => f.factId === 'F1')!.text
    reviseFact('F1', { text: '完全不同的新内容' })
    confirmFact('F1')
    const stored = getState().versions.find(x => x.id === v.id)!
    expect(stored.contentSnapshot.find(f => f.factId === 'F1')!.text).toBe(snapshotText)
    expect(stored.factRefs.find(r => r.factId === 'F1')!.revision).toBe(1)
  })

  it('手动新增候选默认 PENDING，确认后才 CONFIRMED', () => {
    const f = addFact({ type: 'PROJECT', title: '新项目', org: '', dateRange: '', text: '内容', evidenceRef: '用户手填' })
    expect(getState().facts.find(x => x.id === f.id)!.confirmationStatus).toBe('PENDING')
    confirmFact(f.id)
    expect(getState().facts.find(x => x.id === f.id)!.confirmationStatus).toBe('CONFIRMED')
  })
})

describe('APP-02 投递附件必须是该岗位定制版本', () => {
  it('新建/改绑/导入拒绝母版 V0 与其他岗位版本', () => {
    expect(() => createApplication('J1', 'V0')).toThrow('不是岗位 J1 的定制版本')
    expect(() => createApplication('J2', 'V1')).toThrow('不是岗位 J2 的定制版本')
    expect(() => importApplication({ jobId: 'J2', resumeVersionId: 'V0', submissionState: 'SELF_REPORTED', progressStage: 'APPLIED', stageSource: 'IMPORT' })).toThrow()
    const a = createApplication('J1', 'V1')
    expect(() => bindVersion(a.id, 'V0')).toThrow()
    expect(getState().applications.find(x => x.id === a.id)!.resumeVersionId).toBe('V1')
    expect(createApplication('J2', null).resumeVersionId).toBeNull()
  })
})

describe('APP-01 提交状态与进度阶段分离', () => {
  it('自报已投只置 SELF_REPORTED，绝不置官方确认', () => {
    const a = createApplication('J1', 'V1')
    expect(a.progressStage).toBe('TO_APPLY')
    markSelfReported(a.id)
    const after = getState().applications.find(x => x.id === a.id)!
    expect(after.submissionState).toBe('SELF_REPORTED')
    expect(after.submissionState).not.toBe('RECEIPT_CONFIRMED')
    expect(after.progressStage).toBe('APPLIED')
    expect(after.history.length).toBe(1)
    expect(after.history[0].source).toBe('MANUAL')
  })

  it('手动改阶段留痕并标记 MANUAL；重复设置相同阶段不产生冗余历史', () => {
    setStage('A2', 'INTERVIEW', 'MANUAL', '用户手动')
    setStage('A2', 'INTERVIEW', 'MANUAL')
    const a = getState().applications.find(x => x.id === 'A2')!
    expect(a.progressStage).toBe('INTERVIEW')
    expect(a.stageSource).toBe('MANUAL')
    expect(a.history.filter(h => h.to === 'INTERVIEW').length).toBe(1)
  })
})