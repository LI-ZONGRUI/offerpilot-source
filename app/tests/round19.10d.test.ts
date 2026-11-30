import { describe, expect, it } from 'vitest'
import { buildSeed } from '../src/core/seed'
import { AGENT_TOOLS } from '../src/core/agentTools'
import type { AgentPlan } from '../src/core/agentTypes'
import {
  RULE_SOURCE, buildReplyFromResults, clarificationPayload, contextActions, executeAgentPlan,
  getPageContext, homeActions, readableText, resolveAction,
} from '../src/core/agentExperience'
import { planLocally } from '../src/core/agentPlanner'

const NOW = new Date('2026-11-29T08:00:00Z')
const seed = () => buildSeed(NOW)

function runPlan(plan: AgentPlan, s = seed()) {
  const results = executeAgentPlan(plan, s, NOW.getTime(), 'demo')
  return { results, reply: buildReplyFromResults(plan, results, s, RULE_SOURCE) }
}

describe('10D 页面上下文识别', () => {
  it('默认落在主简历，未知模块回退到可执行页面', () => {
    const s = seed()
    expect(getPageContext('', s)).toMatchObject({ module: 'resume', sub: 'master', pageLabel: '主简历' })
    expect(getPageContext('#/schedule', s)).toMatchObject({ module: 'schedule', sub: 'dashboard' })
    expect(getPageContext('#/not-a-module', s)).toMatchObject({ module: 'resume', sub: 'master' })
  })

  it('识别岗位匹配的岗位与版本，并显示可读对象名', () => {
    const s = seed()
    const ctx = getPageContext('#/match/J1/V1', s)
    expect(ctx.job?.id).toBe('J1')
    expect(ctx.version?.id).toBe('V1')
    expect(ctx.objectLabel).toContain('示例智能科技（虚构）')
    expect(ctx.objectLabel).toContain('Agent 开发岗定制版')
  })

  it('简历诊断页优先显示当前版本而不是只显示岗位', () => {
    const s = seed()
    const ctx = getPageContext('#/resume/audit/V1', s)
    expect(ctx.version?.id).toBe('V1')
    expect(ctx.objectLabel).toContain('Agent 开发岗定制版')
    expect(ctx.objectLabel).toContain('Agent 开发工程师')
  })

  it('识别看板申请、日历事件和投递准备中的申请绑定', () => {
    const s = seed()
    const kanban = getPageContext('#/schedule/kanban/A1', s)
    expect(kanban.application?.id).toBe('A1')
    expect(kanban.job?.id).toBe('J1')
    expect(kanban.version?.id).toBe('V1')

    const calendar = getPageContext('#/schedule/calendar/E1', s)
    expect(calendar.event?.id).toBe('E1')
    expect(calendar.application?.id).toBe('A1')
    expect(calendar.job?.id).toBe('J1')

    const apply = getPageContext('#/apply?app=A1&job=J1&resume=V1', s)
    expect(apply.application?.id).toBe('A1')
    expect(apply.version?.id).toBe('V1')

    const emptyKanban = getPageContext('#/schedule/kanban', s)
    expect(emptyKanban.application).toBeNull()
  })

  it('不同页面给出 2–4 个相关操作，且都能落到真实工具或可读选择', () => {
    const s = seed()
    const pages = [
      getPageContext('#/resume/master', s),
      getPageContext('#/match/J1/V1', s),
      getPageContext('#/schedule/dashboard', s),
      getPageContext('#/apply?app=A1', s),
    ]
    const allIds = new Set<string>()
    for (const ctx of pages) {
      const actions = contextActions(ctx, s)
      expect(actions.length).toBeGreaterThanOrEqual(2)
      expect(actions.length).toBeLessThanOrEqual(4)
      for (const action of actions) {
        allIds.add(action.id)
        const resolution = resolveAction(action.id, ctx, s)
        expect(resolution.kind === 'message' ? 'message' : 'runnable').toBe('runnable')
        expect(action.label).not.toMatch(/get_|list_|prepare_|start_|analyze_|audit_/)
      }
    }
    expect(allIds.size).toBeGreaterThanOrEqual(6)
  })
})

