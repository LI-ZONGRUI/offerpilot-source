// 通知解析/去重/改期测试：移植 prototype/tests.js 的 12 断言（T1–T9），并补充取消/中文日期/模糊时间用例。
// 全部使用虚构数据。
import { describe, it, expect } from 'vitest'
import { parseNotice, dedupDecision, toUTC, buildEvent, rescheduleEvent, cancelEvent, eventKey } from '../src/core/notice'
import type { RecruitmentEvent, Job, Application } from '../src/core/types'

const J1: Job = { id: 'J1', company: '示例智能科技（虚构）', title: 'Agent 开发工程师', region: '深圳', jdOriginal: '', sourceUrl: '', verified: true }
const J2: Job = { id: 'J2', company: '样例咨询（虚构）', title: '商业分析师', region: '上海', jdOriginal: '', sourceUrl: '', verified: true }
const A2: Application = { id: 'A2', jobId: 'J2', resumeVersionId: 'V0', submissionState: 'SELF_REPORTED', progressStage: 'WAITING', stageSource: 'MANUAL', history: [] }

function baseEvent(): RecruitmentEvent {
  return {
    id: 'E1', applicationId: 'A1', messageId: null, type: 'INTERVIEW', title: '面试',
    startUtc: '2026-11-26T07:00:00.000Z', timezone: 'Asia/Hong_Kong', rawTimeText: '2026-11-26 15:00 HKT',
    rawText: '面试 2026-11-26 15:00 HKT', status: 'CONFIRMED', history: [],
  }
}

function draft(raw: string) {
  const r = parseNotice(raw)
  if (!r.ok) throw new Error(`parse failed: ${r.error}`)
  return r.draft
}
const dec = (events: RecruitmentEvent[], raw: string, job: Job, appId = 'A1') =>
  dedupDecision(events, draft(raw), job.company, job.title, appId)

describe('通知去重（移植历史 12 断言）', () => {
  it('T1 重复导入（相同通知）判为重复', () => {
    const d = dec([baseEvent()], '面试 2026-11-26 15:00 HKT', J1)
    expect(d.kind).toBe('duplicate')
  })

  it('T2 措辞不同但同一面试判为重复', () => {
    const d = dec([baseEvent()], '面试 2026-11-26 15:00 HKT，腾讯会议链接 abc（虚构）', J1)
    expect(d.kind).toBe('duplicate')
  })

  it('T3 同一来源 ID 但时间不同判为改期，候选为原事件', () => {
    const e = { ...baseEvent(), messageId: 'N-100' }
    const d = dec([e], '面试 2026-12-01 09:00 HKT 通知编号 N-100', J1)
    expect(d.kind).toBe('reschedule')
    if (d.kind === 'reschedule') expect(d.candidates.map(c => c.id)).toEqual(['E1'])
  })

  it('T4 不同公司同一时间不合并（判为新建），原公司事件不受影响', () => {
    const events = [baseEvent()]
    const d = dec(events, '面试 2026-11-26 15:00 HKT', J2, 'A2')
    expect(d.kind).toBe('new')
    expect(events.length).toBe(1)
  })

  it('T5 同公司不同岗位同一时间不合并', () => {
    const JX: Job = { ...J1, id: 'JX', title: '算法实习生（虚构）' }
    const d = dec([baseEvent()], '面试 2026-11-26 15:00 HKT', JX, 'AX')
    expect(d.kind).toBe('new')
  })

  it('T6 改期识别为 reschedule 且候选为原事件；更新沿用 id 不新建', () => {
    const e = baseEvent()
    const d = dec([e], '面试 2026-11-27 15:00 HKT', J1)
    expect(d.kind).toBe('reschedule')
    if (d.kind !== 'reschedule') return
    expect(d.candidates.some(c => c.id === 'E1')).toBe(true)
    const updated = rescheduleEvent(e, draft('面试 2026-11-27 15:00 HKT'))
    expect(updated.id).toBe('E1')
    expect(updated.startUtc).toBe('2026-11-27T07:00:00.000Z')
    expect(updated.history.some(h => h.action === 'RESCHEDULED')).toBe(true)
  })

  it('T7 多个同类事件时返回多个候选供用户确认', () => {
    const e2: RecruitmentEvent = { ...baseEvent(), id: 'E2', startUtc: '2026-11-28T02:00:00.000Z', rawTimeText: '2026-11-28 10:00' }
    const d = dec([baseEvent(), e2], '面试 2026-11-29 15:00 HKT', J1)
    expect(d.kind).toBe('reschedule')
    if (d.kind === 'reschedule') expect(d.candidates.length).toBe(2)
  })

  it('T8 时区规范化：HKT 15:00 = UTC 07:00，不同写法同一时刻判重', () => {
    expect(toUTC('2026-11-26', '15:00', 'Asia/Hong_Kong')).toBe('2026-11-26T07:00:00.000Z')
    const d = dec([baseEvent()], '面试 2026-11-26 07:00 UTC', J1)
    expect(d.kind).toBe('duplicate')
  })

  it('T9 无冲突时新建事件', () => {
    const d = dec([], '笔试 2026-11-30 10:00 CST', J2, 'A2')
    expect(d.kind).toBe('new')
    const e = buildEvent(draft('笔试 2026-11-30 10:00 CST'), A2.id, '笔试')
    expect(e.applicationId).toBe('A2')
    expect(e.startUtc).toBe('2026-11-30T02:00:00.000Z')
    expect(e.status).toBe('CONFIRMED')
  })
})

