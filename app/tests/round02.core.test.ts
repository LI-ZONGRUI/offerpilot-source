// 阶段02 核心验收：解析合并 / 真实文件提取 / PDF 导出回读 / 导出门控 / 审核不可变。
import { describe, it, expect, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseResumeTextV2 } from '../src/core/resumeParser'
import { extractFileText } from '../src/core/fileImport'
import { exportVersionPdf, effectiveText } from '../src/core/pdfExport'
import { buildFieldsExport, EXPORT_SCHEMA } from '../src/core/exportFields'
import { getState, resetToDemo } from '../src/core/store'
import { createVersion, declareNone, setContactExportAuth, addFact } from '../src/core/actions'
import type { ReviewedEntry } from '../src/core/types'

const fixture = (name: string) => {
  const buf = readFileSync(resolve(__dirname, 'fixtures', name))
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer
}
const fontBytes = () => {
  const buf = readFileSync(resolve(__dirname, '../public/fonts/NotoSansSC.ttf'))
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer
}

const MULTI_LINE_SAMPLE = `林晓测试（虚构）
邮箱 demo@example.invalid

教育背景
统计学本科 | 某大学（虚构） | 2023–2027
主修统计、回归分析、数据库。

项目经历
校园二手交易小程序 | 课程项目 | 2025.03–2025.06
个人负责后端与数据清洗，设计商品与订单数据表。
搭建转化漏斗看板，定位注册流失环节。
项目获课程优秀评价（虚构样例）。

Skills
Python / SQL / TypeScript
`

describe('解析器 v2：多行合并与未识别保留', () => {
  it('同一经历的多行描述合并为一个候选，不拆成多个项目', () => {
    const out = parseResumeTextV2(MULTI_LINE_SAMPLE)
    const projects = out.candidates.filter(c => c.type === 'PROJECT')
    expect(projects).toHaveLength(1)
    expect(projects[0].title).toContain('校园二手交易小程序')
    expect(projects[0].text).toContain('数据表')
    expect(projects[0].text).toContain('漏斗看板')
    expect(projects[0].text).toContain('课程优秀评价')
    expect(projects[0].dateRange).toBe('2025.03–2025.06')
  })
  it('章节前内容保留在未归类列表，不静默丢弃', () => {
    const out = parseResumeTextV2(MULTI_LINE_SAMPLE)
    expect(out.unassigned.some(u => u.text.includes('林晓测试'))).toBe(true)
    expect(out.unassigned.some(u => u.text.includes('demo@example.invalid'))).toBe(true)
  })
  it('中英章节均可识别', () => {
    const out = parseResumeTextV2(MULTI_LINE_SAMPLE)
    expect(out.candidates.some(c => c.type === 'ACADEMIC')).toBe(true)
    expect(out.candidates.some(c => c.type === 'SKILL')).toBe(true)
    const en = parseResumeTextV2('Education\nBSc Statistics | Demo University | 2023–2027\nProjects\nCampus App | Course Project | 2025.03–2025.06\nBuilt backend.\nCleaned data.')
    expect(en.candidates.some(c => c.type === 'ACADEMIC')).toBe(true)
    const proj = en.candidates.filter(c => c.type === 'PROJECT')
    expect(proj).toHaveLength(1)
    expect(proj[0].text).toContain('Built backend')
    expect(proj[0].text).toContain('Cleaned data')
  })
})

describe('真实文件提取（自生成虚构样例）', () => {
  it('中文 PDF 提取出关键内容', async () => {
    const r = await extractFileText('resume-zh-demo.pdf', fixture('resume-zh-demo.pdf'))
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.text).toContain('林晓测试')
      expect(r.text).toContain('校园二手交易小程序')
      expect(r.text).toContain('漏斗')
    }
  }, 30000)
  it('英文 PDF 提取出关键内容', async () => {
    const r = await extractFileText('resume-en-demo.pdf', fixture('resume-en-demo.pdf'))
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.text).toContain('Campus')
  }, 30000)
  it('DOCX 提取出关键内容', async () => {
    const r = await extractFileText('resume-zh-demo.docx', fixture('resume-zh-demo.docx'))
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.kind).toBe('docx')
      expect(r.text).toContain('校园二手交易小程序')
    }
  }, 30000)
  it('DOCX 提取→解析 v2：多行描述合并为一个项目', async () => {
    const r = await extractFileText('resume-zh-demo.docx', fixture('resume-zh-demo.docx'))
    expect(r.ok).toBe(true)
    if (r.ok) {
      const out = parseResumeTextV2(r.text)
      const proj = out.candidates.filter(c => c.title.includes('校园二手交易小程序'))
      expect(proj).toHaveLength(1)
      expect(proj[0].text).toContain('数据管线')
      expect(proj[0].text).toContain('协作')
    }
  }, 30000)
  it('损坏 PDF 返回诚实错误与替代建议', async () => {
    const r = await extractFileText('corrupted-demo.pdf', fixture('corrupted-demo.pdf'))
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.suggestion).toContain('粘贴')
  }, 30000)
  it('损坏 DOCX 返回诚实错误', async () => {
    const r = await extractFileText('corrupted-demo.docx', fixture('corrupted-demo.docx'))
    expect(r.ok).toBe(false)
  }, 30000)
  it('PDF 提取→解析 v2：多行描述仍合并', async () => {
    const r = await extractFileText('resume-zh-demo.pdf', fixture('resume-zh-demo.pdf'))
    expect(r.ok).toBe(true)
    if (r.ok) {
      const out = parseResumeTextV2(r.text)
      const proj = out.candidates.filter(c => c.title.includes('校园二手交易小程序'))
      expect(proj).toHaveLength(1)
      expect(proj[0].text).toContain('数据管线')
      expect(proj[0].text).toContain('协作')
    }
  }, 30000)
})

