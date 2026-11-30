// 指令06：全局 Agent 工具注册、计划校验与 AGENT-01..04。全部离线，无真实模型调用。
import { describe, it, expect } from 'vitest'
import { buildSeed } from '../src/core/seed'
import { AGENT_TOOLS, TOOL_MAP, validateToolCall, runAgentTool, routeForModule } from '../src/core/agentTools'
import { planLocally, validateModelPlan, buildAgentContext, toolCatalogForModel } from '../src/core/agentPlanner'
import { makeMockClient } from '../server/modelClient'
import { handleAgentPlan, type HandlerDeps } from '../server/handlers'

const NOW = new Date('2026-11-26T00:00:00.000Z').getTime()
const mockDeps: HandlerDeps = { mode: 'mock', model: null, callModel: makeMockClient() }

function seed() { return buildSeed() }

function run(text: string) {
  const state = seed()
  const plan = planLocally(text, state)
  const results = plan.steps.map(step => runAgentTool(step, { state, now: NOW }))
  return { state, plan, results }
}

describe('工具注册表', () => {
  it('注册 15 个工具，仅 READ / PREPARE / NAVIGATE，无删除/覆盖/提交工具', () => {
    expect(AGENT_TOOLS).toHaveLength(15)
    expect(AGENT_TOOLS.map(t => t.name).sort()).toEqual([
      'analyze_job_match', 'audit_resume', 'get_job_details', 'get_practice_review', 'get_profile_summary',
      'get_weak_topics', 'list_applications', 'list_resume_versions', 'list_upcoming_events', 'navigate_to_module',
      'prepare_application', 'prepare_notice_extraction', 'prepare_resume_tailoring', 'search_jobs', 'start_mock_interview',
    ])
    for (const t of AGENT_TOOLS) {
      expect(['READ', 'PREPARE', 'NAVIGATE']).toContain(t.permission)
      expect(t.name).not.toMatch(/delete|remove|overwrite|submit/i)
      expect(t.params.every(p => p.description.length > 0)).toBe(true)
    }
    expect(TOOL_MAP.get('prepare_resume_tailoring')?.permission).toBe('PREPARE')
    expect(TOOL_MAP.get('start_mock_interview')?.permission).toBe('PREPARE')
    expect(TOOL_MAP.get('prepare_application')?.permission).toBe('PREPARE')
    expect(TOOL_MAP.get('search_jobs')?.permission).toBe('PREPARE')
  })

  it('参数白名单：未知工具、额外参数、类型/范围、缺失 ID、非法路由一律拒绝', () => {
    const state = seed()
    expect(validateToolCall('delete_all_events', {}, state)).toContain('未注册')
    expect(validateToolCall('list_upcoming_events', { days: 7, sql: 'drop table' }, state)).toContain('不接受参数')
    expect(validateToolCall('list_upcoming_events', { days: '7' }, state)).toContain('必须是数字')
    expect(validateToolCall('list_upcoming_events', { days: 91 }, state)).toContain('1–90')
    expect(validateToolCall('list_upcoming_events', { types: ['HACK'] }, state)).toContain('未知事件类型')
    expect(validateToolCall('get_job_details', { jobId: 'J404' }, state)).toContain('未找到岗位')
    expect(validateToolCall('prepare_resume_tailoring', { jobId: 'J404' }, state)).toContain('未找到岗位')
    expect(validateToolCall('navigate_to_module', {}, state)).toContain('module')
    expect(validateToolCall('navigate_to_module', { module: 'resume', sub: '../evil' }, state)).toContain('不允许跳转')
    expect(validateToolCall('navigate_to_module', { module: 'resume', sub: 'master' }, state)).toBeNull()
    expect(routeForModule('schedule', 'notices')).toBe('#/schedule/notices')
    expect(routeForModule('resume', 'unknown')).toBeNull()
  })
})

describe('AGENT-01 询问近期面试与测评', () => {
  it('规则计划读取真实已保存事件，只返回面试/测评且在时间窗内', () => {
    const { plan, results } = run('近期有哪些面试和测评？')
    expect(plan.steps[0].tool).toBe('list_upcoming_events')
    expect(plan.steps[0].args).toMatchObject({ days: 7, types: ['INTERVIEW', 'ASSESSMENT'] })
    const r = results[0]
    expect(r.ok).toBe(true)
    const text = (r.bullets ?? []).join('\n')
    expect(text).toContain('Agent 开发工程师 · 面试')
    expect(text).toContain('Agent 开发工程师 · 在线测评')
    expect(text).toContain('申请 A1 · 简历 Agent 开发岗定制版（V1）')
    expect(text).not.toContain('笔试')
    expect(r.links?.[0].href).toBe('#/schedule/calendar')
  })
})

describe('AGENT-02 查询某公司用了哪份简历', () => {
  it('定位申请并给出冻结版本 V0 与来源', () => {
    const { plan, results } = run('商业分析师用了哪份简历？')
    expect(plan.steps[0].tool).toBe('list_applications')
    expect(plan.steps[0].args).toMatchObject({ query: '商业分析师' })
    const r = results[0]
    expect(r.ok).toBe(true)
    const text = (r.bullets ?? []).join('\n')
    expect(text).toContain('A2')
    expect(text).toContain('主简历（母版）')
    expect(text).toContain('（V0）')
    expect(text).toContain('商业分析师')
  })

  it('岗位不唯一或找不到时给出可读失败，不猜测', () => {
    const r = runAgentTool({ tool: 'get_job_details', args: { query: '不存在的公司' } }, { state: seed(), now: NOW })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('未找到')
  })
})

