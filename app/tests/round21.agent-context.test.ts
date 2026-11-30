import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PDFDocument, PDFName, PDFString, StandardFonts } from 'pdf-lib'
import { buildSeed } from '../src/core/seed'
import { parseResumeTextV2 } from '../src/core/resumeParser'
import { buildAgentContext, planLocally } from '../src/core/agentPlanner'
import { runAgentTool } from '../src/core/agentTools'
import { buildPracticeQuestions } from '../src/core/practice'
import { exportVersionPdf } from '../src/core/pdfExport'
import { extractFileText } from '../src/core/fileImport'
import { fallbackKeywordFor } from '../src/modules/careerpilot/JobSearch'
import {
  RULE_SOURCE, buildDirectionReply, buildReplyFromResults,
} from '../src/core/agentExperience'
import type { AgentPlan } from '../src/core/agentTypes'
import type { ResumeVersion } from '../src/core/types'

const NOW = new Date('2026-11-26T00:00:00Z')

function seed() {
  return buildSeed(NOW)
}

describe('10D 真实用户六句请求：页面上下文与业务对象', () => {
  it('刚开始求职先给规划，而不是泛泛追问', () => {
    const plan = planLocally('我刚开始求职，应该先做什么？', seed())
    expect(plan.intent).toBe('CAREER_PLAN')
    expect(plan.steps.map(s => s.tool)).toContain('get_profile_summary')
    expect(plan.steps.map(s => s.tool)).toContain('list_upcoming_events')
  })

  it('根据简历分析适合方向时读取资料与版本，并用事实生成可读方向线索', () => {
    const s = seed()
    const plan = planLocally('根据我的简历分析我适合什么岗位。', s)
    expect(plan.intent).toBe('CAREER_DIRECTION')
    expect(plan.steps.map(x => x.tool)).toEqual(['get_profile_summary', 'list_resume_versions'])

    const reply = buildDirectionReply(s, RULE_SOURCE)
    expect(reply.title).toContain('方向')
    expect(reply.sections.some(x => x.title === '更贴近的方向')).toBe(true)
    const rows = reply.sections.find(x => x.title === '更贴近的方向')?.rows ?? []
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.some(r => r.primary.includes('数据') || r.primary.includes('AI'))).toBe(true)
    expect(JSON.stringify(reply)).not.toContain('林知遥')
    expect(reply.note).toContain('不调用模型')
    expect(reply.note).toContain('不是能力测评或岗位推荐')
  })

  it('“这个岗位”直接使用当前选中的岗位与版本，不要求输入内部 ID', () => {
    const plan = planLocally('帮我分析这个岗位的匹配度。', seed(), {
      jobId: 'J1', resumeVersionId: 'V1',
    })
    expect(plan.intent).toBe('ANALYZE_JOB_MATCH')
    expect(plan.steps[0]?.args).toMatchObject({ jobId: 'J1', resumeVersionId: 'V1' })
  })

  it('没有页面上下文时用可读岗位选项澄清，而不是让用户输入 ID', () => {
    const plan = planLocally('帮我分析这个岗位的匹配度。', seed())
    expect(plan.intent).toBe('CLARIFY_JOB')
    expect(plan.steps).toHaveLength(0)
    expect((plan.choices ?? []).length).toBeGreaterThan(1)
    expect((plan.choices ?? []).every(c => !/\b[JVA]\d\b/.test(c.label))).toBe(true)
  })

  it('“帮我准备定制简历”使用当前岗位生成待确认入口', () => {
    const s = seed()
    const before = JSON.stringify(s)
    const plan = planLocally('帮我准备定制简历。', s, { jobId: 'J1' })
    expect(plan.intent).toBe('PREPARE_RESUME_TAILORING')
    expect(plan.steps[0]?.args).toMatchObject({ jobId: 'J1' })
    const r = runAgentTool(plan.steps[0], { state: s, now: NOW.getTime() })
    expect(r.ok).toBe(true)
    expect(r.pending?.route).toContain('J1')
    expect(JSON.stringify(s)).toBe(before)
  })

  it('“接下来有哪些测评和面试”读取未来两周的两类事件', () => {
    const plan = planLocally('我接下来有哪些测评和面试？', seed())
    expect(plan.intent).toBe('QUERY_UPCOMING')
    expect(plan.steps[0]?.args).toMatchObject({ days: 14, types: ['INTERVIEW', 'ASSESSMENT'] })
  })

  it('“哪些知识点需要复习”进入薄弱知识点汇总工具', () => {
    const plan = planLocally('我有哪些知识点需要复习？', seed(), { applicationId: 'A1' })
    expect(plan.intent).toBe('QUERY_WEAK_TOPICS')
    expect(plan.steps[0]?.tool).toBe('get_weak_topics')
  })

  it('AI 业务上下文只带当前对象 ID，不携带联系方式或事实正文', () => {
    const s = seed()
    const ctx = buildAgentContext(s, 'match', 'J1', {
      jobId: 'J1', resumeVersionId: 'V1', applicationId: 'A1',
    })
    expect(ctx.current).toEqual({ jobId: 'J1', resumeVersionId: 'V1', applicationId: 'A1' })
    const text = JSON.stringify(ctx)
    expect(text).not.toContain('@')
    expect(text).not.toContain('电话')
    const invalid = buildAgentContext(s, 'match', 'J1', { jobId: 'missing' })
    expect(invalid.current).toBeUndefined()
  })

  it('匹配卡片用可读事实名与修订号，不暴露内部 factId', () => {
    const s = seed()
    const r = runAgentTool(
      { tool: 'analyze_job_match', args: { jobId: 'J1', resumeVersionId: 'V1' } },
      { state: s, now: NOW.getTime() },
    )
    expect(r.ok).toBe(true)
    const text = JSON.stringify(r.view)
    expect(text).not.toMatch(/F\d+@\d+/)
    expect(text).toContain('修订')
  })

  it('没有近期事件时仍给出可点击的日历与通知入口', () => {
    const r = runAgentTool(
      { tool: 'list_upcoming_events', args: { days: 1, types: ['OTHER'] } },
      { state: seed(), now: NOW.getTime() },
    )
    expect(r.ok).toBe(true)
    expect(r.links?.map(l => l.label)).toEqual(['打开日历', '粘贴招聘通知'])
    expect(r.links?.[0].href).toBe('#/schedule/calendar')
  })

  it('多步计划部分失败时如实显示，不把第一步成功当成全部完成', () => {
    const plan: AgentPlan = {
      intent: 'CAREER_DIRECTION',
      steps: [{ tool: 'get_profile_summary', args: {} }, { tool: 'list_resume_versions', args: {} }],
    }
    const reply = buildReplyFromResults(plan, [
      { tool: 'list_resume_versions', ok: false, summary: '读取失败', error: '读取失败' },
    ], seed(), RULE_SOURCE)
    expect(reply.sections.some(x => x.tone === 'warn' && x.text?.includes('只读步骤'))).toBe(true)
  })
})

