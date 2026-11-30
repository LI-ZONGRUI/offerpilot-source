import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildSeed } from '../src/core/seed'
import type { PracticeProvider, PracticeSession } from '../src/core/practice'
import {
  applyInterviewTurn,
  buildInterviewTurnPayload,
  buildPracticeQuestions,
  createPracticeSession,
  endPracticeSession,
  PRACTICE_STORAGE_KEY,
  practiceDifficultyLabel,
  practiceModeLabel,
  practiceProviderLabel,
  practiceProviderNote,
  validatePracticeContext,
} from '../src/core/practice'
import { loadPracticeSessions, practiceSessionSummary, savePracticeSession } from '../src/core/practiceStore'
import { handleInterviewTurn } from '../server/handlers'
import { makeMockClient } from '../server/modelClient'
import type { CallModel } from '../server/modelClient'
import { validateInterviewTurn } from '../src/core/aiGuardrails'
import { AGENT_TOOLS, runAgentTool } from '../src/core/agentTools'
import { planLocally } from '../src/core/agentPlanner'

const NOW = new Date('2026-11-28T08:00:00Z')
const NOW_ISO = NOW.toISOString()

function seed() {
  return buildSeed(NOW)
}

function storageStub(): Map<string, string> {
  const map = new Map<string, string>()
  const store = {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v) },
    removeItem: (k: string) => { map.delete(k) },
    clear: () => { map.clear() },
    key: (i: number) => [...map.keys()][i] ?? null,
    get length() { return map.size },
  }
  vi.stubGlobal('localStorage', store as unknown as Storage)
  return map
}

afterEach(() => {
  vi.unstubAllGlobals()
})

function interviewSession(provider: PracticeProvider = 'MOCK'): PracticeSession {
  const s = seed()
  const checked = validatePracticeContext(s, { applicationId: 'A1' })
  if (!checked.ok) throw new Error(checked.error)
  const questions = buildPracticeQuestions(checked.context.job, checked.context.version, 'business').slice(0, 1)
  return createPracticeSession({
    context: checked.context,
    mode: 'business',
    questions,
    provider,
    difficulty: 'standard',
    maxTurns: 5,
    now: NOW_ISO,
  })
}

function mockDeps(callModel: CallModel) {
  return { mode: 'mock' as const, model: 'mock-interview', callModel }
}

const baseInput = {
  job: { company: '示例智能科技', title: 'Agent 开发工程师' },
  jd: '负责 Agent 应用开发，要求 Python 与 LLM 工程经验。',
  facts: [{
    factId: 'F4', revision: 1, type: 'PROJECT', title: '校园 Agent 助手',
    org: '示例大学', dateRange: '2025', text: '用 Python 完成 RAG 检索增强项目，负责评测与提示工程。',
  }],
  mode: 'knowledge',
  difficulty: 'standard',
  question: '请介绍一段最有代表性的经历。',
  answer: '我负责校园 Agent 项目，完成了检索链路与评测，转化率提升 12%。',
  turn: 1,
  maxTurns: 5,
  history: [],
}

