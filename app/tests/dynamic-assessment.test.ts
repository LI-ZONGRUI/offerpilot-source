import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DynamicAssessment, DynamicAssessmentResponse } from '../src/core/aiTypes'
import type { AppState } from '../src/core/types'
import { buildSeed } from '../src/core/seed'
import { createPracticeSession, validatePracticeContext } from '../src/core/practice'
import { buildExerciseAttempt, gradeExercise } from '../src/core/exercise'
import {
  buildDynamicAssessmentContext,
  buildDynamicAssessmentWeakTopics,
  gradeDynamicAssessment,
  validateDynamicAssessment,
  validateDynamicAssessmentResponse,
} from '../src/core/dynamicAssessment'
import {
  DYNAMIC_ASSESSMENT_MAX_SETS_PER_SPACE,
  DYNAMIC_ASSESSMENT_STORAGE_KEY,
  dynamicAssessmentsForSpace,
  loadDynamicAssessments,
  normalizeStoredDynamicAssessment,
  saveDynamicAssessment,
  saveDynamicAssessmentAttempt,
} from '../src/core/dynamicAssessmentStore'

const NOW = '2026-11-30T08:00:00.000Z'
const COMPLETED = '2026-11-30T08:10:00.000Z'

function storageStub(): Map<string, string> {
  const map = new Map<string, string>()
  const store = {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value) },
    removeItem: (key: string) => { map.delete(key) },
    clear: () => { map.clear() },
    key: (index: number) => [...map.keys()][index] ?? null,
    get length() { return map.size },
  }
  vi.stubGlobal('localStorage', store as unknown as Storage)
  return map
}

afterEach(() => vi.unstubAllGlobals())

function assessment(id = 'dynamic-1', provider: 'ai' | 'mock' = 'ai'): DynamicAssessment {
  return {
    assessmentId: id,
    jobId: 'J1',
    company: '示例智能科技（虚构）',
    title: 'Agent 开发工程师',
    generatedAt: NOW,
    provider,
    model: provider === 'ai' ? 'test-model' : null,
    questions: [
      { id: 'q1', prompt: '第一题', options: ['A', 'B', 'C', 'D'], answerIndex: 1, explanation: '第一题解析', tag: 'Agent 基础' },
      { id: 'q2', prompt: '第二题', options: ['A', 'B', 'C', 'D'], answerIndex: 0, explanation: '第二题解析', tag: 'RAG' },
      { id: 'q3', prompt: '第三题', options: ['A', 'B', 'C', 'D'], answerIndex: 2, explanation: '第三题解析', tag: 'Agent 基础' },
      { id: 'q4', prompt: '第四题', options: ['A', 'B', 'C', 'D'], answerIndex: 3, explanation: '第四题解析', tag: 'SQL' },
      { id: 'q5', prompt: '第五题', options: ['A', 'B', 'C', 'D'], answerIndex: 0, explanation: '第五题解析', tag: '沟通' },
    ],
  }
}

function response(id = 'dynamic-1', provider: 'ai' | 'mock' = 'ai'): DynamicAssessmentResponse {
  return { mode: provider === 'ai' ? 'real' : 'mock', model: provider === 'ai' ? 'test-model' : null, assessment: assessment(id, provider) }
}

function seed(): AppState {
  return buildSeed(new Date(NOW))
}

