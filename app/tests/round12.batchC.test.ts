// 07E 复审后批次 C：跨日/DST、演示数据检查范围、自报证据、Content-Type、字体重试。
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { buildSeed } from '../src/core/seed'
import { getState, setState } from '../src/core/store'
import { createApplication, markSelfReported, saveManualEvent, editEvent, deadlineForType } from '../src/core/actions'
import { toUTC, toUtcRange, fmtLocal } from '../src/core/notice'
import { buildFieldsExport } from '../src/core/exportFields'
import { exportVersionPdf } from '../src/core/pdfExport'
import { checkLocalRequest } from '../server/requestGuard'
import type { AppState, RecruitmentEvent, ResumeVersion } from '../src/core/types'

beforeEach(() => setState(() => buildSeed()))

describe('C1 跨日、DST 与编辑留痕', () => {
  it('同日 10:00–11:00 与跨日 23:00–次日 01:00 均得到 endUtc > startUtc', () => {
    const same = toUtcRange('2026-12-01', '10:00', 'Asia/Shanghai', '2026-12-01', '11:00')
    expect(same.startUtc).toBe('2026-12-01T02:00:00.000Z')
    expect(same.endUtc).toBe('2026-12-01T03:00:00.000Z')
    const cross = toUtcRange('2026-12-01', '23:00', 'Asia/Shanghai', '2026-12-02', '01:00')
    expect(cross.startUtc).toBe('2026-12-01T15:00:00.000Z')
    expect(cross.endUtc).toBe('2026-12-01T17:00:00.000Z')
    expect(new Date(cross.endUtc!).getTime()).toBeGreaterThan(new Date(cross.startUtc).getTime())
  })

  it('结束早于开始拒绝保存', () => {
    expect(() => toUtcRange('2026-12-01', '10:00', 'Asia/Shanghai', '2026-12-01', '09:00')).toThrow('结束时间必须晚于开始时间')
  })

  it('DST 空档时间明确拒绝，不静默移位', () => {
    expect(() => toUTC('2026-03-08', '02:30', 'America/Chicago')).toThrow('夏令时空档')
  })

  it('DST 歧义时间必须明确选择较早/较晚偏移', () => {
    expect(() => toUTC('2026-11-01', '01:30', 'America/Chicago')).toThrow('歧义')
    const earlier = toUTC('2026-11-01', '01:30', 'America/Chicago', { disambiguation: 'EARLIER' })
    const later = toUTC('2026-11-01', '01:30', 'America/Chicago', { disambiguation: 'LATER' })
    expect(earlier).toBe('2026-11-01T06:30:00.000Z')
    expect(later).toBe('2026-11-01T07:30:00.000Z')
    expect(fmtLocal(earlier, 'America/Chicago')).toContain('01:30')
    expect(fmtLocal(later, 'America/Chicago')).toContain('01:30')
  })

  it('编辑后 rawTimeText 更新，历史记录包含修改前后时间', () => {
    const base = getState().events[0]
    const cross: RecruitmentEvent = {
      ...base, id: 'E-CROSS', type: 'INTERVIEW', startUtc: '2026-12-01T15:00:00.000Z', endUtc: '2026-12-01T17:00:00.000Z',
      timezone: 'Asia/Shanghai', rawTimeText: '2026-12-01 23:00–01:00', history: [],
    }
    saveManualEvent(cross)
    editEvent('E-CROSS', {
      title: '改标题不破坏跨日', startUtc: cross.startUtc, endUtc: cross.endUtc,
      rawTimeText: '2026-12-01 23:00–2026-12-02 01:00',
    })
    const after = getState().events.find(e => e.id === 'E-CROSS')!
    expect(after.endUtc! > after.startUtc).toBe(true)
    expect(after.rawTimeText).toContain('2026-12-02 01:00')
    const detail = after.history.at(-1)!.detail
    expect(detail).toContain(cross.startUtc)
    expect(detail).toContain(cross.endUtc!)
    expect(deadlineForType('DEADLINE', after.startUtc)).toBe(after.startUtc)
  })
})

