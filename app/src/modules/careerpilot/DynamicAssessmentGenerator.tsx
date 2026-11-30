// 岗位专项测评展示组件。请求与额度/授权由父组件通过 generate 注入，本组件不直接调用模型。
import { useEffect, useMemo, useRef, useState } from 'react'
import type { DynamicAssessmentPayload, DynamicAssessmentResponse } from '../../core/aiTypes'
import type { AppState } from '../../core/types'
import type { PracticeSession } from '../../core/practice'
import type { ExerciseAttempt } from '../../core/exercise'
import { newId } from '../../core/store'
import {
  buildDynamicAssessmentContext,
  buildDynamicAssessmentWeakTopics,
  validateDynamicAssessmentResponse,
  type DynamicAssessmentSelection,
} from '../../core/dynamicAssessment'
import {
  DYNAMIC_ASSESSMENT_MAX_SETS_PER_SPACE,
  dynamicAssessmentsForSpace,
  loadDynamicAssessments,
  saveDynamicAssessment,
  saveDynamicAssessmentAttempt,
  type StoredDynamicAssessment,
} from '../../core/dynamicAssessmentStore'
import { Badge, DemoTag, Empty, Field } from '../../components/ui'

export type DynamicAssessmentGenerateResult =
  | { ok: true; data: DynamicAssessmentResponse }
  | { ok: false; error: string }

export interface DynamicAssessmentGeneratorProps {
  state: AppState
  isDemo: boolean
  modeLabel: string
  practiceSessions?: readonly PracticeSession[]
  exerciseAttempts?: readonly ExerciseAttempt[]
  initialApplicationId?: string
  generate: (payload: DynamicAssessmentPayload, requestId: string) => Promise<DynamicAssessmentGenerateResult>
  onGenerated?: (assessment: StoredDynamicAssessment) => void
}

function formatTime(value: string): string {
  const date = new Date(value)
  return Number.isFinite(date.getTime()) ? date.toLocaleString('zh-CN') : value
}

function excerpt(value: string, max = 160): string {
  return value.length > max ? `${value.slice(0, max)}…` : value
}

