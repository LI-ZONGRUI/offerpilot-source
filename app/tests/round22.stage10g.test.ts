import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PDFArray, PDFDocument, PDFName } from 'pdf-lib'
import { buildSeed } from '../src/core/seed'
import { buildApplicationPrep } from '../src/core/applicationPrep'
import { buildFieldsExport } from '../src/core/exportFields'
import { sanitizeExportPayload, stringifySanitizedExport } from '../src/core/exportPrivacy'
import { getPageContext, pageContextSignature, pendingActionStatus, buildCareerReply, RULE_SOURCE } from '../src/core/agentExperience'
import type { AgentPendingAction } from '../src/core/agentTypes'
import { auditResume } from '../src/core/resumeAudit'
import { evaluatePracticeAnswer, type PracticeQuestion } from '../src/core/practice'
import { analyzeJobMatch, extractRequirementTerms } from '../src/core/jobMatch'
import { normalizeJobKeyword } from '../src/core/jobSource'
import { parseResumeTextV2 } from '../src/core/resumeParser'
import { exportVersionPdf } from '../src/core/pdfExport'
import { extractFileText } from '../src/core/fileImport'
import type { AppState, Job, ResumeVersion } from '../src/core/types'

const NOW = new Date('2026-11-26T00:00:00Z')

function seeded(): AppState {
  const s = buildSeed(NOW)
  return {
    ...s,
    facts: s.facts.map(f => f.id === 'F1'
      ? {
        ...f,
        text: '负责周报与漏斗分析，搭建转化看板；覆盖 40,000 条记录，转化率提升 93%。',
        evidenceRef: '联系人 13800000000 / hr@example.invalid',
      }
      : f),
  }
}

const PHONE = '13800000000'
const EMAIL = 'hr@example.invalid'

describe('10G P0：统一导出隐私策略', () => {
  it('默认未授权：网申 JSON 与投递准备单的证据引用都不含联系方式，业务数字不变', () => {
    const s = seeded()
    const fields = buildFieldsExport(s, { contactAuthorized: false })
    const field = fields.fields.find(f => f.factId === 'F1')!
    expect(field.value).not.toContain(PHONE)
    expect(field.value).not.toContain(EMAIL)
    expect(field.value).toContain('40,000')
    expect(field.value).toContain('93%')
    expect(field.evidenceRef).not.toContain(PHONE)
    expect(field.evidenceRef).not.toContain(EMAIL)
    expect(fields.person.email).toBeUndefined()
    expect(fields.person.phone).toBeUndefined()

    const prep = buildApplicationPrep(s, { jobId: 'J1', resumeVersionId: 'V1', includeDemo: true, contactAuthorized: false })
    expect(prep.ok).toBe(true)
    if (!prep.ok) return
    const json = stringifySanitizedExport(prep.prep, { contactAuthorized: false })
    expect(json).not.toContain(PHONE)
    expect(json).not.toContain(EMAIL)
    // 历史准备单使用绑定版本快照，不读取主档后来新增的业务数字。
    expect(json).toContain('负责周报与漏斗分析，搭建转化看板。')
    expect(json).not.toContain('40,000')
  })

  it('显式授权后联系字段仅供 person 使用；证据仍脱敏，撤销后再次下载也不再出现', () => {
    const s = seeded()
    const fields = buildFieldsExport(s, { contactAuthorized: true })
    expect(fields.person.email).toBe('demo@example.invalid')
    const field = fields.fields.find(f => f.factId === 'F1')!
    expect(field.evidenceRef).not.toContain(PHONE)
    expect(field.evidenceRef).not.toContain(EMAIL)

    const prep = buildApplicationPrep(s, { jobId: 'J1', resumeVersionId: 'V1', includeDemo: true, contactAuthorized: true })
    expect(prep.ok).toBe(true)
    if (!prep.ok) return
    const authorizedJson = stringifySanitizedExport(prep.prep, { contactAuthorized: true })
    expect(authorizedJson).toContain('demo@example.invalid')
    expect(authorizedJson).not.toContain(PHONE)

    const revokedJson = stringifySanitizedExport(prep.prep, { contactAuthorized: false })
    expect(revokedJson).not.toContain('demo@example.invalid')
    expect(revokedJson).not.toContain(PHONE)
    expect(revokedJson).toContain('负责周报与漏斗分析，搭建转化看板。')
    expect(revokedJson).not.toContain('40,000')
    const twice = stringifySanitizedExport(JSON.parse(revokedJson), { contactAuthorized: false })
    expect(twice).not.toContain('demo@example.invalid')
    expect(twice).not.toContain('93%')
  })

  it('深层嵌套/数组内的联系方式一律脱敏，非联系方式字段不受影响', () => {
    const payload = {
      person: { email: 'me@example.invalid', phone: '13900000000' },
      nested: [{ note: '联系电话 13900000000', amount: 1200, ratio: '93%' }],
      range: '40,000 - 120,000',
    }
    const hidden = sanitizeExportPayload(payload, { contactAuthorized: false })
    expect(hidden.person.email).not.toContain('me@example.invalid')
    expect(hidden.person.phone).not.toContain('13900000000')
    expect(hidden.nested[0].note).not.toContain('13900000000')
    expect(hidden.nested[0].amount).toBe(1200)
    expect(hidden.nested[0].ratio).toBe('93%')
    expect(hidden.range).toBe('40,000 - 120,000')
    const shown = sanitizeExportPayload(payload, { contactAuthorized: true })
    expect(shown.person.email).toBe('me@example.invalid')
    expect(shown.nested[0].note).not.toContain('13900000000')
  })
})