const fontBytes = () => {
  const buf = readFileSync(resolve(__dirname, '../public/fonts/NotoSansSC.ttf'))
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer
}
const asArrayBuffer = (bytes: Uint8Array) =>
  bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer

describe('10D PDF 导出：联系方式授权、术语换行与篇幅', () => {
  it('未授权不写入邮箱和电话，授权后才写入；教育等正文不受影响', async () => {
    const s = seed()
    const v = s.versions.find(x => x.id === 'V1')!
    const person = { ...s.person, phone: '13800000000' }
    const off = await exportVersionPdf(v, person, undefined, fontBytes(), { contactAuthorized: false })
    const offText = await extractFileText('off.pdf', asArrayBuffer(off))
    expect(offText.ok).toBe(true)
    if (offText.ok) {
      expect(offText.text).not.toContain('demo@example.invalid')
      expect(offText.text).not.toContain('13800000000')
      expect(offText.text).toContain('统计学本科')
      expect(offText.text).toContain('Agent 求职助手')
    }
    const on = await exportVersionPdf(v, person, undefined, fontBytes(), { contactAuthorized: true })
    const onText = await extractFileText('on.pdf', asArrayBuffer(on))
    expect(onText.ok).toBe(true)
    if (onText.ok) {
      expect(onText.text).toContain('demo@example.invalid')
      expect(onText.text).toContain('13800000000')
    }
  }, 60000)

  it('英文技术术语不被拆行，项目要点保留，常规简历控制在一页', async () => {
    const s = seed()
    const base = s.versions.find(x => x.id === 'V1')!
    const technical = '负责 Function Calling 与 Tool Schema 设计，使用 LangGraph 编排 Agent Tool Loop，并用 ToolMessage 回传 Human-in-the-loop 确认结果。'
    const snapshot = base.contentSnapshot.map(f => f.factId === 'F4' ? { ...f, text: technical } : f)
    const v: ResumeVersion = { ...base, id: 'VP', contentSnapshot: snapshot }
    const bytes = await exportVersionPdf(v, s.person, undefined, fontBytes(), { contactAuthorized: false })
    const doc = await PDFDocument.load(bytes)
    expect(doc.getPageCount()).toBe(1)
    const r = await extractFileText('terms.pdf', asArrayBuffer(bytes))
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.text).toContain('Function Calling')
      expect(r.text).toContain('Tool Schema')
      expect(r.text).toContain('LangGraph')
      expect(r.text).toContain('ToolMessage')
      expect(r.text).toContain('Human-in-the-loop')
      expect(r.text).not.toMatch(/Tool\s*\n\s*Message/)
      expect(r.text).not.toMatch(/Lang\s*\n\s*Graph/)
    }
  }, 60000)
})

