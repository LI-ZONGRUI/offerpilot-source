// 使用合成数据覆盖简历解析和岗位匹配回归。
// 仅使用虚构数据，不包含任何真实简历、联系方式或机构信息。
import { describe, it, expect } from 'vitest'
import { parseResumeTextV2 } from '../src/core/resumeParser'
import { buildSeed } from '../src/core/seed'
import { analyzeJobMatch } from '../src/core/jobMatch'
import type { ResumeVersion } from '../src/core/types'

const MIXED_RESUME = `林若海（虚构）
13800000000 · lin.ruohai@example.invalid · 现居某市 · AI 应用/算法 · 雅思 7.0

教育经历
示例科创大学 信息系统硕士 2028.09–2030.06
核心课程：数据仓库 · 信息组织

示例应用学院 应用统计学学士 平均成绩 86.2/100 2024.09–2028.06
主修课程：抽样调查、计量分析

实习与科研经历
示例照明公司 ｜ 图像质检实习生 2029.06–2029.08
技术栈：Python、OpenCV、scikit-image
• 数据与标注 完成约 27,500 张标签图像去重，降低扫描
干扰。
• 模型与指标 在自建测试集上完成验证，达到 91% 准
确率。
示例馆藏研究院 ｜ 智能知识库实习生 2027.01–2027.04
技术栈：SQLite、FastText
• 方案设计 基于团队 2,450 条馆藏记录完成馆藏检索与事实问
答。
示例大学 ｜ 本科毕业设计（科研项目）
技术栈：Python
• 《一种示例公共自行车需求预测》完成方案设计与实验验证。

核心项目
博物馆导览 Agent ｜ 独立开发 https://example.invalid/museum-guide 2029.02–2029.05
技术栈：Vue3、FastAPI、LangGraph、LangChain、Function Calling、Embedding
• 工具调用 注册 Tool Schema，使用 Registry 与 Executor 调度工具。
• 会话状态 维护 ToolMessage 并实现 Agent Tool Loop。
• 人工确认 在高风险操作前加入 Human-in-the-loop。
图书预约 Web 应用 ｜ 全栈开发 2027.08-2027.9
技术栈：HTML、CSS、JavaScript、MySQL
• 实现课程项目的前端页面与数据查询接口。

获奖经历
一等奖（2029） · 二等奖（2028） · 三等奖（2027）
· 优秀奖（2026） · 参与奖（2025）
`

