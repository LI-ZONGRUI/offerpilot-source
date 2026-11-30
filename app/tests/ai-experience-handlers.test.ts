import { describe, expect, it, vi } from 'vitest'
import type {
  AgentConversationPayload,
  DynamicAssessmentPayload,
  ModelFactInput,
} from '../src/core/aiTypes'
import { makeMockClient, type ModelCallResult } from '../server/modelClient'
import {
  handleAgentConversation,
  handleDynamicAssessment,
  type AssessmentHandlerDeps,
} from '../server/aiExperienceHandlers'
import type { HandlerDeps } from '../server/handlers'
import { validateDynamicAssessment } from '../src/core/dynamicAssessment'

const fact: ModelFactInput = {
  factId: 'F1', revision: 2, type: 'PROJECT', title: '检索项目',
  org: '示例科技有限公司', dateRange: '2026', text: '负责检索服务与离线评估。',
}

const tools: AgentConversationPayload['tools'] = [
  {
    name: 'get_job_details', permission: 'READ', description: '查看岗位详情',
    params: [{ name: 'jobId', type: 'string', required: true }],
  },
  {
    name: 'list_upcoming_events', permission: 'READ', description: '查看近期日程',
    params: [
      { name: 'days', type: 'number', required: false },
      { name: 'types', type: 'string[]', required: false },
    ],
  },
]

function agentPayload(): AgentConversationPayload {
  return {
    text: '查看岗位 J1 和未来 7 天的面试',
    context: {
      module: 'jobs', sub: 'detail', current: { jobId: 'J1' },
      jobs: [{ id: 'J1', company: '示例公司', title: '开发工程师', secret: '不应发送' }],
      applications: [{ id: 'A1', jobId: 'J1', stage: 'INTERVIEW', versionId: null, email: 'private@example.invalid' }],
      versions: [{ id: 'V1', name: '定制版', jobId: 'J1', rawText: '不应发送' }],
      events: [{ id: 'E1', type: 'INTERVIEW', title: '一面', startUtc: '2026-12-01T08:00:00Z', status: 'CONFIRMED', rawText: '不应发送' }],
      person: { phone: '13800138000' },
    } as unknown as AgentConversationPayload['context'],
    tools,
    history: Array.from({ length: 8 }, (_, index) => ({
      role: index % 2 === 0 ? 'user' as const : 'assistant' as const,
      content: `历史消息 ${index} private${index}@example.invalid`,
      createdAt: `2026-11-${String(index + 1).padStart(2, '0')}T00:00:00Z`,
      secret: '不应发送',
    })),
    observations: Array.from({ length: 10 }, (_, index) => ({
      tool: index % 2 === 0 ? 'get_job_details' : 'list_upcoming_events',
      ok: true,
      summary: `观察 ${index} private${index}@example.invalid`,
      bullets: [`要点 ${index}`],
      raw: '不应发送',
    })),
    facts: [{ ...fact, evidenceRef: '证据不应发送', contact: 'private@example.invalid' } as unknown as ModelFactInput],
  }
}

function agentOutput() {
  return {
    reply: '已根据授权上下文整理，邮箱 private@example.invalid 已脱敏。',
    plan: {
      intent: 'QUERY_JOB_AND_EVENTS',
      steps: [
        { tool: 'get_job_details', args: { jobId: 'J1' }, reason: '查询当前岗位' },
        { tool: 'list_upcoming_events', args: { days: 7, types: ['INTERVIEW'] }, reason: '查询面试' },
      ],
      choices: [{ label: '查看详情', value: '查看 J1', description: '岗位详情' }],
    },
    questions: ['需要同时查看笔试吗？'],
  }
}

function assessmentPayload(): DynamicAssessmentPayload {
  return {
    job: { id: 'J1', company: '示例公司', title: '开发工程师', salary: '不应发送' },
    jd: '负责检索服务，理解评估方法。联系方式 private@example.invalid',
    facts: [{ ...fact, evidenceRef: '不应发送' } as unknown as ModelFactInput],
    weakTopics: ['检索评估', '检索评估', '系统设计'],
  } as unknown as DynamicAssessmentPayload
}

