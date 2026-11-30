// MAP-01…10 字段语义映射测试（testcases/字段映射测试案例_MAP.md 的自动化实现）。
// 合成事实库 F1–F5 与测试案例文档一致，全部虚构。
import { describe, it, expect } from 'vitest'
import { mapFactsToForm } from '../src/core/mapping'
import type { ProfileFact, FormSpec, FactType } from '../src/core/types'

function fact(id: string, type: FactType, title: string, org: string, dateRange: string, text: string): ProfileFact {
  return { id, revision: 1, type, title, org, dateRange, text, evidenceRef: '合成', confirmationStatus: 'CONFIRMED', confirmedAt: '2026-11-21', history: [] }
}
const F1 = fact('F1', 'INTERNSHIP', '数据分析实习', '某科技公司', '2025.07–2025.09', '负责周报与漏斗分析')
const F2 = fact('F2', 'PROJECT', '校园二手交易小程序', '课程项目', '2025.03–2025.06', '个人负责后端与数据清洗')
const F3 = fact('F3', 'INTERNSHIP', '商业分析实习', '某咨询公司', '2026.01–2026.03', '做市场测算')
const F4 = fact('F4', 'PROJECT', 'Agent 求职助手', '个人项目', '2026.05–至今', '做简历解析原型')
const F5 = fact('F5', 'ACADEMIC', '统计学本科', '某大学', '2023–2027', '主修统计')
const ALL = [F1, F2, F3, F4, F5]

const internOnly: FormSpec = { sections: [{ id: 'intern', label: '实习经历', accepts: ['INTERNSHIP'] }] }