describe('动态测评输入构建：最小字段、冻结版本与空间一致性', () => {
  it('只发送岗位/JD/冻结事实/薄弱点，不发送人物、联系方式、证据或当前事实', () => {
    const state = seed()
    state.jobs[0].jdOriginal += ' 联系 demo@example.invalid 或 13800138000。'
    state.facts.find(f => f.id === 'F4')!.text = 'CURRENT-FACT-MUST-NOT-LEAK'
    state.versions.find(v => v.id === 'V1')!.reviewedContent = [{
      factId: 'F4', revision: 1, originalText: '旧冻结表达', finalText: '已审核的冻结表达', changeReason: '测试', decision: 'ACCEPTED',
    }]
    const built = buildDynamicAssessmentContext(state, { applicationId: 'A1', jobId: 'J1', resumeVersionId: 'V1' }, {
      isDemo: true,
      weakTopics: ['RAG', 'RAG', '个人贡献边界', ...Array.from({ length: 14 }, (_, i) => `主题${i}`)],
    })
    expect(built.ok).toBe(true)
    if (!built.ok) return
    expect(Object.keys(built.context.payload)).toEqual(['job', 'jd', 'facts', 'weakTopics'])
    expect(Object.keys(built.context.payload.job)).toEqual(['id', 'company', 'title'])
    expect(Object.keys(built.context.payload.facts[0])).toEqual(['factId', 'revision', 'type', 'title', 'org', 'dateRange', 'text'])
    expect(built.context.payload.weakTopics).toHaveLength(12)
    expect(built.context.payload.weakTopics[0]).toBe('RAG')
    expect(built.context.payload.facts.find(f => f.factId === 'F4')?.text).toBe('已审核的冻结表达')
    const raw = JSON.stringify(built.context.payload)
    expect(raw).not.toContain('CURRENT-FACT-MUST-NOT-LEAK')
    expect(raw).not.toContain('personSnapshot')
    expect(raw).not.toContain('evidenceRef')
    expect(raw).not.toContain('sourceUrl')
    expect(raw).not.toContain('demo@example.invalid')
    expect(raw).not.toContain('13800138000')
    expect(raw).not.toContain('applicationId')
  })

  it('未投递岗位可只发 JD；申请不能替换绑定版本或跨空间取数', () => {
    const state = seed()
    const jdOnly = buildDynamicAssessmentContext(state, { jobId: 'J2' }, { isDemo: true })
    expect(jdOnly.ok && jdOnly.context.payload.facts).toEqual([])
    expect(buildDynamicAssessmentContext(state, { applicationId: 'A1', resumeVersionId: 'V0' }, { isDemo: true })).toMatchObject({ ok: false })
    expect(buildDynamicAssessmentContext(state, { applicationId: 'A1', jobId: 'J2' }, { isDemo: true })).toMatchObject({ ok: false })
    expect(buildDynamicAssessmentContext(state, { applicationId: 'A1' }, { isDemo: false })).toMatchObject({ ok: false })
    expect(buildDynamicAssessmentContext(state, { jobId: 'J1', resumeVersionId: 'V0' }, { isDemo: true })).toMatchObject({ ok: false })

    state.jobs[0].isDemo = false
    expect(buildDynamicAssessmentContext(state, { applicationId: 'A1' }, { isDemo: true })).toMatchObject({ ok: false, error: expect.stringContaining('演示/个人空间') })
  })

  it('薄弱主题按申请/岗位与演示空间筛选，错题不跨空间', () => {
    const state = seed()
    const checked = validatePracticeContext(state, { applicationId: 'A1' })
    if (!checked.ok) throw new Error(checked.error)
    const base = createPracticeSession({ context: checked.context, mode: 'business', questions: [], now: NOW })
    const sessions = [
      { ...base, sessionId: 's1', knowledgeGaps: ['RAG', '岗位缺口与补齐计划'] },
      { ...base, sessionId: 's2', applicationId: 'A2', jobId: 'J2', knowledgeGaps: ['SQL'] },
      { ...base, sessionId: 's3', isDemo: false, knowledgeGaps: ['个人空间主题'] },
    ]
    const demoAttempt = buildExerciseAttempt(gradeExercise('agent', {}), { isDemo: true, startedAt: NOW, now: new Date(COMPLETED) })
    const personalAttempt = buildExerciseAttempt(gradeExercise('ba', {}), { isDemo: false, startedAt: NOW, now: new Date(COMPLETED) })
    const topics = buildDynamicAssessmentWeakTopics(sessions, [demoAttempt, personalAttempt], { isDemo: true, applicationId: 'A1', jobs: state.jobs })
    expect(topics).toContain('RAG')
    expect(topics).toContain('Python')
    expect(topics).not.toContain('SQL')
    expect(topics).not.toContain('个人空间主题')
    expect(topics).not.toContain('SQL')
  })
})

