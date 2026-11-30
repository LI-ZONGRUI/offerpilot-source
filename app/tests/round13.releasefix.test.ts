// 发布前修复：改期双日期取目标时间；普通单日期解析不回归。
import { describe, it, expect } from 'vitest'
import { parseNotice } from '../src/core/notice'

describe('改期通知：优先目标日期时间', () => {
  it('中文“原定 X 调整至 Y”提取 Y，原日期仅保留在原文', () => {
    const raw = '面试原定 2026 年 12 月 5 日 15:00，调整至 12 月 6 日 15:00（HKT）'
    const r = parseNotice(raw)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.draft.date).toBe('2026-12-06')
    expect(r.draft.startUtc).toBe('2026-12-06T07:00:00.000Z')
    expect(r.draft.rawText).toContain('12 月 5 日')
    expect(r.draft.rawTimeText).not.toContain('12 月 5 日')
  })

  it('英文“originally X, rescheduled to Y”提取 Y', () => {
    const raw = 'Interview originally 2026-12-05 15:00 HKT, rescheduled to 2026-12-06 15:00 HKT'
    const r = parseNotice(raw)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.draft.date).toBe('2026-12-06')
    expect(r.draft.startUtc).toBe('2026-12-06T07:00:00.000Z')
  })

  it('改期后缺少明确时间时进入人工确认，不沿用原时间', () => {
    const r = parseNotice('面试原定 2026-12-05 15:00 HKT，调整至 2026-12-06，具体时间待定')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toContain('不会沿用原时间')
  })

  it('普通单日期通知解析不回归', () => {
    const r = parseNotice('面试 2026-12-05 15:00 HKT')
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.draft.date).toBe('2026-12-05')
    expect(r.draft.startUtc).toBe('2026-12-05T07:00:00.000Z')
  })
})