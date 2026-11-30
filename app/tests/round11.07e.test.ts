// 指令 07E：JD 机构名不得作为个人事实依据、isDemo 纳入幂等身份、正式导出 fieldStates 同口径。
import { describe, it, expect, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { buildSeed } from '../src/core/seed'
import { getState, setState } from '../src/core/store'
import { addJob, importVersion, importApplication } from '../src/core/actions'
import { validateJobInput, validateVersionInput, validateApplicationInput } from '../src/core/contractImport'
import { buildFieldsExport } from '../src/core/exportFields'
import { guardSuggestions } from '../src/core/aiGuardrails'
import type { ModelFactInput } from '../src/core/aiTypes'

const sample = (name: string) => JSON.parse(readFileSync(resolve(__dirname, '../../docs/integration/samples', name), 'utf-8')) as Record<string, unknown>

const fact: ModelFactInput = {
  factId: 'F1', revision: 1, type: 'INTERNSHIP', title: '数据实习',
  org: '某科技公司（虚构）', dateRange: '2025', text: '负责数据清洗。',
}

const suggestion = (suggestedText: string) => ({
  suggestionId: 's1', factId: 'F1', revision: 1, originalText: fact.text,
  suggestedText, changeReason: '', jdRequirement: '', riskNote: '',
})

beforeEach(() => setState(() => buildSeed()))

describe('07E-1 JD 机构名不得作为个人事实依据', () => {
  it('JD 含目标公司、个人事实不含时，建议写入该公司被拒绝', () => {
    const r = guardSuggestions(
      [suggestion('在字节跳动有限公司开发数据管线。')],
      [fact],
      '字节跳动有限公司招聘数据实习生，负责数据管线。',
    )
    expect(r.accepted).toHaveLength(0)
    expect(r.rejected[0].reason).toContain('机构')
  })

  it('个人事实自身已有机构名时仍可正常使用', () => {
    const r = guardSuggestions(
      [suggestion('某科技公司（虚构）负责数据清洗。')],
      [fact],
      '字节跳动有限公司招聘数据实习生。',
    )
    expect(r.accepted).toHaveLength(1)
  })
})

describe('07E-2 isDemo 纳入同 ID 幂等身份', () => {
  const jobInput = () => ({
    id: 'JOB-07E', company: '外部公司（虚构）', title: '数据工程师', region: '远程',
    jdOriginal: 'Python 数据管线', sourceUrl: '', verified: true, verifiedAt: '2026-11-20T00:00:00Z', isDemo: true,
  })

  function setupChain() {
    const jv = validateJobInput(jobInput())
    if (!jv.ok) throw new Error(jv.error)
    const job = addJob(jv.value)
    const vv = validateVersionInput({ ...sample('resume-version.json'), id: 'VER-07E', jobId: job.id })
    if (!vv.ok) throw new Error(vv.error)
    const version = importVersion(vv.value)
    const av = validateApplicationInput({ ...sample('application.json'), id: 'APP-07E', jobId: job.id, resumeVersionId: version.id })
    if (!av.ok) throw new Error(av.error)
    return { job, version, application: av.value }
  }

  it('Job：同 ID 同内容同 isDemo 幂等；isDemo 改变视为冲突且原记录不变', () => {
    const jv = validateJobInput(jobInput())
    if (!jv.ok) throw new Error(jv.error)
    const first = addJob(jv.value)
    expect(addJob(jv.value).id).toBe(first.id)
    expect(getState().jobs.filter(j => j.id === first.id)).toHaveLength(1)
    expect(() => addJob({ ...jv.value, isDemo: false })).toThrow('isDemo')
    expect(getState().jobs.find(j => j.id === first.id)!.isDemo).toBe(true)
  })

  it('ResumeVersion：同 ID 同内容同 isDemo 幂等；isDemo 改变视为冲突', () => {
    const { version } = setupChain()
    const vv = validateVersionInput({ ...sample('resume-version.json'), id: version.id, jobId: version.jobId })
    if (!vv.ok) throw new Error(vv.error)
    expect(importVersion(vv.value).id).toBe(version.id)
    expect(() => importVersion({ ...vv.value, isDemo: false })).toThrow('isDemo')
    expect(getState().versions.find(v => v.id === version.id)!.isDemo).toBe(true)
  })

  it('Application：同 ID 同内容同 isDemo 幂等；isDemo 改变视为冲突', () => {
    const { job, version, application } = setupChain()
    const av = validateApplicationInput({
      ...sample('application.json'), id: application.id, jobId: job.id, resumeVersionId: version.id,
    })
    if (!av.ok) throw new Error(av.error)
    expect(importApplication(av.value).id).toBe(application.id)
    expect(() => importApplication({ ...av.value, isDemo: false })).toThrow('isDemo')
    expect(getState().applications.find(a => a.id === application.id)!.isDemo).toBe(true)
  })
})

describe('07E-3 正式导出 fieldStates 与 excludeDemo 一致', () => {
  it('仅演示实习事实时，正式导出 fields 排除且实习经历不为 AVAILABLE', () => {
    const seed = buildSeed()
    const demoInternship = seed.facts.find(f => f.type === 'INTERNSHIP' && f.confirmationStatus === 'CONFIRMED' && f.isDemo === true)!
    setState(() => ({ ...seed, facts: [demoInternship], noneDeclarations: [] }))
    const ex = buildFieldsExport(getState(), { excludeDemo: true })
    expect(ex.fields).toHaveLength(0)
    expect(ex.fieldStates.find(s => s.category === '实习经历')!.availability).not.toBe('AVAILABLE')
    expect(ex.fieldStates.find(s => s.category === '实习经历')!.availability).toBe('NOT_PROVIDED')
    expect(ex.containsDemoData).toBe(true)
  })
})