describe('10G P1：当前岗位是唯一隐含上下文', () => {
  it('岗位没有自己的版本时只用母版，不借用其他岗位版本', () => {
    const s = seeded()
    const j2 = getPageContext('#/match/J2', s)
    expect(j2.job?.id).toBe('J2')
    expect(j2.version?.jobId).toBeNull()

    const wrong = getPageContext('#/match/J2/V1', s)
    expect(wrong.job?.id).toBe('J2')
    expect(wrong.version?.id).not.toBe('V1')

    const j1 = getPageContext('#/match/J1', s)
    expect(j1.version?.id).toBe('V1')
  })

  it('岗位切换立即改变页面签名；旧上下文任务失效', () => {
    const s = seeded()
    const pending: AgentPendingAction = {
      kind: 'RESUME_TAILORING',
      title: '为西安岗位定制简历',
      detail: '准备定制',
      route: '#/resume/tailored/J1',
      context: { jobId: 'J1', resumeVersionId: 'V1' },
      acceptLabel: '继续',
    }
    const xi = getPageContext('#/match/J1/V1', s)
    expect(pendingActionStatus(pending, xi, s)).toBe('ok')
    const nanjing = getPageContext('#/match/J2', s)
    expect(pageContextSignature(nanjing, 'demo')).not.toBe(pageContextSignature(xi, 'demo'))
    expect(pendingActionStatus(pending, nanjing, s)).toBe('stale')
    // 切回原岗位也不能复活：一旦失效，调用方必须把 invalidated 持久化。
    const back = getPageContext('#/match/J1/V1', s)
    expect(pendingActionStatus(pending, back, s)).toBe('ok')
    expect(pendingActionStatus(pending, back, s, { invalidated: true })).toBe('stale')
  })
})

