import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { buildSeed } from '../src/core/seed'
import { EXERCISE_BANK, EXERCISE_TRACKS, questionsForTrack } from '../src/core/exerciseBank'
import {
  buildExerciseAttempt, exerciseStats, gradeExercise, recommendExercises, wrongTagCounts,
} from '../src/core/exercise'
import {
  EXERCISE_STORAGE_KEY, attemptsForSpace, loadExerciseAttempts, saveExerciseAttempt,
} from '../src/core/exerciseStore'
import { runAgentTool } from '../src/core/agentTools'

const NOW = new Date('2026-11-29T08:00:00Z')
const NOW_ISO = NOW.toISOString()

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

afterEach(() => vi.unstubAllGlobals())

function allCorrect(track: 'agent' | 'ba') {
  return Object.fromEntries(questionsForTrack(track).map(q => [q.id, q.answerIndex]))
}

function attempt(track: 'agent' | 'ba', isDemo: boolean, id: string) {
  const responses = allCorrect(track)
  const first = questionsForTrack(track)[0]
  responses[first.id] = (first.answerIndex + 1) % first.options.length
  const grade = gradeExercise(track, responses)
  return buildExerciseAttempt(grade, { isDemo, startedAt: NOW_ISO, now: NOW, attemptId: id })
}

describe('10A 原创练习题库与确定性评分', () => {
  it('题库至少 8 题，覆盖两个方向与全部知识点，答案索引合法', () => {
    expect(EXERCISE_BANK.length).toBeGreaterThanOrEqual(8)
    expect(EXERCISE_TRACKS.map(t => t.key)).toEqual(['agent', 'ba'])
    for (const track of EXERCISE_TRACKS) {
      expect(questionsForTrack(track.key).length).toBeGreaterThanOrEqual(4)
      for (const tag of track.tags) {
        expect(questionsForTrack(track.key).some(q => q.tag === tag)).toBe(true)
      }
    }
    expect(new Set(EXERCISE_BANK.map(q => q.id)).size).toBe(EXERCISE_BANK.length)
    for (const q of EXERCISE_BANK) {
      expect(q.options.length).toBe(4)
      expect(q.answerIndex).toBeGreaterThanOrEqual(0)
      expect(q.answerIndex).toBeLessThan(q.options.length)
      expect(q.explanation.length).toBeGreaterThan(10)
    }
  })

  it('全对得 100 分；错题生成标签并进入统计', () => {
    expect(gradeExercise('agent', allCorrect('agent')).score).toBe(100)
    const wrong = attempt('ba', true, 'EX-BA')
    expect(wrong.wrongQuestionIds).toHaveLength(1)
    expect(wrong.wrongTags).toEqual([questionsForTrack('ba')[0].tag])
    expect(wrongTagCounts([wrong])[0].count).toBe(1)
    expect(exerciseStats([wrong])).toMatchObject({ attemptCount: 1, averageScore: 83 })
  })

  it('缺答按未得分处理，不抛错', () => {
    const grade = gradeExercise('agent', {})
    expect(grade.correctCount).toBe(0)
    expect(grade.score).toBe(0)
    expect(grade.answers.every(a => a.selectedIndex === null)).toBe(true)
  })

  it('推荐优先匹配面试薄弱点，并吸收错题标签', () => {
    const recs = recommendExercises({ weakTopics: ['RAG 检索召回与切片边界'], attempts: [], track: 'agent' })
    expect(recs.length).toBeGreaterThan(0)
    expect(recs.every(r => r.question.tag === 'RAG')).toBe(true)
    expect(recs[0].reasons.join('')).toContain('面试薄弱点')

    const ba = recommendExercises({ weakTopics: ['SQL 聚合与 JOIN'], attempts: [], track: 'ba' })
    expect(ba.some(r => r.question.tag === 'SQL')).toBe(true)

    const withWrong = recommendExercises({ weakTopics: [], attempts: [attempt('agent', true, 'EX-AGT')], track: 'agent' })
    expect(withWrong.some(r => r.reasons.join('').includes('错过'))).toBe(true)
  })
})

describe('10A 原创练习存储与空间隔离', () => {
  it('保存/读取按 demo 与 personal 隔离，损坏记录拒绝写入', () => {
    const map = storageStub()
    const a = attempt('agent', true, 'EX-DEMO')
    const b = attempt('ba', false, 'EX-REAL')
    expect(saveExerciseAttempt(a).ok).toBe(true)
    expect(saveExerciseAttempt(b).ok).toBe(true)
    const loaded = loadExerciseAttempts()
    expect(loaded.ok).toBe(true)
    expect(loaded.attempts).toHaveLength(2)
    expect(attemptsForSpace(loaded.attempts, true).map(x => x.attemptId)).toEqual(['EX-DEMO'])
    expect(attemptsForSpace(loaded.attempts, false).map(x => x.attemptId)).toEqual(['EX-REAL'])

    map.set(EXERCISE_STORAGE_KEY, JSON.stringify({ version: 99, attempts: [] }))
    const bad = loadExerciseAttempts()
    expect(bad.ok).toBe(false)
    expect(saveExerciseAttempt(a).ok).toBe(false)

    map.set(EXERCISE_STORAGE_KEY, JSON.stringify({
      version: 1,
      attempts: [{ ...a, answers: [{ ...a.answers[0], questionId: 'NOT-EXIST' }] }],
    }))
    expect(loadExerciseAttempts().ok).toBe(false)
  })
})

describe('10A Agent 读取面试薄弱点与原创练习结果', () => {
  it('按当前空间汇总练习结果，个人空间不读取演示记录', () => {
    const map = storageStub()
    const saved = attempt('agent', true, 'EX-AGT-1')
    expect(saveExerciseAttempt(saved).ok).toBe(true)
    const before = map.get(EXERCISE_STORAGE_KEY)
    const s = buildSeed(NOW)
    const demo = runAgentTool({ tool: 'get_weak_topics', args: {} }, { state: s, now: NOW.getTime(), storageMode: 'demo' })
    expect(demo.ok).toBe(true)
    expect(demo.summary).toContain('原创练习')
    expect(demo.summary).toContain('汇总 1 个薄弱知识点')
    expect((demo.bullets ?? []).join('\n')).toContain('平均正确率')
    expect((demo.bullets ?? []).join('\n')).toContain('错题标签')
    expect((demo.bullets ?? []).join('\n')).not.toContain('还没有可汇总')
    expect(map.get(EXERCISE_STORAGE_KEY)).toBe(before)

    const personal = runAgentTool({ tool: 'get_weak_topics', args: {} }, { state: s, now: NOW.getTime(), storageMode: 'personal' })
    expect(personal.summary).toContain('个人空间没有可汇总')
  })
})

describe('10A 浅色主题全局变量', () => {
  it('包含指定浅色 token，且不再保留暗色背景值', () => {
    const css = readFileSync(resolve(__dirname, '../src/styles.css'), 'utf-8')
    for (const token of ['#F7F8FA', '#FFFFFF', '#4F46E5', '#172033', '#64748B', '#E2E8F0']) {
      expect(css.toUpperCase()).toContain(token)
    }
    expect(css).not.toContain('#0b0e11')
    expect(css).toContain('color-scheme: light')

    const html = readFileSync(resolve(__dirname, '../index.html'), 'utf-8')
    expect(html.toUpperCase()).toContain('%23F7F8FA')
    expect(html.toUpperCase()).toContain('%234F46E5')
    expect(html).not.toContain('%230b0e11')
  })
})
