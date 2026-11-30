// 统一导出隐私策略：任何用户可下载文件都必须先经过本层。
// 联系方式只允许出现在明确的 person 联系字段或 PDF 头部；正文、来源摘要、证据一律脱敏。
// 覆盖国际区号（+1 / +852 / +86）、空格、连字符、括号、全角字符；不触碰 40,000、1,200、93%、日期与链接。
// 无法可靠保证安全时抛出 ExportBlockedError，由调用方阻止下载。

export const CONTACT_REDACTED = '[联系方式已隐藏]'

export class ExportBlockedError extends Error {
  constructor(message = '检测到无法安全脱敏的联系方式，已阻止下载。请先在所有资料中删除该联系方式，或仅在个人资料电话 / 邮箱字段中保留。') {
    super(message)
    this.name = 'ExportBlockedError'
  }
}

// 全角/兼容字符按 1:1 归一化，索引可直接映射回原文。
const NORMALIZE: Record<string, string> = {
  '—': '-', '–': '-', '−': '-', '　': ' ', '。': '.', '、': ',', '：': ':',
}

function normalize(text: string): string {
  let out = ''
  for (const ch of text) {
    const mapped = NORMALIZE[ch]
    if (mapped) { out += mapped; continue }
    const code = ch.charCodeAt(0)
    // 全角 ASCII（U+FF01–U+FF5E）与全角空格（U+3000）按宽度折叠为半角。
    if (code === 0x3000) out += ' '
    else if (code >= 0xff01 && code <= 0xff5e) out += String.fromCharCode(code - 0xfee0)
    else out += ch
  }
  return out
}

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g
// 国际区号：+ 后 7–15 位数字，允许空格 / 连字符 / 括号 / 点分隔。
const INTL_PHONE_RE = /(?<![\d+])\+(?=[\d\s().-]{7,24})(?:\d[\s().-]*){6,14}\d(?!\d)/g
// 北美无 + 前缀：3-3-4（连字符或点）。
const US_PHONE_RE = /(?<!\d)\d{3}[-.]\d{3}[-.]\d{4}(?!\d)/g
// 括号区号： (415) 555-0132
const PAREN_PHONE_RE = /(?<!\d)\(\d{2,4}\)[\s-]*\d{3,4}[\s-]\d{4}(?!\d)/g
// 中国大陆手机号：可带 +86，允许空格/短横线分隔。
const CN_MOBILE_RE = /(?<!\d)(?:\+?86[\s-]?)?1[3-9]\d[\s-]?\d{4}[\s-]?\d{4}(?!\d)/g
// 中国大陆固话：区号 0xx/0xxx + 7–8 位号码。
const CN_LANDLINE_RE = /(?<!\d)(?:\+?86[\s-]?)?0\d{2,3}[\s-]?\d{7,8}(?!\d)/g

const CONTACT_PATTERNS = [EMAIL_RE, INTL_PHONE_RE, US_PHONE_RE, PAREN_PHONE_RE, CN_MOBILE_RE, CN_LANDLINE_RE]

interface Span { start: number; end: number }

function findSpans(text: string): Span[] {
  if (!text) return []
  const norm = normalize(text)
  const spans: Span[] = []
  for (const re of CONTACT_PATTERNS) {
    re.lastIndex = 0
    for (const m of norm.matchAll(re)) {
      if (m.index === undefined) continue
      spans.push({ start: m.index, end: m.index + m[0].length })
    }
  }
  spans.sort((a, b) => a.start - b.start || a.end - b.end)
  const merged: Span[] = []
  for (const s of spans) {
    const last = merged[merged.length - 1]
    if (last && s.start <= last.end) last.end = Math.max(last.end, s.end)
    else merged.push({ ...s })
  }
  return merged
}

export function redactContactText(text: string): string {
  if (!text) return text
  const spans = findSpans(text)
  if (!spans.length) return text
  let out = ''
  let cursor = 0
  for (const s of spans) {
    out += text.slice(cursor, s.start) + CONTACT_REDACTED
    cursor = s.end
  }
  return out + text.slice(cursor)
}

export function containsContact(text: string): boolean {
  return findSpans(text).length > 0
}

// 证据只输出必要的脱敏摘要，不整段转出原始来源文本。
export function contactSafeSummary(text: string, max = 120): string {
  const compact = redactContactText(text ?? '').replace(/\s+/g, ' ').trim()
  return compact.length > max ? `${compact.slice(0, max)}…` : compact
}

export interface ExportPrivacyOptions {
  contactAuthorized?: boolean
}

// 只有 person / personSnapshot 下的 email、phone 是许可的联系字段。
function isLicensedContactPath(path: string[]): boolean {
  const key = path[path.length - 1]
  const parent = path[path.length - 2]
  return (key === 'email' || key === 'phone') && (parent === 'person' || parent === 'personSnapshot')
}

function sanitize(value: unknown, authorized: boolean): unknown {
  const walk = (node: unknown, path: string[]): unknown => {
    if (typeof node === 'string') {
      if (authorized && isLicensedContactPath(path)) return node
      return redactContactText(node)
    }
    if (Array.isArray(node)) return node.map((item, i) => walk(item, [...path, String(i)]))
    if (node && typeof node === 'object') {
      const out: Record<string, unknown> = {}
      for (const [key, child] of Object.entries(node as Record<string, unknown>)) {
        out[key] = walk(child, [...path, key])
      }
      return out
    }
    return node
  }
  return walk(value, [])
}

// 兜底校验：脱敏后对象中除许可联系字段外仍有联系方式即视为无法保证安全，拒绝导出。
export function assertExportObjectSafe<T>(value: T, opts?: ExportPrivacyOptions): T {
  const authorized = opts?.contactAuthorized === true
  const walk = (node: unknown, path: string[]): void => {
    if (typeof node === 'string') {
      if (authorized && isLicensedContactPath(path)) return
      if (containsContact(node)) throw new ExportBlockedError()
      return
    }
    if (Array.isArray(node)) { node.forEach((item, i) => walk(item, [...path, String(i)])); return }
    if (node && typeof node === 'object') {
      for (const [key, child] of Object.entries(node as Record<string, unknown>)) walk(child, [...path, key])
    }
  }
  walk(value, [])
  return value
}

// 对任意导出对象做深度脱敏；未授权时许可字段同样脱敏。结果必须通过兜底校验。
export function sanitizeExportPayload<T>(value: T, opts?: ExportPrivacyOptions): T {
  const authorized = opts?.contactAuthorized === true
  const cleaned = sanitize(value, authorized) as T
  return assertExportObjectSafe(cleaned, opts)
}

export function stringifySanitizedExport(value: unknown, opts?: ExportPrivacyOptions): string {
  return JSON.stringify(sanitizeExportPayload(value, opts), null, 2)
}