describe('08B 面试处理器：每轮一次请求、脱敏与错误处理', () => {
  it('每次提交只调用一次模型，且返回评价与下一题', async () => {
    const calls: { task: string; body: string }[] = []
    const inner = makeMockClient()
    const callModel: CallModel = (task, body) => { calls.push({ task, body }); return inner(task, body) }
    const r = await handleInterviewTurn(baseInput, mockDeps(callModel))
    expect(calls).toHaveLength(1)
    expect(calls[0].task).toBe('interview')
    expect(r.error).toBeUndefined()
    expect(r.evaluation?.score).toBeGreaterThan(0)
    expect(r.nextQuestion?.text).toBeTruthy()
    expect(r.mode).toBe('mock')
  })

  it('不同回答产生不同追问（不是固定题库）', async () => {
    const inner = makeMockClient()
    const a = await handleInterviewTurn({ ...baseInput, answer: '我参与了项目。' }, mockDeps(inner))
    const b = await handleInterviewTurn({
      ...baseInput,
      answer: '背景：课程项目；任务：我负责检索；行动：我独立完成评测与提示工程；结果：命中率提升 18%，样本 200 条。',
    }, mockDeps(inner))
    expect(a.nextQuestion?.text).toBeTruthy()
    expect(b.nextQuestion?.text).toBeTruthy()
    expect(a.nextQuestion?.text).not.toBe(b.nextQuestion?.text)
    expect(a.evaluation?.knowledgeGaps.join()).not.toBe(b.evaluation?.knowledgeGaps.join())
  })

  it('发送给模型的回答与事实已脱敏，且不含快照/联系方式字段', async () => {
    let captured = ''
    const inner = makeMockClient()
    const callModelCapture: CallModel = async (task, body) => {
      captured = body
      return inner(task, body)
    }
    await handleInterviewTurn({
      ...baseInput,
      answer: '联系我 a@b.com 或 13800138000，我在项目中负责评测。',
      facts: [{ ...baseInput.facts[0], text: '邮箱 a@b.com，电话 13800138000，用 Python 做评测。' }],
    }, mockDeps(callModelCapture))
    expect(captured).not.toContain('a@b.com')
    expect(captured).not.toContain('13800138000')
    expect(captured).toContain('[邮箱已脱敏]')
    expect(captured).toContain('[电话已脱敏]')
    expect(captured).not.toContain('personSnapshot')
    expect(captured).not.toContain('contact')
    expect(captured).not.toContain('phone')
  })

  it('空回答不发起模型请求；坏 JSON 与模型错误均返回错误且不伪造评价', async () => {
    let calls = 0
    const noCall: CallModel = async () => { calls++; return { ok: true, content: '{}' } }
    const empty = await handleInterviewTurn({ ...baseInput, answer: '   ' }, mockDeps(noCall))
    expect(empty.error).toBeTruthy()
    expect(calls).toBe(0)

    const badJson = await handleInterviewTurn(baseInput, mockDeps(async () => ({ ok: true, content: 'not-json' })))
    expect(badJson.evaluation).toBeNull()
    expect(badJson.error).toBeTruthy()

    const failed = await handleInterviewTurn(baseInput, mockDeps(async () => ({ ok: false, kind: 'budget', error: '真实调用额度已用完' })))
    expect(failed.evaluation).toBeNull()
    expect(failed.error).toContain('额度')
  })

  it('模型编造机构名时整轮结果被拒绝', async () => {
    const fabricated = JSON.stringify({
      evaluation: { score: 80, summary: '你在腾讯负责增长。', strengths: [], issues: [], knowledgeGaps: [], suggestions: [] },
      nextQuestion: { text: '你在腾讯的具体指标是什么？', focus: '指标', factId: null, factRevision: null },
      shouldEnd: false,
    })
    const r = await handleInterviewTurn(baseInput, mockDeps(async () => ({ ok: true, content: fabricated })))
    expect(r.evaluation).toBeNull()
    expect(r.error).toContain('机构名')
  })

  it('上一轮历史被裁剪为最近 5 条并脱敏', async () => {
    let captured = ''
    await handleInterviewTurn({
      ...baseInput,
      turn: 5,
      history: Array.from({ length: 8 }, (_, i) => ({
        question: `Q${i}`, answer: `A${i} 联系 test@example.com`, score: 60, summary: 's', knowledgeGaps: ['量化结果与指标口径'],
      })),
    }, mockDeps(async (_t, body) => { captured = body; return { ok: true, content: JSON.stringify({ evaluation: { score: 70, summary: 'ok' }, nextQuestion: null, shouldEnd: true }) } }))
    const parsed = JSON.parse(captured) as { history: unknown[] }
    expect(parsed.history).toHaveLength(5)
    expect(captured).not.toContain('test@example.com')
  })
})

