// 真实 PDF 导出：pdf-lib（MIT）＋内嵌 Noto Sans SC（OFL）子集。
// 内容来自已审核冻结的 ResumeVersion（reviewedContent 优先于快照原文），不读事实库最新值。
import { PDFArray, PDFDocument, PDFName, PDFString, rgb } from 'pdf-lib'
import fontkit from '@pdf-lib/fontkit'
import type { ResumeVersion, PersonBasic, FactType } from './types'
import { containsContact, ExportBlockedError, redactContactText } from './exportPrivacy'

const SECTION_ORDER: { type: FactType; zh: string; en: string }[] = [
  { type: 'ACADEMIC', zh: '教育背景', en: 'Education' },
  { type: 'INTERNSHIP', zh: '实习经历', en: 'Internship Experience' },
  { type: 'EMPLOYMENT', zh: '工作经历', en: 'Work Experience' },
  { type: 'PROJECT', zh: '项目经历', en: 'Projects' },
  { type: 'RESEARCH', zh: '科研经历', en: 'Research' },
  { type: 'COMPETITION', zh: '竞赛获奖', en: 'Awards' },
  { type: 'SKILL', zh: '技能证书', en: 'Skills' },
  { type: 'OTHER', zh: '其他', en: 'Other' },
]

const fontPromises = new Map<string, Promise<ArrayBuffer>>()
function loadFont(fontUrl: string): Promise<ArrayBuffer> {
  let cached = fontPromises.get(fontUrl)
  if (!cached) {
    cached = fetch(fontUrl).then(r => {
      if (!r.ok) throw new Error(`字体加载失败（${r.status}）：${fontUrl}`)
      return r.arrayBuffer()
    }).catch(e => {
      fontPromises.delete(fontUrl)
      throw e
    })
    fontPromises.set(fontUrl, cached)
  }
  return cached
}

export function effectiveText(v: ResumeVersion, factId: string, original: string): string {
  const r = v.reviewedContent?.find(x => x && x.factId === factId && x.revision > 0 && x.decision !== 'REJECTED')
  return r && typeof r.finalText === 'string' && r.finalText.trim() ? r.finalText : original
}

export interface PdfExportOptions {
  // 联系方式属于敏感字段：默认不写入 PDF，只有用户在网申字段页明确授权后才导出。
  contactAuthorized?: boolean
  // 当前岗位：版本归属与岗位不一致时拒绝导出，避免跨岗位借用旧版本。
  jobId?: string
}