describe('简历解析 v3：混合章节与软换行', () => {
  const out = parseResumeTextV2(MIXED_RESUME)
  const byType = (t: string) => out.candidates.filter(c => c.type === t)

  it('混合章节不把实习/科研/项目机械归为教育', () => {
    expect(byType('ACADEMIC')).toHaveLength(2)
    expect(byType('INTERNSHIP')).toHaveLength(2)
    expect(byType('RESEARCH')).toHaveLength(1)
    expect(byType('PROJECT')).toHaveLength(2)
    expect(byType('COMPETITION')).toHaveLength(1)
    expect(out.candidates.some(c => c.type === 'OTHER')).toBe(false)
  })

  it('机构与岗位方向正确，不把机构当岗位或反过来', () => {
    const imageInternship = out.candidates.find(c => c.type === 'INTERNSHIP' && c.title.includes('图像质检实习生'))
    expect(imageInternship).toBeTruthy()
    expect(imageInternship!.org).toContain('示例照明公司')
    const libraryInternship = out.candidates.find(c => c.type === 'INTERNSHIP' && c.title.includes('智能知识库实习生'))
    expect(libraryInternship).toBeTruthy()
    expect(libraryInternship!.org).toContain('示例馆藏研究院')
    const thesis = out.candidates.find(c => c.type === 'RESEARCH')
    expect(thesis!.title).toContain('毕业设计')
    expect(thesis!.org).toContain('示例大学')
  })

  it('PDF 断行碎片并回原文，91% 与事实问答不被截断', () => {
    const imageInternship = out.candidates.find(c => c.title.includes('图像质检实习生'))!
    expect(imageInternship.text).toContain('91% 准确率')
    expect(imageInternship.text).toContain('扫描干扰')
    const libraryInternship = out.candidates.find(c => c.title.includes('智能知识库实习生'))!
    expect(libraryInternship.text).toContain('事实问答')
    expect(libraryInternship.text).toContain('团队 2,450 条馆藏记录')
    expect(libraryInternship.text).not.toMatch(/独立完成 2,450/)
  })

  it('项目链接、工具调用、框架与人在回路均保留在项目事实里', () => {
    const project = out.candidates.find(c => c.title.includes('博物馆导览 Agent'))!
    expect(project.text).toContain('https://example.invalid/museum-guide')
    expect(project.text).toContain('Function Calling')
    expect(project.text).toContain('Tool Schema')
    expect(project.text).toContain('Registry')
    expect(project.text).toContain('Executor')
    expect(project.text).toContain('ToolMessage')
    expect(project.text).toContain('Agent Tool Loop')
    expect(project.text).toContain('LangGraph')
    expect(project.text).toContain('LangChain')
    expect(project.text).toContain('Human-in-the-loop')
  })

  it('奖项合并完整保留，不因短行丢项', () => {
    const awards = byType('COMPETITION')
    expect(awards).toHaveLength(1)
    expect(awards[0].title).toContain('一等奖')
    expect(awards[0].text).toContain('二等奖')
    expect(awards[0].text).toContain('三等奖')
    expect(awards[0].text).toContain('优秀奖')
    expect(awards[0].text).toContain('参与奖')
  })

  it('个人信息线索可回填，语言成绩作为独立技能候选', () => {
    const h = out.personHints
    expect(h.name).toBe('林若海')
    expect(h.phone).toBe('13800000000')
    expect(h.email).toBe('lin.ruohai@example.invalid')
    expect(h.school).toContain('示例科创大学')
    expect(h.degree).toContain('信息系统硕士')
    expect(h.expectedGraduation).toBe('2030-06')
    expect(h.jobIntention).toBe('AI 应用/算法')
    expect(h.languages.join('')).toContain('雅思')
    expect(h.links).toContain('https://example.invalid/museum-guide')
    expect(out.candidates.some(c => c.type === 'SKILL' && c.text.includes('雅思'))).toBe(true)
  })
})

function matchFixture(projectText: string, internshipText: string) {
  const s = buildSeed(new Date('2026-11-26T00:00:00Z'))
  const job = {
    ...s.jobs.find(j => j.id === 'J1')!,
    id: 'J-match',
    title: 'Agent 应用工程师',
    jdOriginal: `岗位职责：
1. 负责 Agent 应用开发，熟悉 Function Calling、Tool Schema、Registry / Executor、ToolMessage 与 Agent Tool Loop。
2. 使用 LangGraph、LangChain 等框架（如 LlamaIndex）搭建 RAG 与 Human-in-the-loop 流程。
任职要求：
1. 熟悉 Python、PyTorch，了解 QLoRA 微调。
2. 具备提示工程经验。`,
  }
  const base = s.versions.find(v => v.id === 'V1')!
  const version: ResumeVersion = {
    ...base,
    id: 'V-match',
    jobId: 'J-match',
    contentSnapshot: [
      { factId: 'F10', revision: 1, type: 'PROJECT', title: '博物馆导览 Agent', org: '个人项目', dateRange: '2029.02–2029.05', text: projectText },
      { factId: 'F11', revision: 3, type: 'INTERNSHIP', title: '模型开发实习', org: '示例照明公司', dateRange: '2029.06–2029.08', text: internshipText },
    ],
  }
  return { job, version }
}

const HEADING_LIKE_ENTRY = `李雷（虚构）
li.lei@example.invalid

教育背景
示例理工大学 计算机科学硕士 2023.09–2026.06
示例理工大学
GPA 3.7/4.0
主修课程：机器学习

示例理工大学 软件工程学士 2019.09–2023.06
本科毕业设计：示例检索系统

项目经历
智能客服系统（个人项目） 2026.01–2026.03
• 使用 Function Calling 完成工具调度，准确率 91%。
图书预约 Web 应用 2027.08-2027.9
• 完成课程项目页面。
`