function assessmentOutput() {
  return {
    assessmentId: 'model-forged-id', generatedAt: '1999-01-01', provider: 'mock',
    questions: Array.from({ length: 5 }, (_, index) => ({
      id: 'model-forged-question', prompt: `问题 ${index + 1}`, options: ['甲', '乙', '丙', '丁'],
      answerIndex: index % 4, explanation: `解析 ${index + 1}`, tag: `标签 ${index + 1}`,
    })),
  }
}

function fakeClient(content: string) {
  return vi.fn(async (_task: string, _userJson: string): Promise<ModelCallResult> => ({ ok: true, content }))
}

const agentDeps = (callModel: HandlerDeps['callModel']): HandlerDeps => ({ mode: 'real', model: 'fake-model', callModel })
const assessmentDeps = (callModel: HandlerDeps['callModel']): AssessmentHandlerDeps => ({
  mode: 'real', model: 'fake-model', callModel, provider: 'ai',
})

describe('handleAgentConversation', () => {
  it('rebuilds a minimal payload, calls agent once, and returns a validated plan', async () => {
    const callModel = fakeClient(JSON.stringify(agentOutput()))
    const result = await handleAgentConversation(agentPayload(), agentDeps(callModel))

    expect(callModel).toHaveBeenCalledTimes(1)
    expect(callModel.mock.calls[0][0]).toBe('conversation')
    const sent = JSON.parse(callModel.mock.calls[0][1]) as AgentConversationPayload
    expect(Object.keys(sent).sort()).toEqual(['context', 'facts', 'history', 'observations', 'text', 'tools'])
    expect(sent.context.jobs[0]).toEqual({ id: 'J1', company: '示例公司', title: '开发工程师' })
    expect(sent.context).not.toHaveProperty('person')
    expect(sent.history).toHaveLength(6)
    expect(sent.history[0].content).toContain('历史消息 2')
    expect(sent.observations).toHaveLength(8)
    expect(sent.observations[0].summary).toContain('观察 2')
    expect(sent.facts[0]).toEqual(fact)
    expect(callModel.mock.calls[0][1]).not.toContain('private')
    expect(callModel.mock.calls[0][1]).not.toContain('不应发送')

    expect(result.error).toBeUndefined()
    expect(result.reply).toContain('[邮箱已脱敏]')
    expect(result.reply).not.toContain('private@')
    expect(result.plan?.steps.map(step => step.tool)).toEqual(['get_job_details', 'list_upcoming_events'])
    expect(result.plan?.steps[1].args).toEqual({ days: 7, types: ['INTERVIEW'] })
    expect(result.questions).toEqual(['需要同时查看笔试吗？'])
  })

  it('accepts a reply without a plan', async () => {
    const result = await handleAgentConversation(agentPayload(), agentDeps(fakeClient(JSON.stringify({ reply: '请问要查询哪个岗位？' }))))
    expect(result).toMatchObject({ reply: '请问要查询哪个岗位？', plan: null, questions: [] })
  })

  it('keeps ordinary Mock follow-ups conversational instead of returning an invalid empty plan', async () => {
    const result = await handleAgentConversation(
      { ...agentPayload(), text: '那我这一周应该优先准备什么？' },
      { mode: 'mock', model: 'mock', callModel: makeMockClient() },
    )
    expect(result.error).toBeUndefined()
    expect(result.plan).toBeNull()
    expect(result.reply).toContain('Mock 对话')
  })

  it.each([
    ['invalid JSON', 'not json'],
    ['non-object root', '[]'],
    ['empty reply', JSON.stringify({ reply: ' ' })],
  ])('rejects unusable model responses: %s', async (_label, content) => {
    const result = await handleAgentConversation(agentPayload(), agentDeps(fakeClient(content)))
    expect(result.plan).toBeNull()
    expect(result.reply).toBe('')
    expect(result.error).toBeTruthy()
    expect(result.error).not.toContain('private@example.invalid')
  })

  it.each([
    ['unknown tool', { intent: 'X', steps: [{ tool: 'delete_all', args: {} }] }],
    ['undeclared argument', { intent: 'X', steps: [{ tool: 'get_job_details', args: { jobId: 'J1', secret: 'x' } }] }],
    ['missing required argument', { intent: 'X', steps: [{ tool: 'get_job_details', args: {} }] }],
    ['wrong argument type', { intent: 'X', steps: [{ tool: 'get_job_details', args: { jobId: 1 } }] }],
    ['too many steps', { intent: 'X', steps: Array.from({ length: 5 }, () => ({ tool: 'get_job_details', args: { jobId: 'J1' } })) }],
    ['empty plan', { intent: 'X', steps: [] }],
  ])('never executes an invalid plan but keeps the guarded reply: %s', async (_label, plan) => {
    const result = await handleAgentConversation(agentPayload(), agentDeps(fakeClient(JSON.stringify({ reply: '可以，我先说明建议。', plan }))))
    expect(result.error).toBeUndefined()
    expect(result.reply).toBe('可以，我先说明建议。')
    expect(result.plan).toBeNull()
  })

  it('keeps the reply when the model returns a non-array questions field', async () => {
    const result = await handleAgentConversation(agentPayload(), agentDeps(fakeClient(JSON.stringify({ reply: '可以。', questions: 'x' }))))
    expect(result.error).toBeUndefined()
    expect(result.reply).toBe('可以。')
    expect(result.questions).toEqual([])
  })

  it('reproduces the first real-call failure: empty tool catalog with a model-invented plan', async () => {
    const payload = { ...agentPayload(), tools: [], observations: [] }
    const content = JSON.stringify({
      reply: '建议先从项目复盘、岗位匹配和模拟面试三方面准备。',
      plan: { intent: 'QUERY_JOB', steps: [{ tool: 'get_job_details', args: { jobId: 'J1' } }] },
    })
    const result = await handleAgentConversation(payload, agentDeps(fakeClient(content)))
    expect(result.error).toBeUndefined()
    expect(result.reply).toContain('三方面准备')
    expect(result.plan).toBeNull()
  })

  it('still applies the fact guardrail when an invalid plan accompanies the reply', async () => {
    const content = JSON.stringify({
      reply: '我在星河科技有限公司负责过核心检索系统。',
      plan: { intent: 'X', steps: [{ tool: 'delete_all', args: {} }] },
    })
    const result = await handleAgentConversation(agentPayload(), agentDeps(fakeClient(content)))
    expect(result.reply).toBe('')
    expect(result.error).toContain('授权事实')
    expect(result.error).not.toContain('星河科技')
  })

  it('rejects replies that fabricate a personal experience or achievement', async () => {
    for (const reply of [
      '我在星河科技有限公司负责过核心检索系统。',
      '我在示例科技有限公司负责的检索项目提升了 90% 的准确率。',
    ]) {
      const content = JSON.stringify({ reply })
      const result = await handleAgentConversation(agentPayload(), agentDeps(fakeClient(content)))
      expect(result.reply).toBe('')
      expect(result.error).toContain('授权事实')
      expect(result.error).not.toContain('星河科技')
      expect(result.error).not.toContain('90%')
    }
  })

  it('reproduces the second real-call failure: numbered schedule items are not fabricated metrics', async () => {
    const content = JSON.stringify({
      reply: '我建议今天优先做三件事：1. 先复习 J1 岗位的检索要点；2. 准备未来 7 天内的面试；3. 更新 V1 定制版简历。',
    })
    const result = await handleAgentConversation(agentPayload(), agentDeps(fakeClient(content)))
    expect(result.error).toBeUndefined()
    expect(result.reply).toContain('三件事')
  })

  it('accepts schedule dates and durations that come from the applicant’s own context', async () => {
    const content = JSON.stringify({
      reply: '我建议把今天分成 3 段：1. 上午投入 90 分钟准备 12 月 1 日的一面；2. 下午整理项目复盘；3. 晚上更新简历。',
    })
    const result = await handleAgentConversation(agentPayload(), agentDeps(fakeClient(content)))
    expect(result.error).toBeUndefined()
    expect(result.reply).toContain('12 月 1 日')
  })

  it('still rejects fabricated achievements even when the sentence mentions today', async () => {
    const content = JSON.stringify({ reply: '我今天完成了 99 个商业项目，客户满意度 88%。' })
    const result = await handleAgentConversation(agentPayload(), agentDeps(fakeClient(content)))
    expect(result.reply).toBe('')
    expect(result.error).toContain('授权事实')
  })

  it.each([
    ['empty message', { text: ' ' }],
    ['array context', { context: [] }],
    ['malformed context list', { context: { jobs: 'J1' } }],
    ['malformed history', { history: [{ role: 'system', content: 'x', createdAt: 'x' }] }],
    ['unknown observation tool', { observations: [{ tool: 'unknown', ok: true, summary: 'x' }] }],
    ['malformed facts', { facts: [{ ...fact, revision: 0 }] }],
  ])('rejects malformed context before calling the model: %s', async (_label, patch) => {
    const callModel = fakeClient(JSON.stringify(agentOutput()))
    const result = await handleAgentConversation({ ...agentPayload(), ...patch } as AgentConversationPayload, agentDeps(callModel))
    expect(result.error).toBeTruthy()
    expect(callModel).not.toHaveBeenCalled()
  })

  it('rejects oversized input and hides provider error details', async () => {
    const callModel = fakeClient(JSON.stringify(agentOutput()))
    const oversized = await handleAgentConversation({ ...agentPayload(), text: 'x'.repeat(18001) }, agentDeps(callModel))
    expect(oversized.error).toContain('上限')
    expect(callModel).not.toHaveBeenCalled()

    const unsafeDeps: HandlerDeps = {
      mode: 'real', model: 'fake-model',
      callModel: async () => ({ ok: false, kind: 'upstream', error: 'private@example.invalid raw secret' }),
    }
    const failed = await handleAgentConversation(agentPayload(), unsafeDeps)
    expect(failed.error).toBe('模型调用失败，请稍后重试')
    expect(failed.error).not.toContain('private@')
  })
})