describe('08B 面试护栏：分数、factId、结束条件', () => {
  const facts = [{
    factId: 'F4', revision: 1, type: 'PROJECT' as const, title: '校园 Agent 助手',
    org: '示例大学', dateRange: '2025', text: '用 Python 完成 RAG 项目。',
  }]
  const corpus = '示例智能科技 Agent 开发工程师\nF4 校园 Agent 助手 示例大学 用 Python 完成 RAG 项目。'

  it('分数截断到 0–100，数组去重截断', () => {
    const v = validateInterviewTurn({
      evaluation: { score: 150, summary: '高分', strengths: ['a', 'a'], issues: [], knowledgeGaps: [], suggestions: [] },
      nextQuestion: { text: '继续', focus: 'f', factId: null, factRevision: null },
      shouldEnd: false,
    }, { facts, corpus, turn: 1, maxTurns: 5 })
    expect(v.evaluation?.score).toBe(100)
    expect(v.evaluation?.strengths).toEqual(['a'])
  })

  it('factId 必须属于本轮授权事实且修订号一致', () => {
    const ok = validateInterviewTurn({
      evaluation: { score: 70, summary: 'ok' },
      nextQuestion: { text: 'F4 的结果如何量化？', focus: '证据', factId: 'F4', factRevision: 1 },
      shouldEnd: false,
    }, { facts, corpus, turn: 1, maxTurns: 5 })
    expect(ok.nextQuestion?.factId).toBe('F4')
    expect(ok.nextQuestion?.factRevision).toBe(1)

    const wrongRev = validateInterviewTurn({
      evaluation: { score: 70, summary: 'ok' },
      nextQuestion: { text: '继续', focus: '证据', factId: 'F4', factRevision: 2 },
      shouldEnd: false,
    }, { facts, corpus, turn: 1, maxTurns: 5 })
    expect(wrongRev.nextQuestion?.factId).toBeNull()

    const unknown = validateInterviewTurn({
      evaluation: { score: 70, summary: 'ok' },
      nextQuestion: { text: '继续', focus: '证据', factId: 'F99', factRevision: 1 },
      shouldEnd: false,
    }, { facts, corpus, turn: 1, maxTurns: 5 })
    expect(unknown.nextQuestion?.factId).toBeNull()
  })

  it('达到最大轮次强制结束；未给下一题且未结束则报错', () => {
    const end = validateInterviewTurn({
      evaluation: { score: 70, summary: 'ok' },
      nextQuestion: null,
      shouldEnd: false,
    }, { facts, corpus, turn: 5, maxTurns: 5 })
    expect(end.error).toBeUndefined()
    expect(end.shouldEnd).toBe(true)

    const bad = validateInterviewTurn({
      evaluation: { score: 70, summary: 'ok' },
      nextQuestion: null,
      shouldEnd: false,
    }, { facts, corpus, turn: 2, maxTurns: 5 })
    expect(bad.error).toContain('下一题')
  })
})