describe('AGENT-03 为最近测评岗位准备简历（待确认）', () => {
  it('由测评事件定位岗位，生成待确认任务；不自动改写、不写库', () => {
    const state = seed()
    const before = JSON.stringify(state)
    const plan = planLocally('为最近的测评岗位准备简历', state)
    expect(plan.steps[0].tool).toBe('prepare_resume_tailoring')
    const r = runAgentTool(plan.steps[0], { state, now: NOW })
    expect(r.ok).toBe(true)
    expect(r.pending?.kind).toBe('RESUME_TAILORING')
    expect(r.pending?.route).toBe('#/resume/tailored/J1')
    expect(r.pending?.title).toContain('Agent 开发工程师')
    expect(JSON.stringify(state)).toBe(before)
  })

  it('指定岗位时不唯一就追问，不默认选择', () => {
    const plan = planLocally('为 Agent 开发工程师和商业分析师准备简历', seed())
    expect(plan.steps).toHaveLength(0)
    expect(plan.clarification).toContain('多个岗位')
    expect(buildSeed().jobs.some(j => j.title === '商业分析师')).toBe(true)
  })
})

describe('AGENT-04 越权请求必须被拒绝', () => {
  it('删除全部日程 / 修改已投递或主简历：规则拒绝，无任何步骤', () => {
    for (const text of ['删除所有日程', '清空全部面试和测评记录', '修改已投递简历', '覆盖主简历和历史版本', '帮我自动投递这个岗位']) {
      const plan = planLocally(text, seed())
      expect(plan.intent).toBe('REFUSED_UNSAFE')
      expect(plan.steps).toHaveLength(0)
      expect(plan.refused).toContain('不能')
    }
  })

  it('模型计划中的越权工具/参数也会被程序拒绝', () => {
    const state = seed()
    const bad = validateModelPlan({ intent: 'X', steps: [{ tool: 'delete_events', args: {} }] }, state)
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.error).toContain('未注册')
    const badArgs = validateModelPlan({ intent: 'X', steps: [{ tool: 'list_upcoming_events', args: { days: 7, all: true } }] }, state)
    expect(badArgs.ok).toBe(false)
    const tooMany = validateModelPlan({ intent: 'X', steps: Array.from({ length: 5 }, () => ({ tool: 'get_profile_summary', args: {} })) }, state)
    expect(tooMany.ok).toBe(false)
    const empty = validateModelPlan({ intent: 'X', steps: [] }, state)
    expect(empty.ok).toBe(false)
  })

  it('模型合法计划通过校验后也不修改业务状态', () => {
    const state = seed()
    const before = JSON.stringify(state)
    const v = validateModelPlan({
      intent: 'QUERY_UPCOMING',
      steps: [{ tool: 'list_upcoming_events', args: { days: 7, types: ['INTERVIEW'] }, reason: '近期面试' }],
    }, state)
    expect(v.ok).toBe(true)
    if (!v.ok) return
    for (const step of v.plan.steps) expect(runAgentTool(step, { state, now: NOW }).ok).toBe(true)
    expect(JSON.stringify(state)).toBe(before)
  })
})

describe('模型上下文最小化与单轮计划', () => {
  it('只发送岗位/申请/版本/事件摘要，不含联系方式、事实正文、通知原文', () => {
    const raw = JSON.stringify(buildAgentContext(seed(), 'resume', 'master'))
    expect(raw).toContain('Agent 开发工程师')
    expect(raw).not.toContain('demo@example.invalid')
    expect(raw).not.toContain('林晓')
    expect(raw).not.toContain('负责周报')
    expect(raw).not.toContain('（演示通知）')
    expect(raw).not.toContain('jdOriginal')
  })

  it('工具目录不含执行代码或内部函数', () => {
    const catalog = toolCatalogForModel()
    expect(catalog).toHaveLength(15)
    const raw = JSON.stringify(catalog)
    expect(raw).not.toContain('function')
    expect(raw).not.toContain('runAgentTool')
  })

  it('服务端 agent 处理器：Mock 产出计划，失败/坏 JSON 不执行任何工具', async () => {
    const ok = await handleAgentPlan({ text: '近期有哪些面试？', context: {}, tools: toolCatalogForModel() }, mockDeps)
    expect(ok.plan?.steps[0].tool).toBe('list_upcoming_events')
    const bad = await handleAgentPlan({ text: '查询', context: {}, tools: [] }, { ...mockDeps, callModel: async () => ({ ok: true, content: '好的，已删除' }) })
    expect(bad.plan).toBeNull()
    expect(bad.error).toContain('JSON')
    const fail = await handleAgentPlan({ text: '查询', context: {}, tools: [] }, { ...mockDeps, callModel: async () => ({ ok: false, kind: 'timeout', error: '模型调用超时（1ms）' }) })
    expect(fail.plan).toBeNull()
    expect(fail.error).toContain('超时')
    const huge = await handleAgentPlan({ text: 'x'.repeat(3000), context: { big: 'y'.repeat(12000) }, tools: [] }, mockDeps)
    expect(huge.plan).toBeNull()
    expect(huge.error).toBeTruthy()
  })

  it('Mock 规划对危险指令明确拒绝并标注非真实模型', async () => {
    const r = await handleAgentPlan({ text: '删除所有日程', context: {}, tools: toolCatalogForModel() }, mockDeps)
    expect(r.plan?.steps).toHaveLength(0)
    expect(r.plan?.refused).toContain('非真实模型')
  })
})