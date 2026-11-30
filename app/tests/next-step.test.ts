import { beforeEach, describe, expect, it } from 'vitest'
import {
  addFact, addJob, createApplication, createVersion, markExerciseReviewed,
  markJobVersionMatched, markPracticeReviewed, markSelfReported, markVersionDiagnosed,
} from '../src/core/actions'
import { recommendNextStep, type NextStepInput } from '../src/core/nextStep'
import type { ExerciseAttempt } from '../src/core/exercise'
import type { PracticeSession } from '../src/core/practice'
import { emptyState } from '../src/core/seed'
import { getState, setState } from '../src/core/store'
import type { RecruitmentEvent } from '../src/core/types'

const NOW = Date.parse('2026-11-30T08:00:00.000Z')

function input(patch: Partial<NextStepInput> = {}): NextStepInput {
  return { now: NOW, isDemo: false, searchHealth: 'available', practiceSessions: [], exerciseAttempts: [], ...patch }
}

function fact() {
  return addFact({ type: 'PROJECT', title: '求职助手', org: '个人项目', dateRange: '2026', text: '负责简历解析与投递追踪。', evidenceRef: '测试', autoConfirm: true })
}

function masterVersion() {
  const f = fact()
  const version = createVersion({ name: '母版', jobId: null, lang: 'zh', factIds: [f.id] })
  if ('error' in version) throw new Error(version.error)
  markVersionDiagnosed(version.id)
  return version
}

function jobVersion(jobId: string) {
  const f = getState().facts.find(item => item.confirmationStatus === 'CONFIRMED' && !item.archivedAt) ?? fact()
  const version = createVersion({ name: `${jobId} 定制`, jobId, lang: 'zh', factIds: [f.id] })
  if ('error' in version) throw new Error(version.error)
  return version
}

function interviewEvent(applicationId: string): RecruitmentEvent {
  return {
    id: 'E1', applicationId, messageId: null, type: 'INTERVIEW', title: '面试',
    startUtc: '2026-12-01T08:00:00.000Z', timezone: 'Asia/Hong_Kong',
    rawTimeText: '2026-12-01 16:00', rawText: '测试面试', status: 'CONFIRMED',
    history: [{ at: '2026-11-29T08:00:00.000Z', action: 'CREATED', detail: '测试' }],
  }
}

function practiceSession(patch: Partial<PracticeSession> = {}): PracticeSession {
  return {
    sessionId: 'P1', applicationId: 'A1', jobId: 'J1', resumeVersionId: 'V1',
    startedAt: '2026-11-29T09:00:00.000Z', completedAt: '2026-11-29T10:00:00.000Z',
    mode: 'business', provider: 'RULE', difficulty: 'standard', maxTurns: 3,
    questions: [], answers: [], knowledgeGaps: [], isDemo: false,
    feedback: { overall: 80, summary: '完成', items: [] },
    ...patch,
  } as PracticeSession
}

function exerciseAttempt(patch: Partial<ExerciseAttempt> = {}): ExerciseAttempt {
  return {
    attemptId: 'Q1', track: 'agent', answers: [], total: 1, correctCount: 1,
    score: 100, wrongQuestionIds: [], wrongTags: [], startedAt: '2026-11-29T09:00:00.000Z',
    completedAt: '2026-11-29T10:00:00.000Z', isDemo: false, ...patch,
  }
}

beforeEach(() => setState(() => emptyState()))