describe('10D 助手首页与诚实降级', () => {
  it('首页只提供四个真实可执行的求职入口', () => {
    expect(homeActions().map(a => a.label)).toEqual([
      '帮我规划求职方向', '帮我检查简历', '帮我查看近期安排', '陪我练习面试',
    ])
    const s = seed()
    const ctx = getPageContext('', s)
    expect(resolveAction('home.plan', ctx, s)).toMatchObject({
      kind: 'execute',
      plan: { intent: 'CAREER_PLAN' },
    })
    expect(resolveAction('home.schedule', ctx, s)).toMatchObject({
      kind: 'execute',
      plan: { steps: [{ tool: 'list_upcoming_events', args: { days: 14 } }] },
    })
  })

  it('多份版本、多个申请时使用可读名称让用户选择，不擅自猜测', () => {
    const s = seed()
    const ctx = getPageContext('', s)
    const audit = resolveAction('home.audit', ctx, s)
    expect(audit.kind).toBe('choice')
    if (audit.kind === 'choice') {
      expect(audit.prompt.options.length).toBeGreaterThan(1)
      expect(audit.prompt.options.map(o => o.label)).toContain('Agent 开发岗定制版')
      expect(JSON.stringify(audit.prompt.options.map(o => [o.label, o.description]))).not.toMatch(/\bV[0-9]\b/)
      expect(audit.prompt.options.every(o => o.plan?.steps[0]?.tool === 'audit_resume')).toBe(true)
    }

    const interview = resolveAction('home.interview', ctx, s)
    expect(interview.kind).toBe('choice')
    if (interview.kind === 'choice') {
      const labels = interview.prompt.options.map(o => o.label)
      expect(labels.length).toBeGreaterThan(1)
      expect(labels).toContain('示例智能科技（虚构） · Agent 开发工程师')
      expect(labels).toContain('样例咨询（虚构） · 商业分析师')
      expect(labels.every(label => label.includes(' · '))).toBe(true)
      const descriptions = interview.prompt.options.map(o => o.description ?? '')
      expect(new Set(descriptions).size).toBe(descriptions.length)
      expect(descriptions.every(text => text.includes('投递'))).toBe(true)
      expect(JSON.stringify(interview.prompt.options.map(o => [o.label, o.description]))).not.toMatch(/\bA[0-9]\b/)
      expect(interview.prompt.options.every(o => o.plan?.steps[0]?.tool === 'start_mock_interview')).toBe(true)
    }
  })

  it('缺少版本或申请时返回诚实引导，而不是固定成功', () => {
    const empty = { ...seed(), versions: [], applications: [] }
    const ctx = getPageContext('#/resume/master', empty)
    const audit = resolveAction('home.audit', ctx, empty)
    expect(audit.kind).toBe('message')
    if (audit.kind === 'message') {
      expect(audit.payload.reply.title).toContain('还没有可检查的简历')
      expect(audit.payload.reply.links[0]).toMatchObject({ href: '#/resume/tailored', primary: true })
    }

    const interview = resolveAction('home.interview', ctx, empty)
    expect(interview.kind).toBe('message')
    if (interview.kind === 'message') {
      expect(interview.payload.reply.title).toContain('暂时还不能开始模拟面试')
      expect(interview.payload.reply.sections[0].text).toContain('已绑定冻结简历的申请')
    }
  })
})