export function DynamicAssessmentGenerator({
  state,
  isDemo,
  modeLabel,
  practiceSessions = [],
  exerciseAttempts = [],
  initialApplicationId,
  generate,
  onGenerated,
}: DynamicAssessmentGeneratorProps) {
  const inSpace = (value: { isDemo?: boolean }) => (value.isDemo === true) === isDemo
  const jobs = useMemo(() => state.jobs.filter(inSpace), [state.jobs, isDemo])
  const applications = useMemo(() => state.applications.filter(a => inSpace(a) && jobs.some(j => j.id === a.jobId)), [state.applications, jobs, isDemo])
  const [targetKey, setTargetKey] = useState(initialApplicationId ? `app:${initialApplicationId}` : '')
  const [versionId, setVersionId] = useState('')
  const [records, setRecords] = useState<StoredDynamicAssessment[]>([])
  const [activeId, setActiveId] = useState('')
  const [responses, setResponses] = useState<Record<string, number | null>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [storageError, setStorageError] = useState('')
  const requestSequence = useRef(0)
  const generating = useRef(false)

  const refreshRecords = () => {
    const loaded = loadDynamicAssessments()
    setStorageError(loaded.ok ? '' : loaded.error ?? '动态测评记录读取失败。')
    const next = loaded.ok ? loaded.assessments : []
    setRecords(next)
    const space = dynamicAssessmentsForSpace(next, isDemo)
    setActiveId(current => space.some(a => a.assessmentId === current) ? current : space[0]?.assessmentId ?? '')
  }

  useEffect(() => {
    requestSequence.current += 1
    setError('')
    setVersionId('')
    setTargetKey(current => {
      if (!current) return current
      const [kind, id] = current.split(':')
      return (kind === 'app' && applications.some(a => a.id === id))
        || (kind === 'job' && jobs.some(j => j.id === id)) ? current : ''
    })
    refreshRecords()
    // 空间切换时重新读取；列表更新不应触发自动生成或自动评分。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isDemo])

  useEffect(() => () => { requestSequence.current += 1 }, [])

  const selection: DynamicAssessmentSelection = useMemo(() => {
    const [kind, id] = targetKey.split(':')
    if (!id) return {}
    if (kind === 'app') return { applicationId: id }
    if (kind === 'job') return { jobId: id, resumeVersionId: versionId || null }
    return {}
  }, [targetKey, versionId])

  const weakTopics = useMemo(() => buildDynamicAssessmentWeakTopics(practiceSessions, exerciseAttempts, {
    isDemo,
    jobs,
    applicationId: selection.applicationId,
    jobId: selection.jobId,
  }), [practiceSessions, exerciseAttempts, isDemo, jobs, selection.applicationId, selection.jobId])

  const built = useMemo(() => buildDynamicAssessmentContext(state, selection, { isDemo, weakTopics }), [state, selection, isDemo, weakTopics])
  const context = built.ok ? built.context : null
  const spaceRecords = useMemo(() => dynamicAssessmentsForSpace(records, isDemo), [records, isDemo])
  const active = spaceRecords.find(a => a.assessmentId === activeId) ?? null

  useEffect(() => {
    const next: Record<string, number | null> = {}
    for (const answer of active?.grade?.answers ?? []) next[answer.questionId] = answer.selectedIndex
    setResponses(next)
  }, [active?.assessmentId, active?.completedAt, isDemo])

  const availableVersions = useMemo(() => selection.jobId
    ? state.versions.filter(v => inSpace(v) && v.jobId === selection.jobId)
    : [], [state.versions, selection.jobId, isDemo])
  const answeredCount = active ? active.questions.filter(q => typeof responses[q.id] === 'number').length : 0

  const handleGenerate = async () => {
    if (!built.ok || busy || generating.current) return
    const payload = built.context.payload
    const sequence = ++requestSequence.current
    generating.current = true
    setBusy(true)
    setError('')
    try {
      const result = await generate(payload, newId('ai'))
      if (sequence !== requestSequence.current) return
      if (!result.ok) {
        setError(result.error || '生成失败，原有固定 12 题基础练习仍可继续使用。')
        return
      }
      const checked = validateDynamicAssessmentResponse(result.data, payload)
      if (!checked.ok) {
        setError(checked.error)
        return
      }
      if (!checked.data.assessment) {
        setError(checked.data.error || '服务未返回可用测评，原有固定 12 题基础练习仍可继续使用。')
        return
      }
      const saved = saveDynamicAssessment({
        assessment: checked.data.assessment,
        isDemo: built.context.isDemo,
        applicationId: built.context.application?.id ?? null,
        resumeVersionId: built.context.version?.id ?? null,
      })
      if (!saved.ok) {
        setError(saved.error)
        return
      }
      setRecords(current => {
        const next = [saved.assessment, ...current.filter(a => !(a.isDemo === saved.assessment.isDemo && a.assessmentId === saved.assessment.assessmentId))]
        return [
          ...dynamicAssessmentsForSpace(next, saved.assessment.isDemo).slice(0, DYNAMIC_ASSESSMENT_MAX_SETS_PER_SPACE),
          ...next.filter(a => a.isDemo !== saved.assessment.isDemo),
        ]
      })
      setActiveId(saved.assessment.assessmentId)
      setStorageError('')
      onGenerated?.(saved.assessment)
    } catch (cause) {
      if (sequence !== requestSequence.current) return
      setError(cause instanceof Error ? cause.message : '生成失败，请稍后重试。')
    } finally {
      generating.current = false
      setBusy(false)
    }
  }

  const handleSubmit = () => {
    if (!active || answeredCount !== active.questions.length) return
    const saved = saveDynamicAssessmentAttempt({ assessmentId: active.assessmentId, isDemo, responses })
    if (!saved.ok) {
      setError(saved.error)
      return
    }
    setRecords(current => current.map(a => a.isDemo === isDemo && a.assessmentId === active.assessmentId ? saved.assessment : a))
    setError('')
  }

  return (
    <section className="card" aria-labelledby="dynamic-assessment-title">
      <div className="row spread">
        <div>
          <h3 id="dynamic-assessment-title">生成岗位专项练习</h3>
          <div className="small muted">基于所选申请/岗位、JD、冻结简历事实与本空间薄弱点；仅点击生成后请求一次。</div>
        </div>
        <div className="row">
          <Badge tone="info">{modeLabel}</Badge>
          {isDemo && <DemoTag />}
        </div>
      </div>
      <div className="notice info small">
        生成前会展示本次使用的岗位与简历范围。模型授权和免费体验额度在页面顶部统一管理；生成内容需审核，评分在本地确定性完成。失败不会替换原有固定 12 题基础练习。
      </div>

      <div className="grid cols-2">
        <Field label="选择实际申请或岗位">
          <select value={targetKey} disabled={busy} onChange={e => { setTargetKey(e.target.value); setVersionId(''); setError('') }}>
            <option value="">请选择</option>
            <optgroup label="已记录申请（使用申请绑定的冻结版本）">
              {applications.map(application => {
                const job = jobs.find(j => j.id === application.jobId)
                return <option key={application.id} value={`app:${application.id}`}>{job?.company} · {job?.title} · 申请 {application.id}</option>
              })}
            </optgroup>
            <optgroup label="岗位（可附冻结版本或只使用 JD）">
              {jobs.map(job => <option key={job.id} value={`job:${job.id}`}>{job.company} · {job.title} · 岗位 {job.id}</option>)}
            </optgroup>
          </select>
        </Field>
        {selection.jobId && (
          <Field label="冻结简历版本（可选）">
            <select value={versionId} disabled={busy} onChange={e => setVersionId(e.target.value)}>
              <option value="">不附简历事实，只使用 JD</option>
              {availableVersions.map(version => <option key={version.id} value={version.id}>{version.name} · {version.confirmedAt.slice(0, 10)}</option>)}
            </select>
          </Field>
        )}
      </div>

      {!targetKey && <Empty text="当前空间没有可选择内容；请先记录真实申请或岗位。" />}
      {targetKey && !built.ok && <div className="notice bad small">{built.error}</div>}
      {context && (
        <div className="grid cols-2">
          <div className="card" style={{ margin: 0 }}>
            <div className="row spread"><b>JD 摘要</b><span className="small muted">{context.payload.jd.length} 字</span></div>
            <div className="small muted">{excerpt(context.payload.jd)}</div>
            <details className="small"><summary>查看本次发送的 JD</summary><div style={{ whiteSpace: 'pre-wrap' }}>{context.payload.jd}</div></details>
          </div>
          <div className="card" style={{ margin: 0 }}>
            <div className="row spread"><b>冻结事实</b><span className="small muted">{context.payload.facts.length} 条</span></div>
            {context.version
              ? <div className="small muted">{context.version.name} · 快照 {context.version.contentSnapshot.length} 条；同修订已审核表达优先，不读取当前个人事实。</div>
              : <div className="small muted">本次不附简历事实，只根据 JD 与薄弱点生成。</div>}
            {context.payload.facts.length > 0 && (
              <details className="small">
                <summary>查看本次发送的最小事实字段</summary>
                <ul className="clean">
                  {context.payload.facts.map(fact => <li key={`${fact.factId}@${fact.revision}`}><b>{fact.title}</b> · {fact.org} · {fact.dateRange}<br />{excerpt(fact.text, 240)}</li>)}
                </ul>
              </details>
            )}
          </div>
        </div>
      )}
      <div className="small muted">
        <b>薄弱主题：</b>{weakTopics.length ? weakTopics.join('、') : '暂无；将仅依据 JD 与冻结事实生成。'}
        <br />原创练习错题未关联具体申请，仅按当前演示/个人空间汇总。
      </div>
      <div className="row" style={{ marginTop: 10 }}>
        <button type="button" className="btn primary" disabled={busy || !built.ok} onClick={handleGenerate}>
          {busy ? '生成中…' : '生成岗位专项练习'}
        </button>
        <span className="small muted">当前空间已保存 {spaceRecords.length}/{DYNAMIC_ASSESSMENT_MAX_SETS_PER_SPACE} 套；超出后自动替换该空间最旧一套。</span>
      </div>
      {error && <div className="notice bad small" role="alert">{error}</div>}
      {storageError && <div className="notice bad small">{storageError}</div>}

      {spaceRecords.length > 0 && (
        <Field label="当前空间已生成的测评">
          <select value={activeId} disabled={busy} onChange={e => setActiveId(e.target.value)}>
            {spaceRecords.map(record => <option key={record.assessmentId} value={record.assessmentId}>{record.company} · {record.title} · {formatTime(record.generatedAt)}{record.grade ? ` · ${record.grade.score} 分` : ''}</option>)}
          </select>
        </Field>
      )}

      {active && (
        <div className="card" style={{ margin: 0 }}>
          <div className="row spread">
            <div><h4>{active.company} · {active.title}</h4><div className="small muted">{active.questions.length} 题 · {formatTime(active.generatedAt)}</div></div>
            <Badge tone={active.provider === 'ai' ? 'info' : 'warn'}>{active.provider === 'ai' ? 'AI 生成模拟练习 · 非企业真题' : 'AI 生成模拟练习 · Mock 示例 · 非企业真题'}</Badge>
          </div>
          {active.grade && (
            <div className="notice ok small"><b>本地评分 {active.grade.score} 分</b> · 答对 {active.grade.correctCount}/{active.grade.total} 题{active.grade.wrongTags.length ? ` · 错题主题：${active.grade.wrongTags.join('、')}` : ''}</div>
          )}
          <form onSubmit={e => { e.preventDefault(); handleSubmit() }}>
            {active.questions.map((question, index) => {
              const answer = active.grade?.answers.find(a => a.questionId === question.id)
              const correct = answer?.selectedIndex === question.answerIndex
              return (
                <fieldset key={question.id} className="card" style={{ margin: '8px 0' }}>
                  <legend>{index + 1}. {question.prompt}</legend>
                  <Badge tone="muted">{question.tag}</Badge>
                  {question.options.map((option, optionIndex) => (
                    <label className="row" key={optionIndex} style={{ gap: 8, marginTop: 6 }}>
                      <input
                        type="radio"
                        name={`dynamic-${active.assessmentId}-${question.id}`}
                        checked={responses[question.id] === optionIndex}
                        disabled={!!active.grade}
                        onChange={() => setResponses(current => ({ ...current, [question.id]: optionIndex }))}
                      />
                      <span>{String.fromCharCode(65 + optionIndex)}. {option}</span>
                    </label>
                  ))}
                  {active.grade && (
                    <div className={`small ${correct ? '' : 'notice bad'}`} style={{ marginTop: 8 }}>
                      {correct ? '回答正确。' : `正确答案：${String.fromCharCode(65 + question.answerIndex)}. ${question.options[question.answerIndex]}`}
                      <br />{question.explanation}
                    </div>
                  )}
                </fieldset>
              )
            })}
            {!active.grade && (
              <div className="row">
                <button type="submit" className="btn primary" disabled={answeredCount !== active.questions.length}>提交并本地评分</button>
                <span className="small muted">已答 {answeredCount}/{active.questions.length} 题；评分不调用模型。</span>
              </div>
            )}
          </form>
        </div>
      )}
    </section>
  )
}
