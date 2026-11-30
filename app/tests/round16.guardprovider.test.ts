import { afterEach, describe, expect, it, vi } from 'vitest'
import { guardSuggestions, validateInterviewTurn } from '../src/core/aiGuardrails'
import {
  applyInterviewTurn,
  buildPracticeQuestions,
  createPracticeSession,
  PRACTICE_STORAGE_KEY,
  summarizePracticeProviders,
  validatePracticeContext,
  type PracticeProvider,
  type PracticeSession,
} from '../src/core/practice'
import { savePracticeSession } from '../src/core/practiceStore'
import { runAgentTool } from '../src/core/agentTools'
import { buildSeed } from '../src/core/seed'
import type { ModelFactInput } from '../src/core/aiTypes'

const NOW = new Date('2026-11-28T08:00:00Z')
const NOW_ISO = NOW.toISOString()

const facts: ModelFactInput[] = [
  {
    factId: 'F1', revision: 1, type: 'INTERNSHIP', title: '数据分析实习',
    org: '某科技公司（虚构）', dateRange: '2025.07–2025.09',
    text: '负责周报与漏斗分析，搭建转化看板。',
  },
  {
    factId: 'F4', revision: 1, type: 'PROJECT', title: '校园 Agent 助手',
    org: '示例大学', dateRange: '2025',
    text: '用 Python 完成 RAG 检索增强项目，负责评测与提示工程。',
  },
]

const claimCorpus = facts.map(f => `${f.title} ${f.org} ${f.dateRange} ${f.text}`).join('\n')
const corpus = `示例智能科技 Agent 开发工程师\n负责 Agent 应用开发，要求 Python 与 LLM 工程经验。\n${claimCorpus}`