describe('动态测评响应校验与确定性评分', () => {
  it('剔除额外字段并拒绝重复题号、重复选项、越界答案和岗位不一致', () => {
    const raw = {
      ...assessment(),
      extra: 'drop',
      questions: assessment().questions.map(q => ({ ...q, extra: 'drop' })),
    }
    const checked = validateDynamicAssessment(raw)
    expect(checked.ok).toBe(true)
    if (checked.ok) {
      expect(checked.assessment).not.toHaveProperty('extra')
      expect(checked.assessment.questions[0]).not.toHaveProperty('extra')
    }
    expect(validateDynamicAssessment({ ...assessment(), questions: assessment().questions.slice(0, 4) })).toMatchObject({ ok: false })
    expect(validateDynamicAssessment({ ...assessment(), questions: [{ ...assessment().questions[0], options: ['A', 'B', 'C'] }, ...assessment().questions.slice(1)] })).toMatchObject({ ok: false })
    expect(validateDynamicAssessment({ ...assessment(), questions: [assessment().questions[0], assessment().questions[0]] })).toMatchObject({ ok: false })
    expect(validateDynamicAssessment({ ...assessment(), questions: [{ ...assessment().questions[0], options: ['A', 'A'] }] })).toMatchObject({ ok: false })
    expect(validateDynamicAssessment({ ...assessment(), questions: [{ ...assessment().questions[0], answerIndex: 3 }] })).toMatchObject({ ok: false })
    expect(validateDynamicAssessment({ ...assessment(), questions: Array.from({ length: 13 }, (_, i) => ({ ...assessment().questions[0], id: `q${i}` })) })).toMatchObject({ ok: false })
    const built = buildDynamicAssessmentContext(seed(), { applicationId: 'A1' }, { isDemo: true })
    if (!built.ok) throw new Error(built.error)
    expect(validateDynamicAssessment({ ...assessment(), jobId: 'J2' }, built.context.payload)).toMatchObject({ ok: false })
  })

  it('来源模式必须一致；空结果保留明确错误而不伪造题目', () => {
    expect(validateDynamicAssessmentResponse(response())).toMatchObject({ ok: true })
    expect(validateDynamicAssessmentResponse(response('dynamic-1', 'mock'))).toMatchObject({ ok: true })
    expect(validateDynamicAssessmentResponse({ ...response(), mode: 'mock' })).toMatchObject({ ok: false })
    expect(validateDynamicAssessmentResponse({ mode: 'unavailable', model: null, assessment: null, error: '额度不足' })).toEqual({
      ok: true, data: { mode: 'unavailable', model: null, assessment: null, error: '额度不足' },
    })
    expect(validateDynamicAssessmentResponse({ ...response(), mode: 'unavailable' })).toMatchObject({ ok: false })
    expect(validateDynamicAssessmentResponse({ mode: 'real', model: null, assessment: null })).toEqual({
      ok: true, data: { mode: 'real', model: null, assessment: null },
    })
  })

  it('相同答案始终得到相同分数；缺失/小数/越界/未知键均不影响其他题', () => {
    const first = gradeDynamicAssessment(assessment(), { q3: 99, q2: 99, q1: 1, unknown: 0 }, COMPLETED)
    const second = gradeDynamicAssessment(assessment(), { q1: 1, q2: 1.5, q3: -1 }, COMPLETED)
    expect(first).toEqual(second)
    expect(first).toMatchObject({ total: 5, correctCount: 1, score: 20, wrongQuestionIds: ['q2', 'q3', 'q4', 'q5'], wrongTags: ['RAG', 'Agent 基础', 'SQL', '沟通'], completedAt: COMPLETED })
    expect(gradeDynamicAssessment(assessment(), { q1: 1, q2: 0, q3: 2, q4: 3, q5: 0 }, COMPLETED).answers[2]).toEqual({ questionId: 'q3', selectedIndex: 2 })
    expect(first.answers).toEqual([
      { questionId: 'q1', selectedIndex: 1 },
      { questionId: 'q2', selectedIndex: null },
      { questionId: 'q3', selectedIndex: null },
      { questionId: 'q4', selectedIndex: null },
      { questionId: 'q5', selectedIndex: null },
    ])
    expect(() => gradeDynamicAssessment(assessment(), {}, 'not-a-date')).toThrow('评分时间')
  })
})