describe('真实业务状态下一步引导', () => {
  it('按首次使用、待审核、冻结、诊断、搜索推进', () => {
    expect(recommendNextStep(getState(), input()).kind).toBe('UPLOAD_RESUME')
    addFact({ type: 'PROJECT', title: '项目', org: '', dateRange: '', text: '内容', evidenceRef: '测试' })
    expect(recommendNextStep(getState(), input()).kind).toBe('REVIEW_FACTS')
    setState(s => ({ ...s, facts: s.facts.map(f => ({ ...f, confirmationStatus: 'CONFIRMED' })) }))
    expect(recommendNextStep(getState(), input()).kind).toBe('TAILOR_RESUME')
    const f = getState().facts[0]
    const version = createVersion({ name: '母版', jobId: null, lang: 'zh', factIds: [f.id] })
    if ('error' in version) throw new Error(version.error)
    expect(recommendNextStep(getState(), input()).kind).toBe('DIAGNOSE_RESUME')
    markVersionDiagnosed(version.id)
    expect(recommendNextStep(getState(), input()).kind).toBe('SEARCH_JOBS')
    expect(recommendNextStep(getState(), input({ searchHealth: 'unavailable' })).kind).toBe('MANUAL_JOB_IMPORT')
  })

  it('诊断后按岗位匹配、定制、投递准备前进且不循环', () => {
    masterVersion()
    addJob({ id: 'J1', company: '测试公司', title: '分析岗', region: '香港', jdOriginal: 'JD', sourceUrl: '', verified: false })
    const match = recommendNextStep(getState(), input())
    expect(match).toMatchObject({ kind: 'MATCH_JOB', jobId: 'J1' })
    expect(match.href).not.toContain('V1')
    const master = getState().versions[0]
    markJobVersionMatched('J1', master.id)
    expect(recommendNextStep(getState(), input()).kind).toBe('TAILOR_RESUME')
    const tailored = jobVersion('J1')
    const prep = recommendNextStep(getState(), input())
    expect(prep).toMatchObject({ kind: 'PREPARE_APPLICATION', jobId: 'J1', resumeVersionId: tailored.id })
    const app = createApplication('J1', tailored.id)
    expect(recommendNextStep(getState(), input())).toMatchObject({ kind: 'PREPARE_APPLICATION', applicationId: app.id })
    markSelfReported(app.id)
    expect(recommendNextStep(getState(), input()).kind).toBe('MANAGE_SCHEDULE')
  })

  it('绝不借用其他岗位的冻结版本', () => {
    masterVersion()
    addJob({ id: 'J1', company: '甲公司', title: '岗位一', region: '', jdOriginal: 'JD', sourceUrl: '', verified: false })
    addJob({ id: 'J2', company: '乙公司', title: '岗位二', region: '', jdOriginal: 'JD', sourceUrl: '', verified: false })
    const other = jobVersion('J1')
    const step = recommendNextStep(getState(), input())
    expect(step).toMatchObject({ kind: 'MATCH_JOB', jobId: 'J2' })
    expect(step.href).not.toContain(other.id)
    expect(step.href).toContain(getState().versions[0].id)
  })

  it('发现精确重复时优先提醒整理', () => {
    const first = fact()
    addFact({ type: first.type, title: first.title, org: first.org, dateRange: first.dateRange, text: first.text, evidenceRef: '测试', autoConfirm: true })
    expect(recommendNextStep(getState(), input()).kind).toBe('CLEAN_DUPLICATES')
  })

  it('临近面试优先绑定当前申请练习，复盘标记后继续前进', () => {
    masterVersion()
    addJob({ id: 'J1', company: '测试公司', title: '分析岗', region: '', jdOriginal: 'JD', sourceUrl: '', verified: false })
    const version = jobVersion('J1')
    markJobVersionMatched('J1', version.id)
    const app = createApplication('J1', version.id)
    setState(s => ({ ...s, events: [interviewEvent(app.id)] }))

    expect(recommendNextStep(getState(), input()).kind).toBe('PRACTICE_INTERVIEW')
    expect(recommendNextStep(getState(), input({ practiceSessions: [practiceSession({ applicationId: app.id, jobId: 'J1', resumeVersionId: version.id, isDemo: true })] })).kind).toBe('PRACTICE_INTERVIEW')
    const session = practiceSession({ applicationId: app.id, jobId: 'J1', resumeVersionId: version.id })
    expect(recommendNextStep(getState(), input({ practiceSessions: [session] })).kind).toBe('REVIEW_PRACTICE')
    markPracticeReviewed(session.sessionId)
    expect(recommendNextStep(getState(), input({ practiceSessions: [session] })).kind).toBe('PREPARE_APPLICATION')
  })

  it('测评练习按空间过滤，复盘标记后不会重复推荐', () => {
    masterVersion()
    addJob({ id: 'J1', company: '测试公司', title: '分析岗', region: '', jdOriginal: 'JD', sourceUrl: '', verified: false })
    const version = jobVersion('J1')
    markJobVersionMatched('J1', version.id)
    const app = createApplication('J1', version.id)
    const event = { ...interviewEvent(app.id), type: 'ASSESSMENT' as const }
    setState(s => ({ ...s, events: [event] }))

    expect(recommendNextStep(getState(), input()).kind).toBe('PRACTICE_ASSESSMENT')
    expect(recommendNextStep(getState(), input({ exerciseAttempts: [exerciseAttempt({ isDemo: true })] })).kind).toBe('PRACTICE_ASSESSMENT')
    const attempt = exerciseAttempt()
    expect(recommendNextStep(getState(), input({ exerciseAttempts: [attempt] })).kind).toBe('REVIEW_ASSESSMENT')
    markExerciseReviewed(attempt.attemptId)
    expect(recommendNextStep(getState(), input({ exerciseAttempts: [attempt] })).kind).toBe('PREPARE_APPLICATION')
  })
})
