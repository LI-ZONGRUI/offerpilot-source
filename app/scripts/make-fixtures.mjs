// 生成虚构简历测试文件（PDF/DOCX），全部为合成数据，不含真实个人信息。
// 运行：node scripts/make-fixtures.mjs
import { PDFDocument, rgb } from 'pdf-lib'
import fontkit from '@pdf-lib/fontkit'
import { Document, Packer, Paragraph, TextRun, HeadingLevel } from 'docx'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const outDir = join(root, 'tests', 'fixtures')
mkdirSync(outDir, { recursive: true })

const RESUME_LINES = [
  { text: '林晓测试（虚构）', size: 18 },
  { text: 'demo@example.invalid · 某大学（虚构）', size: 9 },
  { text: '教育背景', size: 13, heading: true },
  { text: '统计学本科 | 某大学（虚构） | 2023–2027', size: 10 },
  { text: '主修统计、回归分析、数据库。', size: 10 },
  { text: '实习经历', size: 13, heading: true },
  { text: '数据分析实习 | 某科技公司（虚构） | 2025.07–2025.09', size: 10 },
  { text: '负责周报与漏斗分析，搭建转化看板。', size: 10 },
  { text: '项目经历', size: 13, heading: true },
  { text: '校园二手交易小程序 | 课程项目 | 2025.03–2025.06', size: 10 },
  { text: '个人负责后端与数据清洗。', size: 10 },
  { text: '使用 Python 完成数据管线，支持每日增量更新。', size: 10 },
  { text: '与三名同学协作完成前端页面与上线部署。', size: 10 },
  { text: 'Agent 求职助手 | 个人项目 | 2026.05–至今', size: 10 },
  { text: '做简历解析原型与字段映射实验。', size: 10 },
  { text: 'Skills', size: 13, heading: true },
  { text: 'Python / SQL / Excel；英语 CET-6（虚构）', size: 10 },
]

// ---- PDF（中文，内嵌 OFL 字体）----
const fontBytes = readFileSync(join(root, 'public', 'fonts', 'NotoSansSC.ttf'))
const pdf = await PDFDocument.create()
pdf.registerFontkit(fontkit)
const font = await pdf.embedFont(fontBytes, { subset: true })
const page = pdf.addPage([595.28, 841.89])
let y = 800
for (const l of RESUME_LINES) {
  page.drawText(l.text, { x: 50, y, size: l.size, font, color: rgb(0.1, 0.1, 0.15) })
  y -= l.size + (l.heading ? 10 : 6)
}
writeFileSync(join(outDir, 'resume-zh-demo.pdf'), await pdf.save())

// ---- 英文混排 PDF ----
const enLines = [
  'Lin Xiao Test (Fictional)',
  'Education',
  'B.Sc. Statistics | Some University (Fictional) | 2023–2027',
  'Internship Experience',
  'Data Analysis Intern | Some Tech Co. (Fictional) | 2025.07–2025.09',
  'Built weekly reports and funnel dashboards.',
  'Projects',
  'Campus Second-hand Mini Program | Course Project | 2025.03–2025.06',
  'Responsible for backend and data cleaning.',
  'Implemented daily incremental pipeline in Python.',
]
const pdfEn = await PDFDocument.create()
pdfEn.registerFontkit(fontkit)
const fontEn = await pdfEn.embedFont(fontBytes, { subset: true })
const pageEn = pdfEn.addPage([595.28, 841.89])
let ye = 800
for (const t of enLines) {
  pageEn.drawText(t, { x: 50, y: ye, size: 10, font: fontEn, color: rgb(0.1, 0.1, 0.15) })
  ye -= 18
}
writeFileSync(join(outDir, 'resume-en-demo.pdf'), await pdfEn.save())

// ---- DOCX（中文，多行项目描述）----
const doc = new Document({
  sections: [{
    children: RESUME_LINES.map(l => new Paragraph({
      heading: l.heading ? HeadingLevel.HEADING_2 : undefined,
      children: [new TextRun({ text: l.text, bold: !!l.heading, size: l.size * 2 })],
    })),
  }],
})
writeFileSync(join(outDir, 'resume-zh-demo.docx'), await Packer.toBuffer(doc))

// ---- 损坏文件与加密提示用样本 ----
writeFileSync(join(outDir, 'corrupted-demo.pdf'), Buffer.from('%PDF-1.4 this is not a valid pdf body'))
writeFileSync(join(outDir, 'corrupted-demo.docx'), Buffer.from('not a zip file at all'))

console.log('fixtures written to', outDir)