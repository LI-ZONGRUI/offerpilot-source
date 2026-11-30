// 指令 07D：跨模块 isDemo 来源标记保留与正式导出排除。
import { describe, it, expect, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { buildSeed } from '../src/core/seed'
import { getState, setState, switchStorageMode, getStorageMode } from '../src/core/store'
import { addJob, importVersion, importApplication } from '../src/core/actions'
import { validateJobInput, validateVersionInput, validateApplicationInput } from '../src/core/contractImport'
import { buildFieldsExport } from '../src/core/exportFields'

const sample = (name: string) => JSON.parse(readFileSync(resolve(__dirname, '../../docs/integration/samples', name), 'utf-8')) as Record<string, unknown>

function enterPersonalMode() {
  if (getStorageMode() !== 'personal') switchStorageMode('personal')
}

function importSampleChain() {
  const jv = validateJobInput(sample('job-input.json'))
  if (!jv.ok) throw new Error(jv.error)
  const job = addJob(jv.value)
  const vv = validateVersionInput(sample('resume-version.json'))
  if (!vv.ok) throw new Error(vv.error)
  const version = importVersion(vv.value)
  const av = validateApplicationInput(sample('application.json'))
  if (!av.ok) throw new Error(av.error)
  const application = importApplication(av.value)
  return { job, version, application }
}

beforeEach(() => {
  if (getStorageMode() !== 'demo') switchStorageMode('demo')
  setState(() => buildSeed())
})

describe('07D 导入保留 isDemo 标记', () => {
  it('三个校验器保留合法 boolean，忽略非 boolean', () => {
    const job = sample('job-input.json')
    const version = sample('resume-version.json')
    const application = sample('application.json')

    const jv = validateJobInput(job)
    const vv = validateVersionInput({ ...version, isDemo: false })
    const av = validateApplicationInput(application)
    expect(jv.ok && jv.value.isDemo).toBe(true)
    expect(vv.ok && vv.value.isDemo).toBe(false)
    expect(av.ok && av.value.isDemo).toBe(true)

    const ignored = validateJobInput({ ...job, isDemo: 'true' })
    expect(ignored.ok && ignored.value.isDemo).toBeUndefined()
  })

  it('个人模式消费样例 J1 → V1 → A1 后三者仍为演示数据', () => {
    enterPersonalMode()
    const { job, version, application } = importSampleChain()
    expect([job.id, version.id, application.id]).toEqual(['J1', 'V1', 'A1'])
    expect([job.isDemo, version.isDemo, application.isDemo]).toEqual([true, true, true])

    const s = getState()
    expect(s.jobs.find(x => x.id === 'J1')!.isDemo).toBe(true)
    expect(s.versions.find(x => x.id === 'V1')!.isDemo).toBe(true)
    expect(s.applications.find(x => x.id === 'A1')!.isDemo).toBe(true)
  })

  it('演示导入版本不进入 excludeDemo=true 正式导出，但源数据标记可见', () => {
    enterPersonalMode()
    importSampleChain()
    const formal = buildFieldsExport(getState(), { excludeDemo: true })
    expect(formal.resumeVersions).toHaveLength(0)
    expect(formal.containsDemoData).toBe(true)

    const all = buildFieldsExport(getState())
    expect(all.resumeVersions.find(v => v.id === 'V1')!.isDemo).toBe(true)
  })

  it('缺失 isDemo 的正式数据维持兼容口径并保留在正式导出中', () => {
    enterPersonalMode()
    const rawVersion = sample('resume-version.json')
    const rawApplication = sample('application.json')
    const jv = validateJobInput({ ...sample('job-input.json'), id: 'J-FORMAL', isDemo: undefined })
    const vv = validateVersionInput({ ...rawVersion, id: 'V-FORMAL', jobId: 'J-FORMAL', isDemo: undefined })
    const av = validateApplicationInput({ ...rawApplication, id: 'A-FORMAL', jobId: 'J-FORMAL', resumeVersionId: 'V-FORMAL', isDemo: undefined })
    if (!jv.ok || !vv.ok || !av.ok) throw new Error('样例校验失败')

    const job = addJob(jv.value)
    const version = importVersion(vv.value)
    const application = importApplication(av.value)
    expect([job.isDemo, application.isDemo]).toEqual([undefined, undefined])
    expect(version.isDemo).toBe(false)

    const formal = buildFieldsExport(getState(), { excludeDemo: true })
    expect(formal.resumeVersions.map(v => v.id)).toEqual(['V-FORMAL'])
    expect(formal.resumeVersions[0].isDemo).toBe(false)
  })
})