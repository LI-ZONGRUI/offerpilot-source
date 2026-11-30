// 真实文件导入：PDF（pdfjs-dist，Apache-2.0）与 DOCX（mammoth，BSD-2-Clause）。
// 全部在浏览器/本机内存中处理，不上传任何外部服务。
export type ExtractResult =
  | { ok: true; text: string; kind: 'pdf' | 'docx'; pages?: number }
  | { ok: false; error: string; suggestion: string }

const FALLBACK = '可改用「粘贴简历文本」或「手动新增」录入。'

export async function extractFileText(fileName: string, data: ArrayBuffer): Promise<ExtractResult> {
  const lower = fileName.toLowerCase()
  if (lower.endsWith('.pdf')) return extractPdf(data)
  if (lower.endsWith('.docx')) return extractDocx(data)
  if (lower.endsWith('.doc')) {
    return { ok: false, error: '旧版 .doc 格式不支持（仅支持 .docx）。', suggestion: '请用 Word/WPS 另存为 .docx 后重试。' + FALLBACK }
  }
  return { ok: false, error: `不支持的文件类型：${fileName}`, suggestion: '仅支持 PDF 与 DOCX。' + FALLBACK }
}

async function extractPdf(data: ArrayBuffer): Promise<ExtractResult> {
  try {
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
    if (typeof window !== 'undefined' && !pdfjs.GlobalWorkerOptions.workerSrc) {
      const worker = await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')
      pdfjs.GlobalWorkerOptions.workerSrc = worker.default
    }
    const doc = await pdfjs.getDocument({ data: new Uint8Array(data), isEvalSupported: false }).promise
    const parts: string[] = []
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i) as unknown as {
        getTextContent(): Promise<{ items: { str: string; transform: number[] }[] }>
        getAnnotations(): Promise<{ url?: string; rect?: number[] }[]>
      }
      const tc = await page.getTextContent()
      // 按 y 坐标聚行，保留阅读顺序；同页文本行拼接
      const lines = new Map<number, { x: number; str: string }[]>()
      for (const item of tc.items) {
        if (!item.str || !item.str.trim()) continue
        const y = Math.round(item.transform[5])
        const bucket = [...lines.keys()].find(k => Math.abs(k - y) <= 2) ?? y
        lines.set(bucket, [...(lines.get(bucket) ?? []), { x: item.transform[4], str: item.str }])
      }
      const entries = [...lines.entries()].sort((a, b) => b[0] - a[0])
      const ordered = entries.map(([, items]) => items.sort((a, b) => a.x - b.x).map(x => x.str).join(' '))
      // 简历里的项目链接常是 PDF 链接注释而非文本；按纵向位置并回最近一行，避免项目丢失仓库地址。
      const links = (await page.getAnnotations())
        .map(a => ({ url: (a as { url?: string }).url ?? '', y: ((a.rect?.[1] ?? 0) + (a.rect?.[3] ?? 0)) / 2 }))
        .filter(a => /^https?:\/\//i.test(a.url))
      for (const link of links) {
        let best = -1
        let bestDy = Infinity
        entries.forEach(([ly], li) => {
          const dy = Math.abs(ly - link.y)
          if (dy < bestDy) { best = li; bestDy = dy }
        })
        if (best >= 0 && bestDy <= 12 && !ordered[best].includes(link.url)) {
          ordered[best] = `${ordered[best]} ${link.url}`
        }
      }
      parts.push(ordered.join('\n'))
    }
    const text = parts.join('\n').trim()
    const meaningful = text.replace(/\s/g, '')
    if (meaningful.length < 20) {
      return { ok: false, error: '该 PDF 没有可读取的文本层（可能是扫描版/图片版简历）。本轮不做 OCR。', suggestion: FALLBACK }
    }
    return { ok: true, text, kind: 'pdf', pages: doc.numPages }
  } catch (e) {
    const name = (e as { name?: string })?.name ?? ''
    const msg = (e as Error)?.message ?? String(e)
    if (name === 'PasswordException' || /password/i.test(msg)) {
      return { ok: false, error: '该 PDF 已加密，需要密码才能读取。', suggestion: '请先解除密码后重试。' + FALLBACK }
    }
    if (name === 'InvalidPDFException' || /invalid pdf/i.test(msg)) {
      return { ok: false, error: 'PDF 文件损坏或不是有效 PDF。', suggestion: FALLBACK }
    }
    return { ok: false, error: `PDF 解析失败：${msg}`, suggestion: '复杂排版可能无法完整提取。' + FALLBACK }
  }
}

async function extractDocx(data: ArrayBuffer): Promise<ExtractResult> {
  try {
    const mammoth = await import('mammoth')
    const input = typeof Buffer !== 'undefined'
      ? { buffer: Buffer.from(data) }
      : { arrayBuffer: data }
    const result = await mammoth.extractRawText(input as Parameters<typeof mammoth.extractRawText>[0])
    // mammoth 段落间以空行分隔；DOCX 每段即一行，空行会误拆同一经历的多行描述
    const text = result.value.replace(/\n{2,}/g, '\n').trim()
    if (text.replace(/\s/g, '').length < 20) {
      return { ok: false, error: 'DOCX 中未提取到足够文本（可能是空文档或纯图片）。', suggestion: FALLBACK }
    }
    return { ok: true, text, kind: 'docx' }
  } catch (e) {
    const msg = (e as Error)?.message ?? String(e)
    if (/zip|end of central directory|corrupt/i.test(msg)) {
      return { ok: false, error: 'DOCX 文件损坏或不是有效 .docx（zip）文件。', suggestion: FALLBACK }
    }
    return { ok: false, error: `DOCX 解析失败：${msg}`, suggestion: FALLBACK }
  }
}