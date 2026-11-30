import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildSeed } from '../src/core/seed'
import type { ResumeVersion } from '../src/core/types'
import { analyzeJobMatch } from '../src/core/jobMatch'
import { auditResume } from '../src/core/resumeAudit'
import {
  appendPracticeAnswer,
  buildPracticeQuestions,
  createPracticeSession,
  evaluatePracticeAnswer,
  PRACTICE_LABEL,
  PRACTICE_STORAGE_KEY,
  validatePracticeContext,
} from '../src/core/practice'
import { loadPracticeSessions, practiceSessionSummary, savePracticeSession } from '../src/core/practiceStore'
import { AGENT_TOOLS, runAgentTool, validateToolCall } from '../src/core/agentTools'
import { planLocally } from '../src/core/agentPlanner'

const NOW = new Date('2026-11-26T00:00:00Z')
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

describe('08A 岗位匹配：动态 Job + 冻结 ResumeVersion', () => {
  it('从版本快照计算支持/部分/缺失，并保留 factId@revision', () => {
    const s = seed()
    const job = s.jobs.find(j => j.id === 'J1')!
    const version = s.versions.find(v => v.id === 'V1')!
    const r = analyzeJobMatch(job, version)
    expect(r.jobId).toBe('J1')
    expect(r.resumeVersionId).toBe('V1')
    expect(r.isDemo).toBe(true)
    expect(r.requirements.length).toBeGreaterThan(0)
    expect(r.requirements.flatMap(x => x.evidence).some(e => e.factId === 'F4' && e.revision === 1)).toBe(true)
    expect(r.requirements.some(x => x.matchedTerms.includes('Agent'))).toBe(true)
    expect(r.missing.some(x => x.terms.includes('Python'))).toBe(true)
    expect(r.ruleLabel).toBe('本地规则匹配 · 非模型')
  })

  it('不使用固定 inResume：同一岗位换版本后匹配结果随之变化', () => {
    const s = seed()
    const job = s.jobs.find(j => j.id === 'J1')!
    const base = s.versions.find(v => v.id === 'V1')!
    const boosted: ResumeVersion = {
      ...base,
      id: 'V1-boosted',
      contentSnapshot: base.contentSnapshot.map(f => f.factId === 'F4'
        ? { ...f, text: '用 Python 做 LLM 应用开发，具备数据结构基础，并完成 Agent/RAG 项目，熟悉提示工程。' }
        : f),
    }
    const a = analyzeJobMatch(job, base)
    const b = analyzeJobMatch(job, boosted)
    const py = b.requirements.find(x => x.matchedTerms.includes('Python'))
    expect(py).toBeDefined()
    expect(py?.level).not.toBe('MISSING')
    expect(b.supported.length).toBeGreaterThan(a.supported.length)
  })

  it('证据修订号来自版本快照，而不是主档当前值', () => {
    const s = seed()
    const job = s.jobs.find(j => j.id === 'J1')!
    const base = s.versions.find(v => v.id === 'V1')!
    const rev2: ResumeVersion = {
      ...base,
      id: 'V1-r2',
      contentSnapshot: base.contentSnapshot.map(f => f.factId === 'F4' ? { ...f, revision: 2 } : f),
    }
    const r = analyzeJobMatch(job, rev2)
    const evidence = r.requirements.flatMap(x => x.evidence).find(e => e.factId === 'F4')
    expect(evidence?.revision).toBe(2)
  })

  it('跨岗位版本由 Agent 工具拒绝', () => {
    const s = seed()
    const err = validateToolCall('analyze_job_match', { jobId: 'J2', resumeVersionId: 'V1' }, s)
    expect(err).toContain('跨岗位')
  })
})