describe('PDF 导出＋文字回读', () => {
  beforeEach(() => resetToDemo())
  it('从已确认版本生成 PDF，回读含姓名/教育/项目', async () => {
    const s = getState()
    const v = s.versions.find(x => x.id === 'V1')!
    const bytes = await exportVersionPdf(v, s.person, undefined, fontBytes())
    expect(bytes.length).toBeGreaterThan(1000)
    const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
    const r = await extractFileText('export.pdf', buf)
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.text).toContain('林晓')
      expect(r.text).toContain('统计学本科')
      expect(r.text).toContain('Agent 求职助手')
      expect(r.text).toContain('数据分析实习')
    }
  }, 60000)
  it('审核后的表达进入 PDF，原始快照不被改写', async () => {
    const s = getState()
    const base = s.versions.find(x => x.id === 'V1')!
    const reviewed: ReviewedEntry[] = [{
      factId: 'F4', revision: 1,
      originalText: base.contentSnapshot.find(f => f.factId === 'F4')!.text,
      finalText: '独立完成简历解析原型与字段映射实验（审核定稿表达）。',
      changeReason: '突出独立负责', decision: 'EDITED',
    }]
    const v = { ...base, id: 'VX', reviewedContent: reviewed }
    expect(effectiveText(v, 'F4', 'x')).toContain('审核定稿表达')
    const bytes = await exportVersionPdf(v, s.person, undefined, fontBytes())
    const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
    const r = await extractFileText('export.pdf', buf)
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.text).toContain('审核定稿表达')
    // 主档事实与快照原文未被改动
    expect(getState().facts.find(f => f.id === 'F4')!.text).toBe('做简历解析原型与字段映射实验。')
    expect(base.contentSnapshot.find(f => f.factId === 'F4')!.text).toBe('做简历解析原型与字段映射实验。')
  }, 60000)
  it('REJECTED 审核项回退原文', () => {
    const s = getState()
    const base = s.versions.find(x => x.id === 'V1')!
    const v = { ...base, reviewedContent: [{ factId: 'F4', revision: 1, originalText: 'orig', finalText: 'changed', changeReason: 'r', decision: 'REJECTED' as const }] }
    expect(effectiveText(v, 'F4', 'orig')).toBe('orig')
  })
})

describe('字段导出 v0.2：门控与状态', () => {
  beforeEach(() => resetToDemo())
  it('未确认事实不进入导出；每条带修订号与确认状态', () => {
    const out = buildFieldsExport(getState())
    expect(out.schema).toBe(EXPORT_SCHEMA)
    expect(out.fields.some(f => f.factId === 'F6')).toBe(false)
    for (const f of out.fields) {
      expect(f.revision).toBeGreaterThanOrEqual(1)
      expect(f.confirmationStatus).toBe('CONFIRMED')
    }
    expect(JSON.parse(JSON.stringify(out)).schema).toBe(EXPORT_SCHEMA)
  })
  it('联系方式默认不导出，显式授权后才导出', () => {
    const off = buildFieldsExport(getState())
    expect(off.person.email).toBeUndefined()
    expect(off.person.contactAuthorized).toBe(false)
    setContactExportAuth(true)
    const on = buildFieldsExport(getState())
    expect(on.person.email).toBe('demo@example.invalid')
    expect(on.person.contactAuthorized).toBe(true)
  })
  it('区分 NOT_PROVIDED / NONE_DECLARED / FIELD_ABSENT / AVAILABLE', () => {
    const s0 = getState()
    const st = (cat: string) => buildFieldsExport(s0).fieldStates.find(x => x.category === cat)!.availability
    expect(st('实习经历')).toBe('AVAILABLE')
    expect(st('工作经历')).toBe('NOT_PROVIDED')
    declareNone('EMPLOYMENT')
    expect(buildFieldsExport(getState()).fieldStates.find(x => x.category === '工作经历')!.availability).toBe('NONE_DECLARED')
    const absent = buildFieldsExport(getState(), { formCategories: ['教育经历', '项目经历'] })
    expect(absent.fieldStates.find(x => x.category === '实习经历')!.availability).toBe('FIELD_ABSENT')
  })
})

describe('审核版本不可变', () => {
  beforeEach(() => resetToDemo())
  it('createVersion 保存审核表达但不动主档；REJECTED 项不入库', () => {
    const orig = getState().facts.find(f => f.id === 'F4')!.text
    const reviewed: ReviewedEntry[] = [
      { factId: 'F4', revision: 1, originalText: orig, finalText: '改写后的表达', changeReason: '测试', decision: 'ACCEPTED' },
      { factId: 'F1', revision: 1, originalText: 'x', finalText: 'y', changeReason: '测试', decision: 'REJECTED' },
    ]
    const v = createVersion({ name: '审核测试版', jobId: 'J1', lang: 'zh', factIds: ['F4', 'F1', 'F5'], reviewed })
    expect('error' in v).toBe(false)
    if ('error' in v) return
    expect(v.reviewedContent).toHaveLength(1)
    expect(v.reviewedContent![0].finalText).toBe('改写后的表达')
    expect(v.contentSnapshot.find(f => f.factId === 'F4')!.text).toBe(orig)
    expect(getState().facts.find(f => f.id === 'F4')!.text).toBe(orig)
  })
  it('未确认事实仍被拒绝进入正式版本', () => {
    const f = addFact({ type: 'PROJECT', title: '未确认候选', org: '', dateRange: '', text: 'x', evidenceRef: 'test' })
    const v = createVersion({ name: 'x', jobId: null, lang: 'zh', factIds: [f.id] })
    expect('error' in v).toBe(true)
  })
})