describe('10G 其余发布阻断缺陷', () => {
  it('空资料库先引导上传简历，而不是保存定制简历', () => {
    const s = seeded()
    const empty: AppState = {
      ...s,
      facts: [],
      versions: [],
      applications: [],
      person: { ...s.person, name: '', school: '', jobIntention: '' },
    }
    const reply = buildCareerReply(empty, [], RULE_SOURCE)
    const rows = reply.sections.flatMap(x => x.rows ?? [])
    expect(rows.some(r => r.href === '#/resume/master')).toBe(true)
    expect(rows.some(r => (r.primary ?? '').includes('保存第一份定制简历'))).toBe(false)
  })

  it('简历诊断按事实类型给建议：学术/语言成绩不要求项目贡献或团队名', () => {
    const base = seeded().versions.find(v => v.id === 'V1')!
    const version: ResumeVersion = {
      ...base,
      contentSnapshot: [
        { factId: 'A1', revision: 1, type: 'ACADEMIC', title: '统计学本科', org: '某大学', dateRange: '2023–2027', text: '主修统计、回归分析与数据库。' },
        { factId: 'S1', revision: 1, type: 'SKILL', title: '语言成绩', org: '', dateRange: '', text: 'CET-6 580 分' },
      ],
    }
    const audit = auditResume(version)
    const academic = audit.evidence.find(e => e.factId === 'A1')!
    const skill = audit.evidence.find(e => e.factId === 'S1')!
    expect(academic.suggestions.join(' ')).toContain('不需要写项目贡献或团队名')
    expect(skill.suggestions.join(' ')).not.toContain('项目')
    expect(skill.suggestions.join(' ')).not.toContain('团队')
    expect(skill.level).toBe('STRONG')
    expect(audit.dimensions.find(d => d.key === 'quantify')!.score).toBe(0)
  })

  it('面试评分识别独立贡献、能力边界与补齐计划，不再误判为缺失', () => {
    const q: PracticeQuestion = {
      id: 'q2',
      text: 'JD 要求 RAG 检索。你的版本只有部分证据，请说明你能做到什么、还缺什么、准备如何补齐。',
      focus: '岗位缺口与诚实边界',
      source: 'RULE',
    }
    const ev = evaluatePracticeAnswer(q, '我在实习中独立完成了数据清洗与检索评估，边界是不会做向量索引调优；接下来计划系统学习并做一个小实验补齐。')
    expect(ev.checks.find(c => c.label === '个人贡献')!.pass).toBe(true)
    expect(ev.checks.find(c => c.label === '诚实边界')!.pass).toBe(true)
    expect(ev.issues.join(' ')).not.toContain('面对岗位缺口时没有说明边界或补齐计划')
    expect(ev.knowledgeGaps).not.toContain('岗位缺口与补齐计划')
  })

  it('Semantic Kernel 等多词术语整体识别；示例框架不拆成额外硬性缺口', () => {
    expect(extractRequirementTerms('熟悉 Semantic Kernel 等 Agent 开发框架')).toEqual(['Agent 框架'])
    expect(extractRequirementTerms('了解 Semantic Kernel（SK）')).toEqual(['Semantic Kernel'])
    expect(extractRequirementTerms('熟练使用 Semantic Kernel / LangChain')).toEqual(['Agent 框架'])
    expect(extractRequirementTerms('熟悉 LangGraph、AutoGen 等 Agent 框架')).toEqual(['Agent 框架'])

    const job: Job = {
      id: 'JX', company: '示例', title: 'Agent 工程师', region: '深圳',
      jdOriginal: '熟悉 Semantic Kernel 等 Agent 开发框架。', sourceUrl: '', verified: true, verifiedAt: NOW.toISOString(), isDemo: true,
    }
    const base = seeded().versions.find(v => v.id === 'V1')!
    const version: ResumeVersion = {
      ...base,
      contentSnapshot: [{ factId: 'P1', revision: 1, type: 'PROJECT', title: 'Agent 应用', org: '个人项目', dateRange: '2026', text: '使用 Semantic Kernel 搭建工具调用流程。' }],
    }
    const r = analyzeJobMatch(job, version)
    expect(r.requirements[0].terms).toEqual(['Agent 框架'])
    expect(r.requirements[0].level).toBe('SUPPORTED')
  })

  it('中英文空格归一化：AI 应用 与 AI应用 检索条件一致', () => {
    expect(normalizeJobKeyword('  AI 应用 ')).toBe('AI应用')
    expect(normalizeJobKeyword('AI应用')).toBe('AI应用')
    expect(normalizeJobKeyword('数据 分析')).toBe('数据分析')
  })
})

