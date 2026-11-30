// 招聘通知解析：本地规则引擎（非模型）。移植自 prototype/app.js 并增强。
// 红线：解析输出只是草稿，用户确认才落库；改期/取消沿用事件 id；不同公司同时刻绝不合并。
import type { EventType, RecruitmentEvent, EventChange, Job, Application } from './types'
import { newId, nowIso } from './store'
import { isValidDateStr, isValidTimeStr } from './aiGuardrails'

export interface NoticeDraft {
  type: EventType
  date: string
  time: string
  endTime?: string
  timezone: string
  startUtc: string
  endUtc?: string
  deadlineUtc?: string
  rawTimeText: string
  rawText: string
  messageId: string | null
  messageUid?: string
  link?: string
  companyHint?: string
  jobHint?: string
  isCancellation: boolean
  pendingQuestions: string[]
  // 阻塞确认项：未解决前不得入库（区别于仅提示的 pendingQuestions）。
  blockingQuestions?: string[]
  requiresManualCorrection?: boolean
}

export type ParseResult = { ok: true; draft: NoticeDraft } | { ok: false; error: string }

// HKT 与明确标注的中国标准时间按 UTC+8 处理；裸 CST 含义不确定，只作待确认占位。
export type DstDisambiguation = 'EARLIER' | 'LATER'

function wallClock(instant: number, timezone: string): { year: number; month: number; day: number; hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(instant))
  const value = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find(p => p.type === type)?.value ?? 0)
  return { year: value('year'), month: value('month'), day: value('day'), hour: value('hour'), minute: value('minute') }
}

function offsetAt(instant: number, timezone: string): number {
  const w = wallClock(instant, timezone)
  return Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute) - instant
}

export function toUTC(date: string, time: string, timezone: string, opts?: { disambiguation?: DstDisambiguation }): string {
  if (!isValidDateStr(date) || !isValidTimeStr(time)) {
    throw new RangeError(`日期/时间不合法：${date} ${time}`)
  }
  const [year, month, day] = date.split('-').map(Number)
  const [hour, minute] = time.split(':').map(Number)
  const target = Date.UTC(year, month - 1, day, hour, minute)
  const candidates = new Set<number>()
  for (const probe of [target - 86400e3, target, target + 86400e3]) {
    const offset = offsetAt(probe, timezone)
    const instant = target - offset
    const w = wallClock(instant, timezone)
    if (w.year === year && w.month === month && w.day === day && w.hour === hour && w.minute === minute) candidates.add(instant)
  }
  const list = [...candidates].sort((a, b) => a - b)
  if (!list.length) {
    throw new RangeError(`指定时区不存在该本地时间（夏令时空档）：${timezone} ${date} ${time}`)
  }
  if (list.length > 1) {
    if (!opts?.disambiguation) {
      throw new RangeError(`该本地时间在 ${timezone} 存在两个可能时刻（夏令时回拨歧义），请明确选择较早或较晚偏移：${date} ${time}`)
    }
    return new Date(opts.disambiguation === 'EARLIER' ? list[0] : list[list.length - 1]).toISOString()
  }
  return new Date(list[0]).toISOString()
}

export function toUtcRange(
  startDate: string, startTime: string, timezone: string,
  endDate?: string, endTime?: string, opts?: { disambiguation?: DstDisambiguation },
): { startUtc: string; endUtc?: string } {
  const startUtc = toUTC(startDate, startTime, timezone, opts)
  const endUtc = endTime ? toUTC(endDate || startDate, endTime, timezone, opts) : undefined
  if (endUtc && endUtc <= startUtc) throw new RangeError('结束时间必须晚于开始时间')
  return { startUtc, endUtc }
}

export function eventKey(company: string, jobTitle: string, type: EventType, startUtc: string): string {
  return [company, jobTitle, type, startUtc].join('|')
}

export function noticeSourceId(raw: string): string | null {
  const m = raw.match(/(?:通知编号|通知ID|编号|Message-ID|ID)[:：\s]*([A-Za-z0-9_@.-]{3,})/i)
  return m ? m[1] : null
}