describe('08B 练习数据：多轮、复习与独立存储迁移', () => {
  it('buildInterviewTurnPayload 只发岗位/JD/事实/问答，不含人物快照与联系方式', () => {
    const s = seed()
    const session = interviewSession()
    const job = s.jobs.find(j => j.id === session.jobId)!
    const version = s.versions.find(v => v.id === session.resumeVersionId)!
    const payload = buildInterviewTurnPayload(session, job, version, { question: 'Q', answer: 'A' })
    const raw = JSON.stringify(payload)
    expect(payload.facts.length).toBeGreaterThan(0)
    expect(payload.facts.every(f => f.factId && typeof f.revision === 'number')).toBe(true)
    expect(payload.turn).toBe(1)
    expect(payload.maxTurns).toBe(5)
    expect(Array.isArray(payload.history)).toBe(true)
    expect(raw).not.toContain('personSnapshot')
    expect(raw).not.toContain('林晓')
    expect(raw).not.toContain('@')
  })

  it('逐轮应用模型结果：记录 provider、追加动态追问、按 maxTurns 结束并本地生成复习', () => {
    let session = interviewSession()
    for (let i = 0; i < 5; i++) {
      const q = session.questions[session.answers.length]
      session = applyInterviewTurn(session, {
        questionId: q.id,
        text: `第 ${i + 1} 题回答，我负责评测，结果提升 ${i + 5}%。`,
        provider: i === 3 ? 'MOCK' : 'MODEL',
        evaluation: {
          score: 60 + i,
          checks: [],
          issues: i === 4 ? [] : ['缺少基线'],
          summary: '本轮评价',
          knowledgeGaps: i % 2 === 0 ? ['量化结果与指标口径'] : ['个人贡献边界'],
        },
        nextQuestion: i < 4 ? { id: 'next', text: `追问 ${i + 2}`, focus: '证据', source: 'MODEL' } : null,
        shouldEnd: i === 4,
        now: NOW_ISO,
      })
    }
    expect(session.answers).toHaveLength(5)
    expect(session.answers[3].provider).toBe('MOCK')
    expect(session.questions).toHaveLength(5)
    expect(session.completedAt).toBe(NOW_ISO)
    expect(session.knowledgeGaps).toEqual(expect.arrayContaining(['量化结果与指标口径', '个人贡献边界']))

    const ended = endPracticeSession(session, { job: seed().jobs.find(j => j.id === 'J1'), now: NOW_ISO })
    expect(ended.review?.source).toBe('LOCAL_FROM_FEEDBACK')
    expect(ended.review?.knowledgeGaps.length).toBeGreaterThan(0)
    expect(ended.review?.drills.length).toBeGreaterThan(0)
    expect(ended.review?.summary).toContain('未额外调用智能服务')
  })

  it('v2 保存/读取保留 provider 与难度；v1 旧记录迁移为规则会话', () => {
    const map = storageStub()
    const session = applyInterviewTurn(interviewSession('MODEL'), {
      questionId: 'q1',
      text: '我负责评测，命中率提升 12%。',
      provider: 'MODEL',
      evaluation: { score: 72, checks: [], issues: [], summary: '本轮评价', knowledgeGaps: ['量化结果与指标口径'] },
      nextQuestion: null,
      shouldEnd: false,
      now: NOW_ISO,
    })
    expect(session.answers).toHaveLength(1)
    expect(savePracticeSession(session)).toEqual({ ok: true })
    const raw = JSON.parse(map.get(PRACTICE_STORAGE_KEY)!) as { version: number; sessions: PracticeSession[] }
    expect(raw.version).toBe(2)
    expect(raw.sessions[0].provider).toBe('MODEL')
    expect(loadPracticeSessions().sessions[0].provider).toBe('MODEL')
    expect(practiceSessionSummary(session)).toContain('/5')

    const legacy = { ...session } as Record<string, unknown>
    for (const k of ['provider', 'difficulty', 'maxTurns', 'knowledgeGaps', 'review']) delete legacy[k]
    legacy.sessionId = 'practice-v1-legacy'
    legacy.questions = (session.questions as unknown[]).map(q => {
      const copy = { ...(q as Record<string, unknown>) }
      delete copy.source
      return copy
    })
    legacy.answers = (session.answers as unknown[]).map(a => {
      const copy = { ...(a as Record<string, unknown>) }
      delete copy.provider
      delete copy.evaluation
      return {
        ...copy,
        evaluation: { score: 55, checks: [], issues: [], summary: 'v1 本地评分' },
      }
    })
    map.set(PRACTICE_STORAGE_KEY, JSON.stringify({ version: 1, sessions: [legacy] }))
    const migrated = loadPracticeSessions()
    expect(migrated.ok).toBe(true)
    expect(migrated.sessions[0].provider).toBe('RULE')
    expect(migrated.sessions[0].difficulty).toBe('standard')
    expect(migrated.sessions[0].maxTurns).toBe(1)
    expect(migrated.sessions[0].questions[0].source).toBe('RULE')
    expect(migrated.sessions[0].answers[0].provider).toBe('RULE')
  })

  it('损坏/未知版本存储拒绝写入且不覆盖原数据', () => {
    const map = storageStub()
    const session = interviewSession()
    map.set(PRACTICE_STORAGE_KEY, '{bad-json')
    expect(savePracticeSession(session).ok).toBe(false)
    expect(map.get(PRACTICE_STORAGE_KEY)).toBe('{bad-json')

    map.set(PRACTICE_STORAGE_KEY, JSON.stringify({ version: 3, sessions: [] }))
    expect(loadPracticeSessions().ok).toBe(false)
    expect(savePracticeSession(session).ok).toBe(false)
    expect(JSON.parse(map.get(PRACTICE_STORAGE_KEY)!).version).toBe(3)
  })

  it('标签真实：规则 / Mock / 真实模型互不冒充', () => {
    expect(practiceProviderLabel('RULE')).toBe('基础练习 · 本地规则')
    expect(practiceProviderLabel('MOCK')).toBe('示例对话 · 未调用模型')
    expect(practiceProviderLabel('MODEL')).toBe('智能面试')
    expect(practiceProviderNote('MOCK')).toContain('不代表真实模型')
    expect(practiceProviderNote('MODEL')).toContain('一次智能服务')
    expect(practiceModeLabel('project')).toBe('项目经历深挖')
    expect(practiceDifficultyLabel('deep')).toBe('深度追问')
  })
})