describe('动态测评存储：校验、12 套上限与演示隔离', () => {
  it('保存/读取/评分保留来源与空间，重复 assessmentId 只替换同空间', () => {
    const map = storageStub()
    expect(DYNAMIC_ASSESSMENT_STORAGE_KEY).toBe('offerpilot.dynamicAssessment.v1')
    expect(saveDynamicAssessment({ assessment: assessment('same-id'), isDemo: true, applicationId: 'A1', resumeVersionId: 'V1', startedAt: NOW })).toMatchObject({ ok: true })
    expect(saveDynamicAssessment({ assessment: { ...assessment('same-id', 'mock'), company: '个人公司' }, isDemo: false, startedAt: NOW })).toMatchObject({ ok: true })
    const graded = saveDynamicAssessmentAttempt({ assessmentId: 'same-id', isDemo: true, responses: { q1: 1, q2: 0, q3: 2, q4: 3, q5: 0 }, completedAt: COMPLETED })
    expect(graded).toMatchObject({ ok: true, assessment: { grade: { score: 100, correctCount: 5 } } })
    const loaded = loadDynamicAssessments()
    expect(loaded.ok).toBe(true)
    expect(loaded.assessments).toHaveLength(2)
    expect(dynamicAssessmentsForSpace(loaded.assessments, true)).toHaveLength(1)
    expect(dynamicAssessmentsForSpace(loaded.assessments, true)[0].grade?.score).toBe(100)
    expect(dynamicAssessmentsForSpace(loaded.assessments, false)[0].company).toBe('个人公司')
    expect(dynamicAssessmentsForSpace(loaded.assessments, false)[0].grade).toBeNull()
    expect(saveDynamicAssessmentAttempt({ assessmentId: 'same-id', isDemo: false, responses: {}, completedAt: COMPLETED })).toMatchObject({ ok: true, assessment: { grade: { score: 0 } } })
    expect(dynamicAssessmentsForSpace(loadDynamicAssessments().assessments, true)[0].grade?.score).toBe(100)
    expect(JSON.parse(map.get(DYNAMIC_ASSESSMENT_STORAGE_KEY)!).version).toBe(1)
  })

  it('每个空间最多 12 套，淘汰不跨空间，也不删除另一空间同 ID 记录', () => {
    storageStub()
    expect(saveDynamicAssessment({ assessment: assessment('personal-keep'), isDemo: false, startedAt: NOW }).ok).toBe(true)
    for (let i = 0; i < DYNAMIC_ASSESSMENT_MAX_SETS_PER_SPACE + 1; i++) {
      expect(saveDynamicAssessment({ assessment: assessment(`demo-${i}`), isDemo: true, startedAt: NOW }).ok).toBe(true)
    }
    const loaded = loadDynamicAssessments()
    expect(loaded.ok).toBe(true)
    const demo = dynamicAssessmentsForSpace(loaded.assessments, true)
    const personal = dynamicAssessmentsForSpace(loaded.assessments, false)
    expect(demo).toHaveLength(12)
    expect(demo[0].assessmentId).toBe('demo-12')
    expect(demo.some(a => a.assessmentId === 'demo-0')).toBe(false)
    expect(personal.map(a => a.assessmentId)).toEqual(['personal-keep'])
  })

  it('损坏 JSON、未知版本、坏题目与被篡改评分均拒绝写入且保留原数据', () => {
    const map = storageStub()
    map.set(DYNAMIC_ASSESSMENT_STORAGE_KEY, '{bad-json')
    expect(saveDynamicAssessment({ assessment: assessment(), isDemo: true }).ok).toBe(false)
    expect(map.get(DYNAMIC_ASSESSMENT_STORAGE_KEY)).toBe('{bad-json')

    map.set(DYNAMIC_ASSESSMENT_STORAGE_KEY, JSON.stringify({ version: 2, assessments: [] }))
    expect(loadDynamicAssessments()).toMatchObject({ ok: false, assessments: [] })
    expect(saveDynamicAssessment({ assessment: assessment(), isDemo: true }).ok).toBe(false)
    expect(JSON.parse(map.get(DYNAMIC_ASSESSMENT_STORAGE_KEY)!).version).toBe(2)

    map.clear()
    expect(saveDynamicAssessment({ assessment: { ...assessment(), questions: [{ ...assessment().questions[0], answerIndex: 99 }] }, isDemo: true }).ok).toBe(false)
    expect(map.has(DYNAMIC_ASSESSMENT_STORAGE_KEY)).toBe(false)

    expect(saveDynamicAssessment({ assessment: assessment(), isDemo: true, startedAt: NOW }).ok).toBe(true)
    expect(saveDynamicAssessmentAttempt({ assessmentId: 'dynamic-1', isDemo: true, responses: { q1: 1, q2: 0, q3: 2, q4: 3, q5: 0 }, completedAt: COMPLETED }).ok).toBe(true)
    const raw = JSON.parse(map.get(DYNAMIC_ASSESSMENT_STORAGE_KEY)!)
    raw.assessments[0].grade.score = 99
    map.set(DYNAMIC_ASSESSMENT_STORAGE_KEY, JSON.stringify(raw))
    const before = map.get(DYNAMIC_ASSESSMENT_STORAGE_KEY)
    expect(normalizeStoredDynamicAssessment(raw.assessments[0])).toBeNull()
    expect(loadDynamicAssessments().ok).toBe(false)
    expect(saveDynamicAssessmentAttempt({ assessmentId: 'dynamic-1', isDemo: true, responses: {}, completedAt: COMPLETED }).ok).toBe(false)
    expect(map.get(DYNAMIC_ASSESSMENT_STORAGE_KEY)).toBe(before)
  })
})