describe('10D 简历导入：PDF 链接注释', () => {
  it('超链接不是正文时仍并回项目行，解析后项目事实保留链接', async () => {
    const doc = await PDFDocument.create()
    const page = doc.addPage([595, 842])
    const font = await doc.embedFont(StandardFonts.Helvetica)
    page.drawText('Projects', { x: 50, y: 700, size: 12, font })
    page.drawText('Demo Agent Project 2026.07-2026.09', { x: 50, y: 680, size: 10, font })
    const annot = doc.context.obj({
      Type: 'Annot', Subtype: 'Link', Rect: [50, 675, 260, 695], Border: [0, 0, 0],
      A: { Type: 'Action', S: 'URI', URI: PDFString.of('https://example.invalid/demo-agent') },
    })
    page.node.set(PDFName.of('Annots'), doc.context.obj([doc.context.register(annot)]))
    const bytes = await doc.save()
    const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
    const r = await extractFileText('links.pdf', buf)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.text).toContain('https://example.invalid/demo-agent')
    const project = parseResumeTextV2(r.text).candidates.find(c => c.type === 'PROJECT')
    expect(project?.text).toContain('https://example.invalid/demo-agent')
  }, 60000)
})

describe('10D 面试项目深挖与搜索回退', () => {
  it('项目模式只选择项目/科研/实习事实，绝不把教育经历当项目', () => {
    const s = seed()
    const job = s.jobs.find(j => j.id === 'J1')!
    const v = s.versions.find(x => x.id === 'V1')!
    const qs = buildPracticeQuestions(job, v, 'project')
    const q2 = qs.find(q => q.id === 'q2')
    expect(q2?.factId).toBe('F4')
    expect(qs.every(q => q.factId !== 'F5')).toBe(true)
    expect(qs.find(q => q.id === 'q5')?.factId).toBe('F4')
  })

  it('过长岗位名给出可执行的关键词回退，短词不制造无意义建议', () => {
    expect(fallbackKeywordFor('Agent 开发工程师')).toBe('Agent')
    expect(fallbackKeywordFor('数据分析师')).toBe('数据分析')
    expect(fallbackKeywordFor('Agent')).toBe('')
    expect(fallbackKeywordFor('   ')).toBe('')
  })
})