describe('08A 简历诊断：冻结版本只读', () => {
  it('读取当前版本的 personSnapshot / contentSnapshot，而非固定样本', () => {
    const s = seed()
    const version = s.versions.find(v => v.id === 'V1')!
    const job = s.jobs.find(j => j.id === 'J1')
    const audit = auditResume(version, job)
    expect(audit.resumeVersionId).toBe('V1')
    expect(audit.personName).toContain('林晓')
    expect(JSON.stringify(audit)).not.toContain('林知遥')
    expect(audit.evidence.some(e => e.factId === 'F4' && e.revision === 1)).toBe(true)
    expect(audit.dimensions).toHaveLength(5)
    expect(audit.ruleLabel).toBe('本地规则诊断 · 非模型')
    expect(audit.isDemo).toBe(true)
  })

  it('诊断不修改核心数据', () => {
    const s = seed()
    const before = JSON.stringify(s)
    const version = s.versions.find(v => v.id === 'V1')!
    auditResume(version, s.jobs.find(j => j.id === 'J1'))
    expect(JSON.stringify(s)).toBe(before)
  })
})

describe('08A 模拟面试：绑定校验、动态问题与独立存储', () => {
  it('接受申请实际绑定的岗位与版本', () => {
    const s = seed()
    const r = validatePracticeContext(s, { applicationId: 'A1' })
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.context.job.id).toBe('J1')
      expect(r.context.version.id).toBe('V1')
      expect(r.context.isDemo).toBe(true)
    }
  })

  it('拒绝跨岗位版本与不一致入参', () => {
    const s = seed()
    const a2 = validatePracticeContext(s, { applicationId: 'A2' })
    expect(a2.ok).toBe(false)
    if (!a2.ok) expect(a2.error).toContain('跨岗位版本')
    const mismatch = validatePracticeContext(s, { applicationId: 'A1', jobId: 'J2' })
    expect(mismatch.ok).toBe(false)
  })

  it('问题来自 JD 与版本事实，标注规则来源且不出现固定人物', () => {
    const s = seed()
    const job = s.jobs.find(j => j.id === 'J1')!
    const version = s.versions.find(v => v.id === 'V1')!
    const qs = buildPracticeQuestions(job, version, 'business')
    expect(qs).toHaveLength(5)
    expect(qs.some(q => q.text.includes('示例智能科技'))).toBe(true)
    expect(qs.some(q => q.text.includes('Agent 开发工程师'))).toBe(true)
    expect(qs.some(q => q.factId === 'F1' && q.factRevision === 1)).toBe(true)
    expect(JSON.stringify(qs)).not.toContain('林知遥')
    expect(PRACTICE_LABEL).toBe('基础练习 · 不调用智能服务')
  })

  it('版本变化会改变项目问题，而不是固定脚本', () => {
    const s = seed()
    const job = s.jobs.find(j => j.id === 'J1')!
    const base = s.versions.find(v => v.id === 'V1')!
    const changed: ResumeVersion = {
      ...base,
      contentSnapshot: base.contentSnapshot.map(f => f.factId === 'F4' ? { ...f, title: '新项目名称' } : f),
    }
    const qs = buildPracticeQuestions(job, changed, 'project')
    expect(qs.some(q => q.text.includes('新项目名称'))).toBe(true)
  })

  it('本地评分不依赖模型，且会话保留绑定关系与 isDemo', () => {
    const s = seed()
    const checked = validatePracticeContext(s, { applicationId: 'DA1' })
    expect(checked.ok).toBe(true)
    if (!checked.ok) return
    const qs = buildPracticeQuestions(checked.context.job, checked.context.version, 'hr')
    const eval1 = evaluatePracticeAnswer(qs[0], '背景：校园项目；任务：我负责后端；行动：我独立清洗数据；结果：转化率提升 12%。')
    expect(eval1.score).toBeGreaterThan(0)
    expect(eval1.checks.length).toBeGreaterThan(0)
    const session = createPracticeSession({ context: checked.context, mode: 'hr', questions: qs, now: NOW_ISO })
    expect(session.isDemo).toBe(true)
    expect(session.applicationId).toBe('DA1')
    expect(session.feedback.overall).toBe(0)
    const updated = appendPracticeAnswer(session, { questionId: qs[0].id, text: '背景/任务/行动/结果，我负责具体动作，结果提升 10%。', now: NOW_ISO })
    expect(updated.answers).toHaveLength(1)
    expect(updated.feedback.overall).toBeGreaterThan(0)
    expect(practiceSessionSummary(updated)).toContain('1/5')
  })

  it('练习数据写入独立 key，不触碰核心 demo 存储；损坏数据不被覆盖', () => {
    const map = storageStub()
    map.set('offerpilot.demo.v1', 'CORE-DATA')
    const s = seed()
    const checked = validatePracticeContext(s, { applicationId: 'A1' })
    expect(checked.ok).toBe(true)
    if (!checked.ok) return
    const qs = buildPracticeQuestions(checked.context.job, checked.context.version, 'project')
    const session = createPracticeSession({ context: checked.context, mode: 'project', questions: qs, now: NOW_ISO })
    expect(savePracticeSession(session)).toEqual({ ok: true })
    expect(map.get('offerpilot.demo.v1')).toBe('CORE-DATA')
    expect(PRACTICE_STORAGE_KEY).toBe('offerpilot.practice.v1')
    expect(loadPracticeSessions().sessions[0].sessionId).toBe(session.sessionId)

    map.set(PRACTICE_STORAGE_KEY, '{bad-json')
    const r = savePracticeSession({ ...session, sessionId: 'practice-corrupt-check' })
    expect(r.ok).toBe(false)
    expect(map.get(PRACTICE_STORAGE_KEY)).toBe('{bad-json')
  })
})