function runGuard(nextQuestionText: string, summary = '本轮评价') {
  return validateInterviewTurn({
    evaluation: { score: 70, summary, strengths: [], issues: [], knowledgeGaps: [], suggestions: [] },
    nextQuestion: { text: nextQuestionText, focus: '证据', factId: null, factRevision: null },
    shouldEnd: false,
  }, { facts, corpus, claimCorpus, turn: 1, maxTurns: 5 })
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

function sessionWithProviders(providers: PracticeProvider[], planned: PracticeProvider = 'MODEL'): PracticeSession {
  const s = buildSeed(NOW)
  const checked = validatePracticeContext(s, { applicationId: 'A1' })
  if (!checked.ok) throw new Error(checked.error)
  const questions = buildPracticeQuestions(checked.context.job, checked.context.version, 'business').slice(0, providers.length)
  let session = createPracticeSession({
    context: checked.context,
    mode: 'business',
    questions,
    provider: planned,
    difficulty: 'standard',
    maxTurns: Math.max(1, providers.length),
    now: NOW_ISO,
  })
  providers.forEach((provider, i) => {
    session = applyInterviewTurn(session, {
      questionId: session.questions[i].id,
      text: `第 ${i + 1} 题回答。`,
      provider,
      evaluation: { score: 60 + i, checks: [], issues: [], summary: '本轮评价' },
      nextQuestion: null,
      shouldEnd: i === providers.length - 1,
      now: NOW_ISO,
    })
  })
  return session
}

describe('08D 面试护栏：个人经历与技术讨论分离', () => {
  it('“什么情况下会失效”与“可视化还是复用公司”不再被误判为机构名', () => {
    expect(runGuard('Agent 工具调用在什么情况下会失效？请说明边界。').error).toBeUndefined()
    expect(runGuard('如果让你在可视化和复用公司数据之间取舍，你会怎么选？').error).toBeUndefined()
    expect(runGuard('继续', '建议补充并发写入时的幂等处理、回滚方案和可视化监控。').error).toBeUndefined()
  })

  it('仍拦截无授权的个人经历机构与假前提问题', () => {
    const a = runGuard('你在字节跳动实习时负责什么？')
    expect(a.evaluation).toBeNull()
    expect(a.error).toContain('机构名')
    const b = runGuard('请说明你在腾讯负责增长的具体指标。')
    expect(b.error).toContain('机构名')
    const c = runGuard('继续', '你在腾讯负责增长，指标提升明显。')
    expect(c.error).toContain('机构名')
  })

  it('授权事实中的机构仍可用于针对性追问', () => {
    expect(runGuard('你在示例大学实习期间，RAG 项目怎么评测？').error).toBeUndefined()
    expect(runGuard('你在某科技公司负责周报时，漏斗口径是什么？').error).toBeUndefined()
  })

  it('技术参数、假设与教学建议不当作个人成就', () => {
    expect(runGuard('假设你在团队中推动一次回滚，你会先验证什么？').error).toBeUndefined()
    expect(runGuard('如果 QPS 从 200 提升到 1000，缓存与限流怎么设计？').error).toBeUndefined()
    expect(runGuard('继续', '建议先给出基线、样本和失败边界，再讨论优化。').error).toBeUndefined()
  })

  it('简历建议护栏未回归：新增机构与数字仍被拒绝', () => {
    const orgOnly = guardSuggestions([{
      factId: 'F1', revision: 1, type: 'INTERNSHIP', suggestedText: '在腾讯负责增长。',
    }], facts, '')
    expect(orgOnly.accepted).toHaveLength(0)
    expect(orgOnly.rejected[0]?.reason).toContain('机构名')

    const numberOnly = guardSuggestions([{
      factId: 'F1', revision: 1, type: 'INTERNSHIP', suggestedText: '负责漏斗分析，转化率提升 30%。',
    }], facts, '')
    expect(numberOnly.accepted).toHaveLength(0)
    expect(numberOnly.rejected[0]?.reason).toContain('数字')
  })
})

describe('08D 来源聚合：逐题真实 provider', () => {
  it('全 MODEL / 全 RULE / 全 MOCK 显示对应单一来源', () => {
    expect(summarizePracticeProviders(sessionWithProviders(['MODEL', 'MODEL'])).label).toBe('智能面试')
    expect(summarizePracticeProviders(sessionWithProviders(['RULE', 'RULE'], 'MODEL')).label).toBe('基础练习 · 本地规则')
    expect(summarizePracticeProviders(sessionWithProviders(['MOCK', 'MOCK'])).label).toBe('示例对话 · 未调用模型')
  })

  it('[MODEL, RULE, RULE] 显示混合模式与真实轮次，而非整场真实', () => {
    const summary = summarizePracticeProviders(sessionWithProviders(['MODEL', 'RULE', 'RULE']))
    expect(summary.kind).toBe('mixed')
    expect(summary.label).toContain('混合模式 · 1/3 轮智能生成')
    expect(summary.counts).toEqual({ MODEL: 1, MOCK: 0, RULE: 2 })
    expect(summary.label).not.toBe('智能面试')
  })

  it('缺少逐题来源时显示未知来源，不推断为真实 AI', () => {
    const session = sessionWithProviders(['MODEL', 'RULE', 'RULE'])
    const missing = {
      ...session,
      answers: session.answers.map(a => ({ ...a, provider: undefined })),
    }
    expect(summarizePracticeProviders(missing).label).toBe('未知来源')
    const partial = {
      ...session,
      answers: session.answers.map((a, i) => i === 0 ? { ...a, provider: undefined } : a),
    }
    expect(summarizePracticeProviders(partial).label).toContain('1/3 轮来源未知')
  })

  it('Agent 复盘使用同一套混合来源标签', () => {
    storageStub()
    const session = sessionWithProviders(['MODEL', 'RULE', 'RULE'])
    expect(savePracticeSession(session)).toEqual({ ok: true })
    const r = runAgentTool({ tool: 'get_practice_review', args: { applicationId: 'A1' } }, {
      state: buildSeed(NOW), now: NOW.getTime(), storageMode: 'demo',
    })
    const text = (r.bullets ?? []).join('\n')
    expect(r.ok).toBe(true)
    expect(text).toContain('混合模式 · 1/3 轮智能生成')
    expect(text).not.toContain('· 智能面试 ·')
    expect(JSON.parse(globalThis.localStorage.getItem(PRACTICE_STORAGE_KEY)!).sessions[0].answers[0].provider).toBe('MODEL')
  })
})