export async function exportVersionPdf(
  v: ResumeVersion,
  person: PersonBasic,
  fontUrl = '/fonts/NotoSansSC.ttf',
  fontBytesOverride?: ArrayBuffer,
  options?: PdfExportOptions,
): Promise<Uint8Array> {
  if (options?.jobId && v.jobId !== options.jobId) {
    throw new ExportBlockedError('该简历版本不属于当前岗位，已阻止导出。')
  }
  const fontBytes = fontBytesOverride ?? await loadFont(fontUrl)
  // 优先使用版本冻结时的个人信息；旧版本无快照时回退当前 person。
  const personData = v.personSnapshot ?? person
  const doc = await PDFDocument.create()
  doc.registerFontkit(fontkit)
  let font
  try {
    font = await doc.embedFont(fontBytes, { subset: true })
  } catch (e) {
    if (!fontBytesOverride) fontPromises.delete(fontUrl)
    throw e
  }
  doc.setTitle(redactContactText(`${v.name}（${v.id}）`))
  doc.setCreator('OfferPilot v0.1')

  const W = 595.28, H = 841.89 // A4
  const M = 44
  const maxW = W - M * 2
  const color = rgb(0.11, 0.14, 0.2)
  const muted = rgb(0.4, 0.44, 0.52)

  let page = doc.addPage([W, H])
  let y = H - M
  // 正文文本影子副本：保存前整体复查，仍含联系方式则阻止导出。
  const bodyAudit: string[] = []

  const addLink = (url: string, x: number, bottom: number, width: number, height: number) => {
    const ctx = doc.context
    const ref = ctx.register(ctx.obj({
      Type: 'Annot',
      Subtype: 'Link',
      Rect: [x, bottom, x + width, bottom + height],
      Border: [0, 0, 0],
      A: { Type: 'Action', S: 'URI', URI: PDFString.of(url) },
    }))
    const annots = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray)
    if (annots) annots.push(ref)
    else page.node.set(PDFName.of('Annots'), ctx.obj([ref]))
  }

  const ensure = (needed: number) => {
    if (y - needed < M) { page = doc.addPage([W, H]); y = H - M }
  }
  const widthOf = (t: string, size: number) => font.widthOfTextAtSize(t, size)
  // 英文技术词不能被逐字拆开（如 Function Calling / LangGraph）；中文仍可逐字换行。
  const unitsOf = (text: string): string[] => (
    text.match(/[\u3400-\u9fff\u3000-\u303f\uff00-\uffef]|[A-Za-z0-9][A-Za-z0-9_./+#@%&:’'()-]*|\s+|./gu) ?? []
  )
  const wrap = (text: string, size: number, width = maxW): string[] => {
    const lines: string[] = []
    for (const para of text.split('\n')) {
      if (!para.trim()) { lines.push(''); continue }
      let line = ''
      for (const unit of unitsOf(para)) {
        if (!line && /^\s+$/.test(unit)) continue
        if (widthOf(line + unit, size) <= width) { line += unit; continue }
        if (line.trim()) { lines.push(line.trimEnd()); line = '' }
        if (/^\s+$/.test(unit)) continue
        if (widthOf(unit, size) > width) {
          for (const ch of unit) {
            if (line && widthOf(line + ch, size) > width) { lines.push(line); line = '' }
            line += ch
          }
        } else {
          line = unit
        }
      }
      if (line.trim()) lines.push(line.trimEnd())
    }
    return lines
  }
  const draw = (
    text: string,
    size: number,
    opts?: { color?: ReturnType<typeof rgb>; gap?: number; indent?: number; width?: number; redact?: boolean },
  ) => {
    for (const para of text.split('\n')) {
      const bullet = /^\s*[-•·*]\s+/.test(para)
      const content = bullet ? para.replace(/^\s*[-•·*]\s+/, '• ') : para.trimEnd()
      // 正文永远不允许夹带联系方式；只有获得授权的头部联系行可关闭脱敏。
      const safe = opts?.redact === false ? content : redactContactText(content)
      if (opts?.redact !== false) bodyAudit.push(safe)
      const indent = (opts?.indent ?? 0) + (bullet ? 8 : 0)
      const lines = safe.trim() ? wrap(safe, size, (opts?.width ?? maxW) - indent) : ['']
      for (const line of lines) {
        ensure(size + 4)
        page.drawText(line, { x: M + indent, y: y - size, size, font, color: opts?.color ?? color })
        for (const m of line.matchAll(/https?:\/\/[^\s，。；;、）)】]+/g)) {
          const url = m[0]
          const start = M + indent + widthOf(line.slice(0, m.index ?? 0), size)
          addLink(url, start, y - size - 2, widthOf(url, size), size + 4)
        }
        y -= size + (opts?.gap ?? 3)
      }
    }
  }

  draw(personData.name || '（姓名）', 18, { gap: 5 })
  const contactAuthorized = options?.contactAuthorized === true
  // 联系方式不是简历事实：授权后优先使用当前资料，避免版本冻结后补填的电话仍被漏掉。
  const contact = [
    redactContactText(personData.school),
    redactContactText(personData.degree),
    contactAuthorized ? (person.email || personData.email) : '',
    contactAuthorized ? (person.phone || personData.phone) : '',
  ].filter(Boolean).join(' · ')
  if (contact) draw(contact, 8.5, { color: muted, gap: 2.5, redact: false })
  if (personData.expectedGraduation) draw(`${v.lang === 'zh' ? '预计毕业' : 'Expected graduation'} ${personData.expectedGraduation}`, 8.5, { color: muted, gap: 2.5 })
  if (personData.jobIntention) draw(`${v.lang === 'zh' ? '求职意向' : 'Target'}：${personData.jobIntention}`, 8.5, { color: muted, gap: 2.5 })
  y -= 4

  for (const sec of SECTION_ORDER) {
    // 语言成绩属于教育凭证：并入教育段，避免只剩它在第二页形成孤页。
    const items = v.contentSnapshot.filter(f => (
      sec.type === 'ACADEMIC'
        ? f.type === 'ACADEMIC' || (f.type === 'SKILL' && /语言/.test(f.title))
        : sec.type === 'SKILL'
          ? f.type === 'SKILL' && !/语言/.test(f.title)
          : f.type === sec.type
    ))
    if (!items.length) continue
    ensure(items.length ? 34 + 28 : 34)
    draw(v.lang === 'zh' ? sec.zh : sec.en, 11, { gap: 2 })
    page.drawLine({ start: { x: M, y: y + 2 }, end: { x: W - M, y: y + 2 }, thickness: 0.6, color })
    y -= 3
    for (const f of items) {
      ensure(28)
      const head = redactContactText(f.title)
      const date = redactContactText(f.dateRange)
      const headW = widthOf(head, 10)
      const dateW = date ? widthOf(date, 8.5) : 0
      if (date && headW + dateW + 12 <= maxW) {
        page.drawText(head, { x: M, y: y - 10, size: 10, font, color })
        page.drawText(date, { x: W - M - dateW, y: y - 10, size: 8.5, font, color: muted })
        y -= 14
      } else {
        draw(head, 10, { gap: 1 })
        if (date) draw(date, 8.5, { color: muted, gap: 1.5 })
      }
      if (f.org) draw(f.org, 8.5, { color: muted, gap: 2 })
      const bodyText = effectiveText(v, f.factId, f.text)
        .split('\n')
        .filter(line => line.trim() !== f.title.trim())
        .join('\n')
      draw(bodyText, 9.5, { gap: 2 })
      y -= 2
    }
    y -= 2
  }

  // 旧版本未冻结个人信息：PDF 内明确标注回退来源，避免被当作当初投递文件复现。
  if (!v.personSnapshot) {
    y -= 8
    draw(
      v.lang === 'zh'
        ? '注：此历史版本未冻结个人信息，姓名/学校等取自当前资料，不能作为当初投递文件的完整复现。'
        : 'Note: this historical version did not freeze personal details; name/school are taken from current data and do not fully reproduce the submitted file.',
      8, { color: muted },
    )
  }

  // 兜底：正文任何一行仍含联系方式即视为无法保证安全，拒绝生成文件。
  if (bodyAudit.some(line => containsContact(line))) {
    throw new ExportBlockedError('PDF 正文中检测到无法安全脱敏的联系方式，已阻止导出。')
  }

  return doc.save()
}

export function downloadPdf(bytes: Uint8Array, fileName: string) {
  const buf = new ArrayBuffer(bytes.byteLength)
  new Uint8Array(buf).set(bytes)
  const blob = new Blob([buf], { type: 'application/pdf' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  a.click()
  URL.revokeObjectURL(url)
}