// 真实消息唯一 ID（邮件 Message-ID / 消息唯一 ID）；与招聘事件 id、通知编号相互独立。
export function noticeMessageUid(raw: string): string | null {
  const m = raw.match(/(?:Message-ID|消息唯一ID|消息ID)\s*[:：]\s*<?([A-Za-z0-9_@.-]{3,})>?/i)
  return m ? m[1] : null
}

export function normalizeMatchText(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/[\s（）()【】\[\]「」『』·•\-—_/]/g, '')
}

// 通知公司/岗位提示只做规范化后的精确匹配；提示失败不得回退到唯一申请。
export function autoAssociateApplicationId(
  applications: Application[], jobs: Job[], companyHint?: string, jobHint?: string,
): string {
  const company = normalizeMatchText(companyHint ?? '')
  const title = normalizeMatchText(jobHint ?? '')
  if (!company && !title) return applications.length === 1 ? applications[0].id : ''
  const matched = applications.filter(a => {
    const job = jobs.find(j => j.id === a.jobId)
    if (!job) return false
    if (company && normalizeMatchText(job.company) !== company) return false
    if (title && normalizeMatchText(job.title) !== title) return false
    return true
  })
  return matched.length === 1 ? matched[0].id : ''
}

function normRaw(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function normDate(y: string, m: string, d: string): string {
  return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`
}

function findDate(raw: string, yearHint: number): { date: string; text: string } | null {
  let m = raw.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})/)
  if (m) return { date: normDate(m[1], m[2], m[3]), text: m[0] }
  m = raw.match(/(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日?/)
  if (m) return { date: normDate(m[1], m[2], m[3]), text: m[0] }
  m = raw.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*日?/)
  if (m) return { date: normDate(String(yearHint), m[1], m[2]), text: m[0] }
  return null
}

// 改期通知同时出现原时间与目标时间；只从最后一个改期语义之后的新时间解析。
const RESCHEDULE_TARGET_RE = /(?:调整至|调整到|调整为|改为|改到|改期至|改期为|延期至|延期到|推迟至|推迟到|延后至|变更至|变更为|rescheduled\s+to|moved\s+to|postponed\s+to|changed\s+to)/gi

function rescheduleTarget(raw: string): string | null {
  let last: RegExpExecArray | null = null
  let m: RegExpExecArray | null
  while ((m = RESCHEDULE_TARGET_RE.exec(raw)) !== null) last = m
  return last ? raw.slice(last.index + last[0].length) : null
}

function findTimes(raw: string): { start: string; end?: string; text: string } | null {
  const re = /(上午|下午|晚上|中午)?\s*(\d{1,2})[:：点](\d{2})?分?/g
  const found: { h: number; m: number; text: string }[] = []
  let m: RegExpExecArray | null
  while ((m = re.exec(raw)) !== null) {
    let h = parseInt(m[2], 10)
    const min = m[3] ? parseInt(m[3], 10) : 0
    if ((m[1] === '下午' || m[1] === '晚上') && h < 12) h += 12
    if (m[1] === '中午' && h < 11) h += 12
    if (h > 23 || min > 59) continue
    found.push({ h, m: min, text: m[0].trim() })
  }
  if (!found.length) return null
  const fmt = (x: { h: number; m: number }) => `${String(x.h).padStart(2, '0')}:${String(x.m).padStart(2, '0')}`
  const start = fmt(found[0])
  const second = found[1]
  const between = second && raw.slice(raw.indexOf(found[0].text) + found[0].text.length, raw.lastIndexOf(second.text))
  const isRange = second && between !== undefined && /^[\s\-–~—到至]*$/.test(between) && fmt(second) > start
  return { start, end: isRange ? fmt(second) : undefined, text: found[0].text + (isRange ? `–${second!.text}` : '') }
}

function detectType(raw: string): EventType | null {
  if (/面试|interview/i.test(raw)) return 'INTERVIEW'
  if (/笔试|written\s*test/i.test(raw)) return 'WRITTEN_TEST'
  if (/测评|评估测试|assessment|在线测试|OT\b/i.test(raw)) return 'ASSESSMENT'
  if (/材料|补交|补充文件/i.test(raw)) return 'MATERIAL'
  if (/截止|deadline/i.test(raw)) return 'DEADLINE'
  return null
}

export function detectTz(raw: string): { tz: string; assumed: boolean; warning?: string } {
  if (/\bHKT\b|香港时间/i.test(raw)) return { tz: 'Asia/Hong_Kong', assumed: false }
  if (/\bUTC\b|\bGMT\b|协调世界时/i.test(raw)) return { tz: 'UTC', assumed: false }
  if (/北京时间|中国标准时间|China Standard Time/i.test(raw)) return { tz: 'Asia/Shanghai', assumed: false }
  if (/\bCST\b/i.test(raw)) return {
    tz: 'Asia/Shanghai', assumed: true,
    warning: 'CST 可能指中国标准时间或美国中部时间，含义不明确；暂按北京时间（UTC+8）占位，请务必人工确认。',
  }
  return { tz: 'Asia/Shanghai', assumed: true }
}

export function parseNotice(rawInput: string): ParseResult {
  const raw = String(rawInput || '').trim()
  if (!raw) return { ok: false, error: '请粘贴通知文本。' }
  const type = detectType(raw)
  if (!type) return { ok: false, error: '无法识别事件类型（面试/笔试/测评/材料补交/截止）。请人工创建事件或补充通知原文。' }
  const rescheduleSegment = rescheduleTarget(raw)
  const dateSource = rescheduleSegment ?? raw
  const yearMatch = raw.match(/(\d{4})\s*(?:年|[-/])/)
  const d = findDate(dateSource, yearMatch ? Number(yearMatch[1]) : new Date().getFullYear())
  if (!d) {
    return {
      ok: false,
      error: rescheduleSegment !== null
        ? '已识别改期语义，但未能确定改期后的明确日期；请人工核对通知原文。'
        : '无法识别明确日期（需 YYYY-MM-DD 或 YYYY年M月D日）。仅“周五下午”等模糊表述会停在草稿，要求人工确认。',
    }
  }
  const t = findTimes(dateSource)
  if (!isValidDateStr(d.date) || (t && (!isValidTimeStr(t.start) || (t.end !== undefined && !isValidTimeStr(t.end))))) {
    return { ok: false, error: '日期/时间不合法，请人工核对原文' }
  }
  const isDeadlineLike = type === 'DEADLINE' || type === 'MATERIAL'
  if (!t && !isDeadlineLike) {
    return {
      ok: false,
      error: rescheduleSegment !== null
        ? '已识别改期语义，但未能确定改期后的明确时间（如 15:00）；请人工核对，不会沿用原时间。'
        : '识别到日期但缺少明确时间（如 15:00）。请补充时间后再解析，或人工创建事件。',
    }
  }
  const time = t ? t.start : '23:59'
  const { tz, assumed, warning } = detectTz(raw)
  let startUtc: string
  let endUtc: string | undefined
  try {
    startUtc = toUTC(d.date, time, tz)
    endUtc = t?.end ? toUTC(d.date, t.end, tz) : undefined
  } catch (e) {
    return { ok: false, error: `时间无法可靠转换：${(e as Error).message}。请人工创建事件或改用明确时区。` }
  }
  const linkM = raw.match(/https?:\/\/[^\s，。；）)]+/)
  const companyM = raw.match(/公司[:：]\s*([^\s，。；]+)/)
  const jobM = raw.match(/(?:岗位|职位)[:：]\s*([^\s，。；]+)/)
  const isCancellation = /取消|cancel/i.test(raw)
  const pendingQuestions: string[] = []
  if (assumed) pendingQuestions.push(warning ?? '通知未写明时区，暂按北京时间（UTC+8）处理，请确认。')
  if (!t && isDeadlineLike) pendingQuestions.push('未写明具体时刻，暂按当日 23:59 截止处理，请确认。')
  if (!linkM && (type === 'INTERVIEW' || type === 'ASSESSMENT' || type === 'WRITTEN_TEST')) pendingQuestions.push('未发现会议/测评链接，可稍后补充。')
  return {
    ok: true,
    draft: {
      type, date: d.date, time, endTime: t?.end, timezone: tz, startUtc, endUtc,
      deadlineUtc: isDeadlineLike ? startUtc : undefined,
      rawTimeText: `${d.text} ${t ? t.text : ''}`.trim(),
      rawText: raw, messageId: noticeSourceId(raw), messageUid: noticeMessageUid(raw) ?? undefined, link: linkM?.[0],
      companyHint: companyM?.[1], jobHint: jobM?.[1],
      isCancellation, pendingQuestions,
    },
  }
}

export type DedupDecision =
  | { kind: 'duplicate'; reason: string; event: RecruitmentEvent }
  | { kind: 'reschedule'; candidates: RecruitmentEvent[] }
  | { kind: 'cancel'; candidates: RecruitmentEvent[] }
  | { kind: 'conflict'; reason: string; event: RecruitmentEvent }
  | { kind: 'new' }

// 判重优先级：已处理历史重放 > 真实消息唯一 ID 冲突 > 同一申请内稳定来源 ID > 公司+岗位+类型+规范化 UTC。
// 先按 applicationId 隔离：不同申请（不同公司/岗位）的事件绝不互相判重或合并。
export function dedupDecision(events: RecruitmentEvent[], draft: NoticeDraft, company: string, jobTitle: string, applicationId: string | null): DedupDecision {
  const scoped = events.filter(e => (e.applicationId ?? null) === applicationId)
  const draftRaw = normRaw(draft.rawText)
  const uidReplay = !!draft.messageUid && scoped.some(e => e.status === 'CONFIRMED'
    && (e.sourceMessages ?? []).some(m => m.messageUid === draft.messageUid && normRaw(m.rawText) === draftRaw))

  // 1) 原文已处理：历史通知重放（仅限仍有效事件；已取消事件不参与判重，允许重新新建）。
  // 未关联申请时只有真实消息 UID 可作为跨事件依据，普通通知编号不得跨公司命中。
  const replayed = (applicationId !== null || uidReplay)
    ? scoped.find(e => e.status === 'CONFIRMED' && (
      normRaw(e.rawText) === draftRaw ||
      (e.sourceMessages ?? []).some(m => normRaw(m.rawText) === draftRaw)))
    : undefined
  if (replayed) {
    return { kind: 'duplicate', reason: '该通知原文已处理（历史通知重放），不会改回旧时间', event: replayed }
  }

  // 2) 真实消息唯一 ID 出现矛盾内容：按冲突处理，不猜测改期。
  if (draft.messageUid) {
    const priorUid = scoped.flatMap(e => (e.sourceMessages ?? []).filter(m => m.messageUid === draft.messageUid).map(m => ({ e, m })))[0]
    if (priorUid && normRaw(priorUid.m.rawText) !== draftRaw) {
      return { kind: 'conflict', reason: `消息唯一 ID ${draft.messageUid} 已处理过，但本次内容不同；请人工核对，不能当作改期通知`, event: priorUid.e }
    }
  }

  const active = events.filter(e => e.status === 'CONFIRMED' && (e.applicationId ?? null) === applicationId)
  // 普通通知编号只在已关联申请范围内有效；未关联时只认真实消息 UID。
  const sourceMessageId = applicationId ? draft.messageId : null
  const srcMatch = (sourceMessageId || draft.messageUid)
    ? active.find(e =>
        (sourceMessageId && (e.messageId === sourceMessageId ||
          e.sourceMessages?.some(m => m.messageId === sourceMessageId))) ||
        (draft.messageUid && e.sourceMessages?.some(m => m.messageUid === draft.messageUid)))
    : undefined

  // 取消：已关联时同来源 ID 优先；未关联时绝不做类型级跨公司匹配。
  if (draft.isCancellation) {
    if (srcMatch) return { kind: 'cancel', candidates: [srcMatch] }
    if (applicationId) return { kind: 'cancel', candidates: active.filter(e => e.type === draft.type) }
    if (draft.messageId && !draft.messageUid) return { kind: 'new' }
    return { kind: 'cancel', candidates: [] }
  }

  // 同来源 ID：时间和类型都相同才算重复；同类型不同时间 = 改期
  if (srcMatch) {
    if (srcMatch.type === draft.type && srcMatch.startUtc === draft.startUtc)
      return { kind: 'duplicate', reason: '相同来源 ID 与时间', event: srcMatch }
    if (srcMatch.type === draft.type)
      return { kind: 'reschedule', candidates: [srcMatch] }
    return { kind: 'new' }
  }

  // 未关联申请：不再按“同类型”猜测改期/取消候选，避免跨公司误合并
  if (!applicationId) return { kind: 'new' }

  // 精确判重，再按同类型给改期候选
  const key = eventKey(company, jobTitle, draft.type, draft.startUtc)
  const s = active.find(e => eventKey(company, jobTitle, e.type, e.startUtc) === key)
  if (s) return { kind: 'duplicate', reason: '同一公司/岗位/类型/规范化时间', event: s }
  const candidates = active.filter(e => e.type === draft.type)
  return candidates.length ? { kind: 'reschedule', candidates } : { kind: 'new' }
}

export function buildEvent(draft: NoticeDraft, applicationId: string | null, title: string): RecruitmentEvent {
  return {
    id: newId('E'), applicationId, messageId: draft.messageId, type: draft.type, title,
    startUtc: draft.startUtc, endUtc: draft.endUtc, deadlineUtc: draft.deadlineUtc,
    timezone: draft.timezone, rawTimeText: draft.rawTimeText, rawText: draft.rawText,
    link: draft.link, status: 'CONFIRMED',
    history: [{ at: nowIso(), action: 'CREATED', detail: '用户确认通知草稿后创建' }],
    sourceMessages: [{ messageId: draft.messageId, messageUid: draft.messageUid, rawText: draft.rawText, receivedAt: nowIso() }],
  }
}

export function rescheduleEvent(ev: RecruitmentEvent, draft: NoticeDraft): RecruitmentEvent {
  const change: EventChange = { at: nowIso(), action: 'RESCHEDULED', detail: `${ev.rawTimeText} → ${draft.rawTimeText}` }
  // 同一事件的多封邮件：改期通知追加进来源历史，不覆盖原消息
  const sources = ev.sourceMessages ?? [{ messageId: ev.messageId, rawText: ev.rawText, receivedAt: ev.history[0]?.at ?? '' }]
  return {
    ...ev, startUtc: draft.startUtc, endUtc: draft.endUtc, deadlineUtc: draft.deadlineUtc,
    timezone: draft.timezone, rawTimeText: draft.rawTimeText, rawText: draft.rawText,
    messageId: draft.messageId ?? ev.messageId, link: draft.link ?? ev.link,
    history: [...ev.history, change],
    sourceMessages: [...sources, { messageId: draft.messageId, messageUid: draft.messageUid, rawText: draft.rawText, receivedAt: nowIso() }],
  }
}

export function cancelEvent(ev: RecruitmentEvent, reason: string): RecruitmentEvent {
  return {
    ...ev, status: 'CANCELLED',
    history: [...ev.history, { at: nowIso(), action: 'CANCELLED', detail: reason }],
  }
}

export function fmtUtc(iso: string): string {
  return iso.slice(0, 16).replace('T', ' ') + ' UTC'
}

export function fmtLocal(iso: string, timezone: string): string {
  try {
    return new Intl.DateTimeFormat('zh-CN', { timeZone: timezone, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso))
  } catch {
    return fmtUtc(iso)
  }
}