describe('10D 业务结果转为可读卡片', () => {
  it('岗位匹配展示优势、缺口和可点击详情', () => {
    const { results, reply } = runPlan({
      intent: 'ANALYZE_JOB_MATCH',
      steps: [{ tool: 'analyze_job_match', args: { jobId: 'J1', resumeVersionId: 'V1' } }],
    })
    const view = results[0].view
    expect(view?.kind).toBe('MATCH')
    expect(reply.title).toBe('岗位匹配分析')
    expect(reply.stats?.map(x => x.label)).toEqual(['已支持', '部分支持', '缺失'])
    expect(reply.sections.some(x => x.kind === 'list' || x.kind === 'rows')).toBe(true)
    expect(reply.links.some(l => l.href.startsWith('#/match/'))).toBe(true)
    const visible = JSON.stringify(reply.sections)
    expect(visible).not.toMatch(/\bJ1\b/)
    expect(visible).not.toMatch(/\bV1\b/)
  })

  it('简历诊断展示维度分数和优先修改项', () => {
    const { results, reply } = runPlan({
      intent: 'AUDIT_RESUME',
      steps: [{ tool: 'audit_resume', args: { resumeVersionId: 'V1' } }],
    })
    expect(results[0].view?.kind).toBe('AUDIT')
    expect(reply.title).toBe('简历诊断')
    expect(reply.sections.some(x => x.kind === 'bars' && (x.bars?.length ?? 0) > 0)).toBe(true)
    expect(reply.note).toContain('只读')
    expect(reply.links.some(l => l.href.startsWith('#/resume/audit/'))).toBe(true)
  })

  it('近期安排、申请进度和版本列表都带有真实业务跳转', () => {
    const events = runPlan({
      intent: 'QUERY_UPCOMING',
      steps: [{ tool: 'list_upcoming_events', args: { days: 14 } }],
    })
    expect(events.reply.title).toBe('近期安排')
    const eventRows = events.reply.sections.find(x => x.kind === 'rows')?.rows ?? []
    expect(eventRows.length).toBeGreaterThan(0)
    expect(eventRows.every(r => r.href?.startsWith('#/schedule/calendar/'))).toBe(true)

    const apps = runPlan({ intent: 'QUERY_APPLICATIONS', steps: [{ tool: 'list_applications', args: {} }] })
    expect(apps.reply.title).toBe('申请进度')
    const appRows = apps.reply.sections.find(x => x.kind === 'rows')?.rows ?? []
    expect(appRows.every(r => r.href?.startsWith('#/schedule/kanban/'))).toBe(true)

    const versions = runPlan({ intent: 'QUERY_VERSIONS', steps: [{ tool: 'list_resume_versions', args: {} }] })
    expect(versions.reply.title).toBe('简历版本')
    const versionRows = versions.reply.sections.find(x => x.kind === 'rows')?.rows ?? []
    expect(versionRows.every(r => r.href?.startsWith('#/resume/audit/'))).toBe(true)
  })

  it('求职规划由已保存数据生成，并明确是本地规则', () => {
    const s = seed()
    const { reply } = runPlan({
      intent: 'CAREER_PLAN',
      steps: [
        { tool: 'get_profile_summary', args: {} },
        { tool: 'list_applications', args: {} },
        { tool: 'list_upcoming_events', args: { days: 14 } },
      ],
    }, s)
    expect(reply.title).toBe('求职进展与下一步')
    expect(reply.stats?.map(x => x.label)).toContain('申请')
    expect(reply.stats?.find(x => x.label === '申请')?.value).toBe(String(s.applications.length))
    expect(reply.sections.some(x => x.kind === 'rows' && x.title === '下一步建议')).toBe(true)
    expect(reply.note).toContain('本地规则')
    expect(reply.note).toContain('不调用模型')
    expect(reply.source).toBe(RULE_SOURCE)
  })

  it('本地规划覆盖求职规划与多版本简历检查', () => {
    const s = seed()
    expect(planLocally('帮我规划求职方向', s)).toMatchObject({
      intent: 'CAREER_PLAN',
      steps: [{ tool: 'get_profile_summary' }, { tool: 'list_applications' }, { tool: 'list_upcoming_events' }],
    })
    const audit = planLocally('帮我检查简历', s)
    expect(audit.steps).toHaveLength(0)
    expect(audit.clarification).toContain('哪一版')
    expect((audit.choices ?? []).length).toBeGreaterThan(1)
    expect((audit.choices ?? []).every(c => !/\bV[0-9]\b/.test(c.label))).toBe(true)
  })
})

describe('10D 默认展示不泄露内部 ID', () => {
  it('澄清文本与选项标签去除内部编号', () => {
    const payload = clarificationPayload({
      intent: 'CLARIFY',
      steps: [],
      clarification: '请选择申请 A1 继续，或检查版本 V1。',
      choices: [{ label: '申请 A1', value: '继续' }],
    })
    expect(payload.reply.sections[0].text).toContain('这条申请')
    expect(payload.reply.sections[0].text).not.toContain('A1')
    expect(payload.choices?.options[0].label).toBe('这条申请')
    expect(readableText('岗位 J1（J1）已就绪')).toBe('这个岗位已就绪')
  })

  it('仍保留全部 15 个白名单工具', () => {
    expect(AGENT_TOOLS).toHaveLength(15)
  })
})