describe('简历解析 v3：章节词、重复短行与毕业设计', () => {
  const out = parseResumeTextV2(HEADING_LIKE_ENTRY)

  it('以“项目”结尾的条目标题不会被误判为章节标题', () => {
    expect(out.candidates.filter(c => c.type === 'ACADEMIC')).toHaveLength(2)
    expect(out.candidates.filter(c => c.type === 'PROJECT')).toHaveLength(2)
    const project = out.candidates.find(c => c.title.includes('智能客服系统'))!
    expect(project.title).toBe('智能客服系统（个人项目）')
    expect(project.dateRange).toBe('2026.01–2026.03')
    expect(project.text).toContain('91%')
    expect(out.candidates.some(c => c.type === 'OTHER')).toBe(false)
  })

  it('章节内重复的短学校行并入当前条目，不额外生成候选', () => {
    expect(out.candidates).toHaveLength(5)
    expect(out.unassigned.every(u => !u.text.includes('示例理工大学'))).toBe(true)
  })

  it('教育章节中的毕业设计单独归为科研，不混进教育条目', () => {
    const research = out.candidates.filter(c => c.type === 'RESEARCH')
    expect(research).toHaveLength(1)
    expect(research[0].title).toContain('毕业设计')
    expect(out.candidates.find(c => c.type === 'ACADEMIC' && c.title.includes('软件工程学士'))!.text).not.toContain('毕业设计')
  })
})

describe('岗位匹配 v2：同义词、组合要求与证据边界', () => {
  const fullProject = '独立完成 Agent 应用开发；使用 Function Calling、Tool Schema、Registry / Executor、ToolMessage 与 Agent Tool Loop；用 LangGraph、LangChain 搭建 RAG 与 Human-in-the-loop；完成提示工程。'
  const fullInternship = '使用 Python、PyTorch 训练视觉模型，并用 QLoRA 微调开源模型。'

  it('工具调用链路的明确证据可支持，并回到 factId@revision', () => {
    const { job, version } = matchFixture(fullProject, fullInternship)
    const r = analyzeJobMatch(job, version)
    const tool = r.requirements.find(x => /Function Calling/i.test(x.text))!
    expect(tool.level).toBe('SUPPORTED')
    expect(tool.terms).toContain('Function Calling / 工具调用')
    expect(tool.matchedTerms).toContain('Function Calling / 工具调用')
    expect(tool.evidence.some(e => e.factId === 'F10' && e.revision === 1)).toBe(true)
    expect(tool.reason).toContain('博物馆导览 Agent')
  })

  it('框架示例合并为一类，不把 LlamaIndex 当额外缺口', () => {
    const { job, version } = matchFixture(fullProject, fullInternship)
    const r = analyzeJobMatch(job, version)
    const framework = r.requirements.find(x => /LangGraph/i.test(x.text))!
    expect(framework.terms).toContain('Agent 框架')
    expect(framework.terms).not.toContain('LlamaIndex')
    expect(framework.level).toBe('SUPPORTED')
    expect(framework.matchedTerms.join(' ')).toContain('LangGraph')
    expect(framework.reason).not.toContain('LlamaIndex')
  })

  it('只提到相关框架但不具备工具调用证据时，不自动判为掌握', () => {
    const { job, version } = matchFixture(
      '使用 LangGraph 搭建 Agent 应用，完成 RAG 检索。',
      '使用 Python 完成数据分析。',
    )
    const r = analyzeJobMatch(job, version)
    const tool = r.requirements.find(x => /Function Calling/i.test(x.text))!
    expect(tool.level).not.toBe('SUPPORTED')
    expect(tool.reason).toContain('Function Calling')
    const prompt = r.requirements.find(x => /提示工程/.test(x.text))!
    expect(prompt.level).toBe('MISSING')
  })

  it('Python 等逐项要求按真实证据区分支持与缺口', () => {
    const { job, version } = matchFixture('负责 Agent 应用开发。', fullInternship)
    const r = analyzeJobMatch(job, version)
    const py = r.requirements.find(x => x.terms.includes('Python'))!
    expect(py.level).toBe('SUPPORTED')
    expect(py.evidence.some(e => e.factId === 'F11' && e.revision === 3)).toBe(true)
    const qlora = r.requirements.find(x => x.terms.includes('QLoRA'))!
    expect(qlora.level).toBe('SUPPORTED')
  })
})