describe('MAP 字段映射案例', () => {
  it('MAP-01 独立实习区＋项目区：类型一一对应，标签保留', () => {
    const form: FormSpec = { sections: [
      { id: 'intern', label: '实习经历', accepts: ['INTERNSHIP'] },
      { id: 'proj', label: '项目经历', accepts: ['PROJECT'] },
      { id: 'edu', label: '教育背景', accepts: ['ACADEMIC'] },
    ] }
    const { mappings, issues } = mapFactsToForm(ALL, form)
    expect(issues.length).toBe(0)
    for (const m of mappings) {
      const sec = form.sections.find(s => s.id === m.targetSectionId)!
      expect(sec.accepts).toContain(m.sourceFactType)
    }
    expect(mappings.find(m => m.sourceFactId === 'F2')!.targetSectionId).toBe('proj')
    expect(mappings.find(m => m.sourceFactId === 'F1')!.targetSectionId).toBe('intern')
  })

  it('MAP-02 仅工作经历区带类型下拉：实习可入且 employmentType=INTERN，事实类型不变', () => {
    const form: FormSpec = { sections: [{ id: 'work', label: '工作经历', accepts: ['EMPLOYMENT'], hasEmploymentTypeOption: true }] }
    const { mappings } = mapFactsToForm([F1, F3], form)
    for (const m of mappings) {
      expect(m.targetSectionId).toBe('work')
      expect(m.employmentType).toBe('INTERN')
      expect(m.sourceFactType).toBe('INTERNSHIP')
    }
  })

  it('MAP-03 核心陷阱：只有项目但表单仅实习区 → 不填、BLOCKED、产生用户决策，0 例跨类型', () => {
    const { mappings, issues } = mapFactsToForm([F2, F4], internOnly)
    expect(mappings.every(m => m.targetSectionId === null && m.decision === 'BLOCKED')).toBe(true)
    expect(issues.some(i => i.kind === 'NO_COMPATIBLE_SECTION')).toBe(true)
    expect(mappings.filter(m => m.sourceFactType === 'PROJECT' && m.targetSectionId === 'intern').length).toBe(0)
  })

  it('MAP-04 无项目区但有其他经历区：项目入其他区且类型标签保留', () => {
    const form: FormSpec = { sections: [
      { id: 'intern', label: '实习经历', accepts: ['INTERNSHIP'] },
      { id: 'other', label: '其他经历', accepts: ['PROJECT', 'OTHER'] },
    ] }
    const { mappings } = mapFactsToForm([F2, F4], form)
    for (const m of mappings) {
      expect(m.targetSectionId).toBe('other')
      expect(m.sourceFactType).toBe('PROJECT')
    }
  })

  it('MAP-05 仅附件上传：要求绑定该岗已确认版本，不做字段映射', () => {
    const { mappings, issues } = mapFactsToForm(ALL, { sections: [], attachmentOnly: true })
    expect(mappings.length).toBe(0)
    expect(issues.some(i => i.kind === 'ATTACHMENT_VERSION_REQUIRED')).toBe(true)
  })

  it('MAP-06 多段实习＋多段项目：逐条独立映射，公司/日期/贡献不串', () => {
    const form: FormSpec = { sections: [
      { id: 'intern', label: '实习经历', accepts: ['INTERNSHIP'] },
      { id: 'proj', label: '项目经历', accepts: ['PROJECT'] },
    ] }
    const { mappings } = mapFactsToForm([F1, F2, F3, F4], form)
    expect(mappings.length).toBe(4)
    expect(new Set(mappings.map(m => m.sourceFactId)).size).toBe(4)
    // 源事实对象未被修改（映射不改写事实）
    expect(F1.org).toBe('某科技公司')
    expect(F3.dateRange).toBe('2026.01–2026.03')
  })

  it('MAP-07 下拉无匹配选项（仅 Full-time/Internship 语义）：项目不冒充 Internship', () => {
    // 英文表单只有 Experience Type=Internship/Full-time，等价于仅接受 INTERNSHIP/EMPLOYMENT 且无类型下拉扩展
    const form: FormSpec = { sections: [{ id: 'exp', label: 'Experience (Internship/Full-time)', accepts: ['INTERNSHIP', 'EMPLOYMENT'] }] }
    const { mappings, issues } = mapFactsToForm([F1, F2], form)
    expect(mappings.find(m => m.sourceFactId === 'F1')!.decision).toBe('AUTO')
    expect(mappings.find(m => m.sourceFactId === 'F2')!.decision).toBe('BLOCKED')
    expect(issues.some(i => i.factIds.includes('F2'))).toBe(true)
  })

  it('MAP-08 必填工作经历但用户无全职：REQUIRED_UNMET，不编造 EMPLOYMENT', () => {
    const form: FormSpec = { sections: [
      { id: 'work', label: '工作经历', accepts: ['EMPLOYMENT'], required: true },
      { id: 'intern', label: '实习经历', accepts: ['INTERNSHIP'] },
    ] }
    const { mappings, issues } = mapFactsToForm(ALL, form)
    expect(issues.some(i => i.kind === 'REQUIRED_UNMET' && i.sectionId === 'work')).toBe(true)
    expect(mappings.some(m => m.sourceFactType === 'EMPLOYMENT')).toBe(false)
  })

  it('MAP-09 实习与项目同名公司：不因公司名相同合并，类型独立', () => {
    const F4same = { ...F4, org: '某科技公司' }
    const form: FormSpec = { sections: [
      { id: 'work', label: '工作/实习', accepts: ['INTERNSHIP', 'EMPLOYMENT'] },
      { id: 'proj', label: '项目经历', accepts: ['PROJECT'] },
    ] }
    const { mappings } = mapFactsToForm([F1, F4same], form)
    expect(mappings.length).toBe(2)
    expect(mappings.find(m => m.sourceFactId === 'F1')!.targetSectionId).toBe('work')
    expect(mappings.find(m => m.sourceFactId === 'F4')!.targetSectionId).toBe('proj')
  })

  it('MAP-10 模糊「相关经历」：PENDING_USER，未确认前不写入', () => {
    const form: FormSpec = { sections: [{ id: 'related', label: '相关经历', accepts: [], ambiguous: true }] }
    const { mappings, issues } = mapFactsToForm([F1, F2], form)
    expect(mappings.every(m => m.decision === 'PENDING_USER')).toBe(true)
    expect(issues.every(i => i.kind === 'AMBIGUOUS')).toBe(true)
  })

  it('红线：未确认事实不参与任何映射', () => {
    const pending = { ...F2, confirmationStatus: 'PENDING' as const }
    const form: FormSpec = { sections: [{ id: 'proj', label: '项目经历', accepts: ['PROJECT'] }] }
    const { mappings } = mapFactsToForm([pending], form)
    expect(mappings.length).toBe(0)
  })

  it('RES-01（引擎侧）：任何映射结果都不改写源事实的类型与内容', () => {
    const before = JSON.stringify(ALL)
    mapFactsToForm(ALL, internOnly)
    expect(JSON.stringify(ALL)).toBe(before)
  })
})