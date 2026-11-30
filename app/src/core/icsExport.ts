import type { RecruitmentEvent } from './types'
import { containsContact, ExportBlockedError, redactContactText } from './exportPrivacy'

// ICS 没有合法的联系方式区域：任何字段脱敏后仍含联系方式都必须阻止导出。
function safeIcsText(label: string, raw: string): string {
  const cleaned = redactContactText(raw)
  if (containsContact(cleaned)) {
    throw new ExportBlockedError(`日历事件的${label}中检测到无法安全脱敏的联系方式，已阻止导出。`)
  }
  return cleaned
}

function icsDate(iso: string): string {
  return new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
}

function escapeText(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;')
}

function foldLine(line: string): string {
  const encoder = new TextEncoder()
  let current = ''
  let bytes = 0
  const out: string[] = []
  for (const char of line) {
    const size = encoder.encode(char).length
    if (bytes + size > 75) {
      out.push(current)
      current = ` ${char}`
      bytes = 1 + size
    } else {
      current += char
      bytes += size
    }
  }
  out.push(current)
  return out.join('\r\n')
}

export function buildIcs(events: RecruitmentEvent[], now = new Date()): string {
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//OfferPilot//Schedule//ZH-CN',
    'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
  ]
  for (const event of events) {
    const end = event.endUtc ?? new Date(new Date(event.startUtc).getTime() + 3600e3).toISOString()
    const latest = event.history.at(-1)?.at ?? now.toISOString()
    lines.push(
      'BEGIN:VEVENT',
      `UID:${event.id}@offerpilot.local`,
      `DTSTAMP:${icsDate(now.toISOString())}`,
      `DTSTART:${icsDate(event.startUtc)}`,
      `DTEND:${icsDate(end)}`,
      `SUMMARY:${escapeText(safeIcsText('标题', `${event.isDemo ? '[演示] ' : ''}${event.title}`))}`,
      `DESCRIPTION:${escapeText(safeIcsText('详情', `${event.rawTimeText}（${event.timezone}）\n${event.rawText}`))}`,
      `STATUS:${event.status === 'CANCELLED' ? 'CANCELLED' : 'CONFIRMED'}`,
      `SEQUENCE:${event.history.length}`,
      `LAST-MODIFIED:${icsDate(latest)}`,
    )
    if (event.link) {
      const link = safeIcsText('链接', event.link)
      lines.push(`URL:${link}`, `LOCATION:${escapeText(link)}`)
    }
    lines.push('END:VEVENT')
  }
  lines.push('END:VCALENDAR')
  return `${lines.map(foldLine).join('\r\n')}\r\n`
}
