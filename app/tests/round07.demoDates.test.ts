// 指令07A：公开演示按香港当地日期生成相对日程；固定时钟验证首次打开与持久化。
import { describe, it, expect, vi } from 'vitest'
import { buildSeed } from '../src/core/seed'
import { runAgentTool } from '../src/core/agentTools'

const OPEN_AT_HK_2026_11_30 = new Date('2026-11-30T12:00:00.000Z')
const open = () => buildSeed(OPEN_AT_HK_2026_11_30)

describe('07A 公开演示相对日期', () => {
  it('首次打开日期 2026-11-30（香港）生成第 1 天 15:00 面试与第 3 天 14:30 测评', () => {
    const s = open()
    const interview = s.events.find(e => e.id === 'DE1')!
    const assessment = s.events.find(e => e.id === 'DE2')!
    expect(interview.type).toBe('INTERVIEW')
    expect(interview.startUtc).toBe('2026-12-01T07:00:00.000Z')
    expect(interview.timezone).toBe('Asia/Hong_Kong')
    expect(interview.rawTimeText).toBe('2026-12-01 15:00 HKT')
    expect(interview.isDemo).toBe(true)
    expect(assessment.type).toBe('ASSESSMENT')
    expect(assessment.startUtc).toBe('2026-12-03T06:30:00.000Z')
    expect(assessment.timezone).toBe('Asia/Hong_Kong')
    expect(assessment.rawTimeText).toBe('2026-12-03 14:30 HKT')
    expect(assessment.isDemo).toBe(true)
  })

  it('事件关联合法申请、岗位及该岗位冻结版本，不使用母版或跨岗位版本', () => {
    const s = open()
    for (const id of ['DE1', 'DE2']) {
      const e = s.events.find(x => x.id === id)!
      const app = s.applications.find(a => a.id === e.applicationId)!
      const job = s.jobs.find(j => j.id === app.jobId)!
      const version = s.versions.find(v => v.id === app.resumeVersionId)!
      expect(app.isDemo).toBe(true)
      expect(app.resumeVersionId).not.toBe('V0')
      expect(version.jobId).toBe(job.id)
      expect(version.confirmedAt).toBeTruthy()
      expect(version.contentSnapshot.length).toBeGreaterThan(0)
    }
  })

  it('两项事件均能被未来 7 天查询读取，且显示申请与冻结版本', () => {
    const s = open()
    const r = runAgentTool(
      { tool: 'list_upcoming_events', args: { days: 7, types: ['INTERVIEW', 'ASSESSMENT'] } },
      { state: s, now: OPEN_AT_HK_2026_11_30.getTime() },
    )
    expect(r.ok).toBe(true)
    const text = (r.bullets ?? []).join('\n')
    expect(text).toContain('12/01 15:00')
    expect(text).toContain('12/03 14:30')
    expect(text).toContain('申请 DA1 · 简历 Agent 开发岗定制版（V1）')
  })

  it('历史 E1–E4、V0/V1 与 A1/A2 保持原样', () => {
    const s = open()
    const e = (id: string) => s.events.find(x => x.id === id)!
    expect(e('E1').startUtc).toBe('2026-11-26T07:00:00.000Z')
    expect(e('E2').startUtc).toBe('2026-11-30T02:00:00.000Z')
    expect(e('E3').startUtc).toBe('2026-12-01T02:00:00.000Z')
    expect(e('E4').startUtc).toBe('2026-11-27T07:00:00.000Z')
    expect(s.versions.find(v => v.id === 'V0')!.jobId).toBeNull()
    expect(s.versions.find(v => v.id === 'V1')!.jobId).toBe('J1')
    expect(s.applications.find(a => a.id === 'A1')!.resumeVersionId).toBe('V1')
    expect(s.applications.find(a => a.id === 'A2')!.resumeVersionId).toBe('V0')
  })

  it('首次打开即持久化；刷新沿用已存日期/ID，主动重置重新生成且不重复', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(OPEN_AT_HK_2026_11_30)
    const storage = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => { storage.set(k, v) },
      removeItem: (k: string) => { storage.delete(k) },
      clear: () => { storage.clear() },
      key: (i: number) => Array.from(storage.keys())[i] ?? null,
      get length() { return storage.size },
    })
    try {
      vi.resetModules()
      const first = await import('../src/core/store')
      first.switchStorageMode('demo')
      const firstTimes = first.getState().events
        .filter(e => e.id === 'DE1' || e.id === 'DE2')
        .map(e => `${e.id}@${e.startUtc}`)
        .sort()
      expect(storage.get('offerpilot.demo.v1')).toBeTruthy()
      expect(firstTimes).toEqual(['DE1@2026-12-01T07:00:00.000Z', 'DE2@2026-12-03T06:30:00.000Z'])

      vi.setSystemTime(new Date('2026-12-02T12:00:00.000Z'))
      vi.resetModules()
      const reloaded = await import('../src/core/store')
      const reloadedTimes = reloaded.getState().events
        .filter(e => e.id === 'DE1' || e.id === 'DE2')
        .map(e => `${e.id}@${e.startUtc}`)
        .sort()
      expect(reloadedTimes).toEqual(firstTimes)

      reloaded.resetToDemo()
      reloaded.resetToDemo()
      const after = reloaded.getState()
      expect(after.events.filter(e => e.id === 'DE1')).toHaveLength(1)
      expect(after.events.filter(e => e.id === 'DE2')).toHaveLength(1)
      expect(after.applications.filter(a => a.id === 'DA1')).toHaveLength(1)
      expect(after.events.find(e => e.id === 'DE1')!.rawTimeText).toBe('2026-12-03 15:00 HKT')
    } finally {
      vi.unstubAllGlobals()
      vi.useRealTimers()
      vi.resetModules()
    }
  })
})