describe('08A Agent 工具：新工具只读/准备且校验关联', () => {
  it('注册权限与参数符合最小白名单', () => {
    expect(AGENT_TOOLS).toHaveLength(15)
    expect(AGENT_TOOLS.find(t => t.name === 'analyze_job_match')?.permission).toBe('READ')
    expect(AGENT_TOOLS.find(t => t.name === 'audit_resume')?.permission).toBe('READ')
    expect(AGENT_TOOLS.find(t => t.name === 'start_mock_interview')?.permission).toBe('PREPARE')
    const s = seed()
    expect(validateToolCall('analyze_job_match', { jobId: 'J1', resumeVersionId: 'V1' }, s)).toBeNull()
    expect(validateToolCall('audit_resume', { resumeVersionId: 'V1' }, s)).toBeNull()
    expect(validateToolCall('start_mock_interview', { applicationId: 'A1' }, s)).toBeNull()
    expect(validateToolCall('start_mock_interview', { applicationId: 'A1', resumeVersionId: 'V1' }, s)).toContain('不接受参数')
    expect(validateToolCall('start_mock_interview', { applicationId: 'A2' }, s)).toContain('跨岗位')
  })

  it('执行分析/诊断/准备面试不写核心数据', () => {
    const s = seed()
    const before = JSON.stringify(s)
    const match = runAgentTool({ tool: 'analyze_job_match', args: { jobId: 'J1', resumeVersionId: 'V1' } }, { state: s, now: NOW.getTime() })
    expect(match.ok).toBe(true)
    expect((match.bullets ?? []).join('\n')).toContain('规则')
    const audit = runAgentTool({ tool: 'audit_resume', args: { resumeVersionId: 'V1' } }, { state: s, now: NOW.getTime() })
    expect(audit.ok).toBe(true)
    expect(audit.links?.[0].href).toBe('#/resume/audit/V1')
    const start = runAgentTool({ tool: 'start_mock_interview', args: { applicationId: 'A1' } }, { state: s, now: NOW.getTime() })
    expect(start.ok).toBe(true)
    expect(start.pending?.kind).toBe('MOCK_INTERVIEW')
    expect(start.pending?.route).toContain('app=A1')
    expect(JSON.stringify(s)).toBe(before)
  })

  it('本地规划器能把三种意图路由到新工具', () => {
    const s = seed()
    const match = planLocally('分析 Agent 开发工程师岗位匹配度', s)
    expect(match.steps[0]?.tool).toBe('analyze_job_match')
    expect(match.steps[0]?.args).toMatchObject({ jobId: 'J1', resumeVersionId: 'V1' })
    const audit = planLocally('诊断 V1 简历', s)
    expect(audit.steps[0]?.tool).toBe('audit_resume')
    expect(audit.steps[0]?.args).toMatchObject({ resumeVersionId: 'V1' })
    const mock = planLocally('从 A1 开始模拟面试', s)
    expect(mock.steps[0]?.tool).toBe('start_mock_interview')
    expect(mock.steps[0]?.args).toMatchObject({ applicationId: 'A1' })
  })
})