describe('C2 containsDemoData 覆盖全部实体', () => {
  const formal = (): AppState => {
    const s = buildSeed()
    return {
      ...s, person: { ...s.person, isDemo: false }, facts: [], jobs: [], versions: [],
      applications: [], events: [], demoSeeded: false,
    }
  }
  it('全部正式数据为 false；任一演示岗位/申请/事件存在即为 true', () => {
    expect(buildFieldsExport(formal()).containsDemoData).toBe(false)
    const seed = buildSeed()
    expect(buildFieldsExport({ ...formal(), jobs: [seed.jobs[0]] }).containsDemoData).toBe(true)
    expect(buildFieldsExport({ ...formal(), applications: [seed.applications[0]] }).containsDemoData).toBe(true)
    expect(buildFieldsExport({ ...formal(), events: [seed.events[0]] }).containsDemoData).toBe(true)
  })
})

describe('C3 自报已投不携带回执证据', () => {
  it('传入回执引用也被清空，阶段推进正确且发出提示', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const a = createApplication('J1', 'V1')
    markSelfReported(a.id, 'receipt-123')
    const after = getState().applications.find(x => x.id === a.id)!
    expect(after.submissionState).toBe('SELF_REPORTED')
    expect(after.evidenceRef).toBe('')
    expect(after.progressStage).toBe('APPLIED')
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })
})

describe('C4 Content-Type 精确匹配', () => {
  const req = (contentType: string) => checkLocalRequest({
    method: 'POST', url: '/api/ai/notice-extract',
    headers: { host: 'localhost:8787', 'content-type': contentType },
  })
  it('application/json 与 charset 参数通过', () => {
    expect(req('application/json').ok).toBe(true)
    expect(req('application/json; charset=utf-8').ok).toBe(true)
  })
  it('jsonp/jsonx/text/json 均 415', () => {
    for (const t of ['application/jsonp', 'application/jsonx', 'text/json']) {
      const r = req(t)
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.status).toBe(415)
    }
  })
})

describe('C5 字体缓存按 URL 隔离且失败可重试', () => {
  afterEach(() => { vi.unstubAllGlobals() })
  const fontBuffer = () => {
    const buf = readFileSync(resolve(__dirname, '../public/fonts/NotoSansSC.ttf'))
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer
  }
  const version = (): ResumeVersion => getState().versions.find(v => v.id === 'V1')!
  const person = () => getState().person
  const response = (ok: boolean, body: ArrayBuffer, status = ok ? 200 : 500) => ({
    ok, status, arrayBuffer: async () => body,
  }) as unknown as Response

  it('首次 fetch 失败、第二次成功：可重试导出', async () => {
    let calls = 0
    vi.stubGlobal('fetch', vi.fn(async () => {
      calls++
      return calls === 1 ? response(false, new ArrayBuffer(0)) : response(true, fontBuffer())
    }))
    await expect(exportVersionPdf(version(), person(), '/fonts/c5-fetch-retry.ttf')).rejects.toThrow('字体加载失败')
    const bytes = await exportVersionPdf(version(), person(), '/fonts/c5-fetch-retry.ttf')
    expect(bytes.byteLength).toBeGreaterThan(1000)
  }, 60000)

  it('首次字体字节无效导致 embed 失败、第二次有效：可重试导出', async () => {
    let calls = 0
    vi.stubGlobal('fetch', vi.fn(async () => {
      calls++
      return response(true, calls === 1 ? new Uint8Array([1, 2, 3, 4]).buffer : fontBuffer())
    }))
    await expect(exportVersionPdf(version(), person(), '/fonts/c5-embed-retry.ttf')).rejects.toBeTruthy()
    const bytes = await exportVersionPdf(version(), person(), '/fonts/c5-embed-retry.ttf')
    expect(bytes.byteLength).toBeGreaterThan(1000)
  }, 60000)

  it('不同 fontUrl 不互相污染缓存', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      return url.includes('bad') ? response(false, new ArrayBuffer(0)) : response(true, fontBuffer())
    }))
    await expect(exportVersionPdf(version(), person(), '/fonts/c5-bad-url.ttf')).rejects.toThrow()
    const bytes = await exportVersionPdf(version(), person(), '/fonts/c5-good-url.ttf')
    expect(bytes.byteLength).toBeGreaterThan(1000)
  }, 60000)
})