import { describe, expect, it } from 'vitest'
import { createAiHandler } from '../functions/ai/gateway'
import { MemoryQuotaStore } from '../functions/ai/quota'

function context(user = 'user-a') {
  const value = { user_id: user, name: 'Test', picture: '', site_id: 'site', host_id: 'host', session_expires_at: Math.floor(Date.now() / 1000) + 3600 }
  return btoa(JSON.stringify(value)).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_')
}

function request(path: string, body?: unknown, user?: string, extraHeaders: Record<string, string> = {}) {
  return new Request(`https://example.test${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', ...(user ? { 'x-qoder-user-context': context(user) } : {}), ...extraHeaders },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

function provider(task: string) {
  if (task === 'assessment') {
    return { questions: Array.from({ length: 5 }, (_, i) => ({ prompt: `Question ${i}`, options: ['A', 'B', 'C', 'D'], answerIndex: i % 4, explanation: 'Explanation', tag: 'JD' })) }
  }
  if (task === 'interview') return { evaluation: { score: 70, summary: 'Clear answer', strengths: ['Structured'], issues: [], knowledgeGaps: [], suggestions: [] }, nextQuestion: null, shouldEnd: true }
  if (task === 'resume') return {
    suggestions: [{ suggestionId: 'resume-s1', factId: 'F1', revision: 1, suggestedText: '使用 Python 编写数据管线清洗脚本，支撑团队日报产出。', changeReason: '突出 Python 与数据管线', jdRequirement: 'Python', riskNote: '' }],
    order: ['F2', 'F1'],
    questions: [],
  }
  return { reply: 'Mock provider reply about the selected role.', plan: null, questions: [] }
}

const env: Record<string, string | undefined> = {
  AI_REAL_CALLS_ENABLED: 'true', AI_API_BASE_URL: 'https://api.deepseek.com', AI_API_KEY: 'test-only-not-a-secret', AI_MODEL: 'deepseek-flash',
  AI_INPUT_PRICE_MICROS_PER_MILLION: '2200000', AI_OUTPUT_PRICE_MICROS_PER_MILLION: '8800000',
  AI_PRICE_CURRENCY: 'CNY', AI_PRICING_VERIFIED_AT: new Date().toISOString().slice(0, 10),
}
let calls = 0
let lastUserContent = ''
const fetchImpl: typeof fetch = async (_url, init) => {
  calls += 1
  const payload = JSON.parse(String(init?.body)) as { messages?: { content?: string }[] }
  const system = payload.messages?.[0]?.content ?? ''
  lastUserContent = payload.messages?.[1]?.content ?? ''
  const task = system.includes('岗位专项模拟测评生成器') ? 'assessment' : system.includes('结构化模拟面试官') ? 'interview' : system.includes('简历定向改写助手') ? 'resume' : 'agent'
  return Response.json({ choices: [{ message: { content: JSON.stringify(provider(task)) }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })
}

function setup(customEnv = env) {
  calls = 0
  const store = new MemoryQuotaStore()
  const handler = createAiHandler({ store, env: customEnv, fetchImpl })
  return { store, handler }
}

const agentBody = (id: string) => ({
  module: 'agent', requestId: id,
  text: '根据我的简历，我适合什么岗位？',
  context: { module: 'match', sub: '', jobs: [{ id: 'job1', company: 'Fictional Co', title: 'Agent Developer' }], applications: [], versions: [], events: [] },
  tools: [], history: [], observations: [], facts: [],
})

const assessmentBody = (id: string) => ({
  module: 'assessment', requestId: id,
  job: { id: 'job1', company: 'Fictional Co', title: 'Agent Developer' },
  jd: 'Build reliable AI agents.', facts: [], weakTopics: ['RAG'],
})

const resumeBody = (id: string) => ({
  module: 'resume', requestId: id,
  jd: '负责 LLM 应用与 Agent 开发，要求 Python 与数据管线经验。联系 hr@example.com 或 13812345678。',
  facts: [
    { factId: 'F1', revision: 1, type: 'INTERNSHIP', title: '后端开发实习生', org: '示例智能科技（虚构）', dateRange: '2025-06 至 2025-09', text: '参与数据管线开发，使用 Python 编写清洗脚本，支撑团队日报产出。联系 li@example.com。', evidenceRef: 'private-evidence' },
    { factId: 'F2', revision: 1, type: 'PROJECT', title: '校园项目', org: '示例大学（虚构）', dateRange: '2025-03 至 2025-05', text: '独立完成课程项目，使用 Python 分析示例数据并整理报告。' },
  ],
  selectedFactIds: ['F2', 'F1'],
  lang: 'zh',
})

const interviewBody = (id: string) => ({
  module: 'interview', requestId: id,
  job: { id: 'job1', company: 'Fictional Co', title: 'Agent Developer' },
  jd: 'Build reliable AI agents.', facts: [], mode: 'knowledge', difficulty: 'standard',
  question: 'What is retrieval augmented generation?', answer: 'It retrieves evidence before generation.',
  turn: 1, maxTurns: 5, history: [],
})

describe('Functions AI gateway', () => {
  it('rejects cross-site and non-JSON requests before reading identity or calling a provider', async () => {
    const { handler } = setup()
    expect((await handler(request('/api/ai/agent', agentBody('request-origin'), 'user-a', { Origin: 'https://attacker.invalid' }))).status).toBe(403)
    expect((await handler(request('/api/ai/agent', agentBody('request-fetchsite'), 'user-a', { 'Sec-Fetch-Site': 'cross-site' }))).status).toBe(403)
    expect((await handler(request('/api/ai/agent', agentBody('request-content'), 'user-a', { 'Content-Type': 'text/plain' }))).status).toBe(415)
    expect(calls).toBe(0)
  })

  it('reports shared-trial scope without inventing a daily usage count', async () => {
    const { handler } = setup()
    const data = await (await handler(request('/api/ai/status'))).json()
    expect(data).toMatchObject({ callsUsedToday: null, dailyLimit: null, quotaScope: 'shared_one_time_trial' })
  })

  it('requires native identity and independent consent before any provider call', async () => {
    const { handler } = setup()
    expect((await handler(request('/api/ai/trial/claim', {}))).status).toBe(401)
    expect((await handler(request('/api/ai/trial/claim', {}, 'user-a'))).status).toBe(200)
    const blocked = await handler(request('/api/ai/agent', agentBody('request-0001'), 'user-a'))
    expect(blocked.status).toBe(403)
    expect(calls).toBe(0)
    expect((await handler(request('/api/ai/consent', { authorized: true }, 'user-a'))).status).toBe(200)
    expect((await handler(request('/api/ai/agent', agentBody('request-0001'), 'user-a'))).status).toBe(200)
    expect(calls).toBe(1)
  })

  it('does not call provider when real configuration or pricing is incomplete', async () => {
    const { handler } = setup({ ...env, AI_OUTPUT_PRICE_MICROS_PER_MILLION: '' })
    const status = await handler(request('/api/ai/status'))
    expect((await status.json()).mode).toBe('unavailable')
    expect(calls).toBe(0)
  })

  it('uses one shared five-request quota and preserves it across handler recreation', async () => {
    const { store } = setup()
    const handler = createAiHandler({ store, env, fetchImpl })
    await handler(request('/api/ai/trial/claim', {}, 'user-a'))
    await handler(request('/api/ai/consent', { authorized: true }, 'user-a'))
    for (let i = 0; i < 5; i += 1) {
      const r = await handler(request('/api/ai/agent', agentBody(`request-00${i + 10}`), 'user-a'))
      expect(r.status).toBe(200)
    }
    const recreated = createAiHandler({ store, env, fetchImpl })(request('/api/ai/quota', {}, 'user-a'))
    const data = await (await recreated).json()
    expect(data.quota).toMatchObject({ claimed: true, used: 5, remaining: 0 })
    expect((await handler(request('/api/ai/agent', agentBody('request-00099'), 'user-a'))).status).toBe(403)
    expect(calls).toBe(5)
  })

  it('deduplicates an in-flight idempotency key without a second provider call', async () => {
    const { handler } = setup()
    await handler(request('/api/ai/trial/claim', {}, 'user-a'))
    await handler(request('/api/ai/consent', { authorized: true }, 'user-a'))
    const responses = await Promise.all(Array.from({ length: 8 }, () => handler(request('/api/ai/agent', agentBody('request-concurrent'), 'user-a'))))
    expect(responses.filter(r => r.status === 200)).toHaveLength(1)
    expect(responses.filter(r => r.status === 409)).toHaveLength(7)
    expect(calls).toBe(1)
  })

  it('stops all supplier calls at the global reserved-cost cap', async () => {
    const { handler } = setup({ ...env, AI_INPUT_PRICE_MICROS_PER_MILLION: '200000000', AI_OUTPUT_PRICE_MICROS_PER_MILLION: '8800000' })
    await handler(request('/api/ai/trial/claim', {}, 'user-a'))
    await handler(request('/api/ai/trial/claim', {}, 'user-b'))
    await handler(request('/api/ai/consent', { authorized: true }, 'user-a'))
    await handler(request('/api/ai/consent', { authorized: true }, 'user-b'))
    expect((await handler(request('/api/ai/agent', agentBody('request-budget1'), 'user-a'))).status).toBe(200)
    const blocked = await handler(request('/api/ai/agent', agentBody('request-budget2'), 'user-b'))
    expect(blocked.status).toBe(503)
    expect((await blocked.json()).code).toBe('global_budget_exhausted')
    expect(calls).toBe(1)
  })

  it('shares the same five real requests across agent, resume, assessment and interview', async () => {
    const { handler } = setup()
    await handler(request('/api/ai/trial/claim', {}, 'user-a'))
    await handler(request('/api/ai/consent', { authorized: true }, 'user-a'))
    const bodies = [
      agentBody('request-shared1'), resumeBody('request-shared2'), assessmentBody('request-shared3'),
      interviewBody('request-shared4'), agentBody('request-shared5'),
    ]
    for (const body of bodies) {
      const response = await handler(request(`/api/ai/${body.module}`, body, 'user-a'))
      expect(response.status).toBe(200)
    }
    const blocked = await handler(request('/api/ai/interview', interviewBody('request-shared6'), 'user-a'))
    expect(blocked.status).toBe(403)
    expect((await blocked.json()).code).toBe('trial_exhausted')
    expect(calls).toBe(5)
    const state = await (await handler(request('/api/ai/quota', {}, 'user-a'))).json()
    expect(state.quota).toMatchObject({ used: 5, remaining: 0 })
  })

  it('routes resume rewriting through the shared gateway with selected facts, sanitization and JD-based ordering', async () => {
    const { handler } = setup()
    await handler(request('/api/ai/trial/claim', {}, 'user-a'))
    await handler(request('/api/ai/consent', { authorized: true }, 'user-a'))
    const response = await handler(request('/api/ai/resume', resumeBody('request-resume1'), 'user-a'))
    const data = await response.json()
    expect(response.status).toBe(200)
    expect(data).toMatchObject({ module: 'resume', order: ['F2', 'F1'], quota: { used: 1, remaining: 4 } })
    expect(data.suggestions).toHaveLength(1)
    const sent = JSON.parse(lastUserContent) as { jd: string; facts: Record<string, unknown>[]; currentOrder: string[] }
    expect(sent.currentOrder).toEqual(['F2', 'F1'])
    expect(sent.facts.map(fact => fact.factId)).toEqual(['F2', 'F1'])
    expect(JSON.stringify(sent)).not.toMatch(/hr@example\.com|li@example\.com|13812345678|private-evidence/)
    const mismatch = await handler(request('/api/ai/agent', resumeBody('request-resume2'), 'user-a'))
    expect(mismatch.status).toBe(400)
    expect(calls).toBe(1)
  })

  it('rejects stale, non-CNY or under-conservative pricing before any provider call', async () => {
    for (const custom of [
      { ...env, AI_PRICE_CURRENCY: 'USD' },
      { ...env, AI_PRICING_VERIFIED_AT: '2020-01-01' },
      { ...env, AI_INPUT_PRICE_MICROS_PER_MILLION: '1000000' },
      { ...env, AI_OUTPUT_PRICE_MICROS_PER_MILLION: '1000000' },
    ]) {
      const { handler } = setup(custom)
      expect((await (await handler(request('/api/ai/status'))).json()).mode).toBe('unavailable')
    }
    expect(calls).toBe(0)
  })

  it('consumes a failed provider request once and never retries automatically', async () => {
    const store = new MemoryQuotaStore()
    let attempts = 0
    const flakyFetch: typeof fetch = async () => {
      attempts += 1
      if (attempts === 1) return new Response('upstream failure', { status: 500 })
      return fetchImpl('https://api.deepseek.com/v1/chat/completions', { method: 'POST', body: JSON.stringify({ messages: [{ content: '你是结构化模拟面试官。' }] }) })
    }
    const handler = createAiHandler({ store, env, fetchImpl: flakyFetch })
    await handler(request('/api/ai/trial/claim', {}, 'user-a'))
    await handler(request('/api/ai/consent', { authorized: true }, 'user-a'))
    const failed = await handler(request('/api/ai/interview', interviewBody('request-failed1'), 'user-a'))
    expect(failed.status).toBe(200)
    expect(attempts).toBe(1)
    const quota = await (await handler(request('/api/ai/quota', {}, 'user-a'))).json()
    expect(quota.quota.used).toBe(1)
    const state = await store.load()
    const record = Object.values(state.users).flatMap(user => Object.values(user.requests))[0]
    expect(record).toMatchObject({ status: 'failed', evidence: { provider: 'deepseek', httpStatus: 500 } })
  })

  it('keeps preview Mock mode free and clearly labeled', async () => {
    const { handler } = setup({ AI_REAL_CALLS_ENABLED: 'false' })
    const response = await handler(request('/api/ai/agent', agentBody('request-mock01'), 'user-a'))
    const data = await response.json()
    expect(response.status).toBe(200)
    expect(data).toMatchObject({ mode: 'mock', quota: { used: 0, remaining: 5 } })
    expect(calls).toBe(0)
  })
})