describe('08B Agent：读取当前空间练习复盘', () => {
  it('工具已注册为 READ，规划器可路由复盘意图', () => {
    const tool = AGENT_TOOLS.find(t => t.name === 'get_practice_review')
    expect(tool?.permission).toBe('READ')
    const plan = planLocally('查看我的面试复盘', seed())
    expect(plan.steps[0]?.tool).toBe('get_practice_review')
    const explicit = planLocally('复盘 A1 的模拟面试', seed())
    expect(explicit.steps[0]?.args).toMatchObject({ applicationId: 'A1' })
  })

  it('按 storageMode 隔离演示/个人记录，不跨空间读取', () => {
    storageStub()
    const demo = interviewSession('MOCK')
    const personal: PracticeSession = { ...interviewSession('MODEL'), sessionId: 'practice-personal-1', applicationId: 'P-X', isDemo: false }
    savePracticeSession(demo)
    savePracticeSession(personal)

    const d = runAgentTool({ tool: 'get_practice_review', args: {} }, { state: seed(), now: NOW.getTime(), storageMode: 'demo' })
    expect(d.ok).toBe(true)
    expect((d.bullets ?? []).join('\n')).toContain('A1')
    expect((d.bullets ?? []).join('\n')).not.toContain('P-X')

    const p = runAgentTool({ tool: 'get_practice_review', args: {} }, { state: seed(), now: NOW.getTime(), storageMode: 'personal' })
    expect(p.ok).toBe(true)
    expect((p.bullets ?? []).join('\n')).toContain('P-X')
    expect((p.bullets ?? []).join('\n')).not.toContain('（A1）')
  })

  it('按申请筛选并返回薄弱点', () => {
    storageStub()
    const base = interviewSession('MOCK')
    const answered = applyInterviewTurn(base, {
      questionId: base.questions[0].id,
      text: '我负责评测，命中率提升 12%。',
      provider: 'MOCK',
      evaluation: { score: 60, checks: [], issues: ['缺少基线'], summary: 'Mock 评价', knowledgeGaps: ['量化结果与指标口径'] },
      nextQuestion: null,
      shouldEnd: false,
      now: NOW_ISO,
    })
    const session = endPracticeSession(answered, { job: seed().jobs.find(j => j.id === 'J1'), now: NOW_ISO })
    savePracticeSession(session)
    const r = runAgentTool({ tool: 'get_practice_review', args: { applicationId: 'A1' } }, { state: seed(), now: NOW.getTime(), storageMode: 'demo' })
    expect(r.ok).toBe(true)
    expect(r.summary).toContain('申请 A1')
    expect((r.bullets ?? []).join('\n')).toContain('示例对话 · 未调用模型')
  })
})