describe('EVT-01 与增强能力', () => {
  it('保留原始时间文字＋IANA 时区＋UTC 三件套', () => {
    const d = draft('面试 2026-11-26 15:00 HKT')
    expect(d.rawTimeText).toContain('2026-11-26')
    expect(d.timezone).toBe('Asia/Hong_Kong')
    expect(d.startUtc).toBe('2026-11-26T07:00:00.000Z')
  })

  it('仅“周五下午”等模糊表述停在草稿（解析失败，要求人工确认）', () => {
    const r = parseNotice('面试安排在周五下午，请准时参加')
    expect(r.ok).toBe(false)
  })

  it('有日期无时间的面试通知停在草稿', () => {
    const r = parseNotice('面试 2026-11-26，具体时间另行通知')
    expect(r.ok).toBe(false)
  })

  it('中文日期＋下午时间可解析', () => {
    const r = parseNotice('定于2026年12月1日下午3点面试（北京时间）')
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.draft.startUtc).toBe('2026-12-01T07:00:00.000Z')
      expect(r.draft.timezone).toBe('Asia/Shanghai')
    }
  })

  it('未写时区时默认北京时间并产生待确认问题', () => {
    const r = parseNotice('面试 2026-12-01 15:00')
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.draft.pendingQuestions.some(q => q.includes('时区'))).toBe(true)
  })

  it('取消通知识别为 cancel 并给出候选；取消沿用 id 且留痕', () => {
    const e = baseEvent()
    const d = dec([e], '原定面试 2026-11-26 15:00 HKT 因故取消', J1)
    expect(d.kind).toBe('cancel')
    if (d.kind !== 'cancel') return
    expect(d.candidates[0].id).toBe('E1')
    const cancelled = cancelEvent(e, '取消通知')
    expect(cancelled.id).toBe('E1')
    expect(cancelled.status).toBe('CANCELLED')
    expect(cancelled.history.some(h => h.action === 'CANCELLED')).toBe(true)
  })

  it('已取消事件不再参与判重（同时间新通知可新建）', () => {
    const e = cancelEvent(baseEvent(), 'x')
    const d = dec([e], '面试 2026-11-26 15:00 HKT', J1)
    expect(d.kind).toBe('new')
  })

  it('提取链接与通知编号', () => {
    const d = draft('面试 2026-12-02 15:00 HKT https://meeting.example.invalid/123 通知编号 N-2001')
    expect(d.link).toBe('https://meeting.example.invalid/123')
    expect(d.messageId).toBe('N-2001')
  })

  it('时间区间解析（15:00–17:00）', () => {
    const d = draft('笔试 2026-11-30 15:00–17:00 CST')
    expect(d.startUtc).toBe('2026-11-30T07:00:00.000Z')
    expect(d.endUtc).toBe('2026-11-30T09:00:00.000Z')
  })

  it('截止类通知无具体时刻按 23:59 处理并提示确认', () => {
    const r = parseNotice('材料补交截止 2026-12-05')
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.draft.type).toBe('MATERIAL')
      expect(r.draft.deadlineUtc).toBeDefined()
      expect(r.draft.pendingQuestions.some(q => q.includes('23:59'))).toBe(true)
    }
  })

  it('eventKey 不同公司同时刻键不同', () => {
    const k1 = eventKey(J1.company, J1.title, 'INTERVIEW', '2026-11-26T07:00:00.000Z')
    const k2 = eventKey(J2.company, J2.title, 'INTERVIEW', '2026-11-26T07:00:00.000Z')
    expect(k1).not.toBe(k2)
  })
})