describe('10G 简历解析与 PDF 排版', () => {
  it('“核心项目”作为新章节，不进入科研正文；重复标题不进正文', () => {
    const text = [
      '教育背景',
      '某大学 统计学本科 2023–2027',
      '主修统计',
      '毕业设计：用户行为预测',
      '核心项目',
      'Agent 求职助手 2026.05–至今',
      'Agent 求职助手',
      '负责后端与数据清洗',
    ].join('\n')
    const out = parseResumeTextV2(text)
    const research = out.candidates.find(c => c.type === 'RESEARCH')!
    expect(research.text).not.toContain('核心项目')
    const project = out.candidates.find(c => c.type === 'PROJECT' && c.title.includes('Agent 求职助手'))!
    expect(project.text).toBe('负责后端与数据清洗')
  })

  it('项目链接与技术栈独立成行，不与正文或彼此粘连', () => {
    const text = [
      '项目经历',
      'Agent 求职助手 2026.05–至今',
      '负责后端开发',
      'https://example.invalid/agent',
      '技术栈：TypeScript、React',
    ].join('\n')
    const out = parseResumeTextV2(text)
    const project = out.candidates.find(c => c.type === 'PROJECT')!
    expect(project.text).toContain('负责后端开发\nhttps://example.invalid/agent\n技术栈：TypeScript、React')
    expect(project.text).not.toContain('开发 https://')
  })
})

const fontBytes = () => {
  const buf = readFileSync(resolve(__dirname, '../public/fonts/NotoSansSC.ttf'))
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer
}
const asArrayBuffer = (bytes: Uint8Array) =>
  bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer

describe('10G PDF：链接可点击与语言成绩不孤页', () => {
  it('正文中的合法 URL 生成可点击链接注释', async () => {
    const s = seeded()
    const base = s.versions.find(v => v.id === 'V1')!
    const version: ResumeVersion = {
      ...base,
      contentSnapshot: [{ factId: 'P1', revision: 1, type: 'PROJECT', title: 'Agent 求职助手', org: '个人项目', dateRange: '2026.05–至今', text: '负责后端开发。\nhttps://example.invalid/agent' }],
    }
    const bytes = await exportVersionPdf(version, s.person, undefined, fontBytes(), { contactAuthorized: false })
    const doc = await PDFDocument.load(bytes)
    const annots = doc.getPages()[0].node.lookupMaybe(PDFName.of('Annots'), PDFArray)
    expect(annots).toBeTruthy()
    const uris = annots!.asArray().map(ref => doc.context.lookup(ref)?.toString() ?? '')
    expect(uris.some(u => u.includes('https://example.invalid/agent'))).toBe(true)
    const extracted = await extractFileText('link.pdf', asArrayBuffer(bytes))
    expect(extracted.ok && extracted.text.includes('https://example.invalid/agent')).toBe(true)
  })

  it('语言成绩并入教育段，不单独生成“技能证书”孤页', async () => {
    const s = seeded()
    const base = s.versions.find(v => v.id === 'V1')!
    const version: ResumeVersion = {
      ...base,
      contentSnapshot: [
        { factId: 'A1', revision: 1, type: 'ACADEMIC', title: '统计学本科', org: '某大学', dateRange: '2023–2027', text: '主修统计、回归分析与数据库。' },
        { factId: 'S1', revision: 1, type: 'SKILL', title: '语言成绩', org: '', dateRange: '', text: 'CET-6 580 分；IELTS 7.0' },
      ],
    }
    const bytes = await exportVersionPdf(version, s.person, undefined, fontBytes(), { contactAuthorized: false })
    const doc = await PDFDocument.load(bytes)
    expect(doc.getPageCount()).toBe(1)
    const extracted = await extractFileText('lang.pdf', asArrayBuffer(bytes))
    expect(extracted.ok).toBe(true)
    if (!extracted.ok) return
    expect(extracted.text).toContain('语言成绩')
    expect(extracted.text).not.toContain('技能证书')
  })
})