describe('handleDynamicAssessment', () => {
  it('generates five distinct Mock questions even without weak topics', async () => {
    const result = await handleDynamicAssessment(
      { ...assessmentPayload(), weakTopics: [] },
      { mode: 'mock', model: 'mock', provider: 'mock', callModel: makeMockClient() },
    )
    expect(result.error).toBeUndefined()
    expect(result.assessment?.questions).toHaveLength(5)
    expect(new Set(result.assessment?.questions.map(question => question.id)).size).toBe(5)
    expect(new Set(result.assessment?.questions.map(question => question.prompt)).size).toBe(5)
    expect(validateDynamicAssessment(result.assessment).ok).toBe(true)
    for (const question of result.assessment!.questions) {
      expect(question.options).toHaveLength(4)
      expect(question.prompt).toContain('开发工程师')
    }
  })

  it('calls assessment once and generates exactly five server-identified questions', async () => {
    const callModel = fakeClient(JSON.stringify(assessmentOutput()))
    const result = await handleDynamicAssessment(assessmentPayload(), assessmentDeps(callModel))

    expect(callModel).toHaveBeenCalledTimes(1)
    expect(callModel.mock.calls[0][0]).toBe('assessment')
    const sent = JSON.parse(callModel.mock.calls[0][1]) as DynamicAssessmentPayload
    expect(Object.keys(sent).sort()).toEqual(['facts', 'jd', 'job', 'weakTopics'])
    expect(sent.job).toEqual({ id: 'J1', company: '示例公司', title: '开发工程师' })
    expect(sent.facts).toEqual([fact])
    expect(sent.weakTopics).toEqual(['检索评估', '系统设计'])
    expect(callModel.mock.calls[0][1]).not.toContain('private@example.invalid')
    expect(callModel.mock.calls[0][1]).not.toContain('不应发送')

    expect(result.error).toBeUndefined()
    expect(result.assessment).toMatchObject({
      jobId: 'J1', company: '示例公司', title: '开发工程师', provider: 'ai', model: 'fake-model',
    })
    expect(result.assessment?.assessmentId).toMatch(/^assessment-/)
    expect(result.assessment?.assessmentId).not.toBe('model-forged-id')
    expect(new Date(result.assessment!.generatedAt).toISOString()).toBe(result.assessment?.generatedAt)
    expect(result.assessment?.questions).toHaveLength(5)
    expect(new Set(result.assessment?.questions.map(question => question.id)).size).toBe(5)
    for (const [index, question] of result.assessment!.questions.entries()) {
      expect(question.id).toContain(result.assessment!.assessmentId)
      expect(question.id).not.toBe('model-forged-question')
      expect(question.options).toHaveLength(4)
      expect(question.answerIndex).toBe(index % 4)
      expect(question.prompt).toBe(`问题 ${index + 1}`)
      expect(question.explanation).toBe(`解析 ${index + 1}`)
      expect(question.tag).toBe(`标签 ${index + 1}`)
    }
  })

  it.each([
    ['invalid JSON', 'not json'],
    ['non-object root', '[]'],
    ['four questions', { questions: assessmentOutput().questions.slice(0, 4) }],
    ['six questions', { questions: [...assessmentOutput().questions, assessmentOutput().questions[0]] }],
    ['three options', { questions: assessmentOutput().questions.map((q, i) => i ? q : { ...q, options: q.options.slice(0, 3) }) }],
    ['five options', { questions: assessmentOutput().questions.map((q, i) => i ? q : { ...q, options: [...q.options, '戊'] }) }],
    ['negative answer', { questions: assessmentOutput().questions.map((q, i) => i ? q : { ...q, answerIndex: -1 }) }],
    ['answer out of range', { questions: assessmentOutput().questions.map((q, i) => i ? q : { ...q, answerIndex: 4 }) }],
    ['fractional answer', { questions: assessmentOutput().questions.map((q, i) => i ? q : { ...q, answerIndex: 1.5 }) }],
    ['empty prompt', { questions: assessmentOutput().questions.map((q, i) => i ? q : { ...q, prompt: ' ' }) }],
    ['empty explanation', { questions: assessmentOutput().questions.map((q, i) => i ? q : { ...q, explanation: '' }) }],
    ['empty tag', { questions: assessmentOutput().questions.map((q, i) => i ? q : { ...q, tag: '' }) }],
    ['empty option', { questions: assessmentOutput().questions.map((q, i) => i ? q : { ...q, options: ['甲', ' ', '丙', '丁'] }) }],
  ])('rejects the entire assessment for malformed output: %s', async (_label, output) => {
    const content = typeof output === 'string' ? output : JSON.stringify(output)
    const result = await handleDynamicAssessment(assessmentPayload(), assessmentDeps(fakeClient(content)))
    expect(result.assessment).toBeNull()
    expect(result.error).toBeTruthy()
    expect(result.error).not.toContain('model-forged')
  })

  it.each([
    ['missing job id', { job: { company: '示例公司', title: '开发工程师' } }],
    ['missing company', { job: { id: 'J1', title: '开发工程师' } }],
    ['empty JD', { jd: ' ' }],
    ['malformed fact', { facts: [{ ...fact, type: 'UNKNOWN' }] }],
    ['malformed weak topics', { weakTopics: '检索' }],
    ['empty weak topic', { weakTopics: [' '] }],
  ])('rejects malformed assessment context before calling the model: %s', async (_label, patch) => {
    const callModel = fakeClient(JSON.stringify(assessmentOutput()))
    const result = await handleDynamicAssessment({ ...assessmentPayload(), ...patch } as DynamicAssessmentPayload, assessmentDeps(callModel))
    expect(result.assessment).toBeNull()
    expect(result.error).toBeTruthy()
    expect(callModel).not.toHaveBeenCalled()
  })

  it('caps facts and weak topics and returns safe errors for oversized input or provider failures', async () => {
    const callModel = fakeClient(JSON.stringify(assessmentOutput()))
    const capped = await handleDynamicAssessment({
      ...assessmentPayload(),
      facts: Array.from({ length: 15 }, (_, index) => ({ ...fact, factId: `F${index}` })),
      weakTopics: Array.from({ length: 15 }, (_, index) => `topic-${index}`),
    }, assessmentDeps(callModel))
    expect(capped.assessment?.questions).toHaveLength(5)
    const sent = JSON.parse(callModel.mock.calls[0][1]) as DynamicAssessmentPayload
    expect(sent.facts).toHaveLength(12)
    expect(sent.weakTopics).toHaveLength(12)

    const oversizedCall = fakeClient(JSON.stringify(assessmentOutput()))
    const oversized = await handleDynamicAssessment({ ...assessmentPayload(), jd: 'x'.repeat(20001) }, assessmentDeps(oversizedCall))
    expect(oversized.error).toContain('上限')
    expect(oversizedCall).not.toHaveBeenCalled()

    const unsafeDeps: AssessmentHandlerDeps = {
      mode: 'real', model: 'fake-model', provider: 'ai',
      callModel: async () => ({ ok: false, kind: 'upstream', error: 'private@example.invalid raw secret' }),
    }
    const failed = await handleDynamicAssessment(assessmentPayload(), unsafeDeps)
    expect(failed.error).toBe('模型调用失败，请稍后重试')
    expect(failed.error).not.toContain('private@')
  })
})
