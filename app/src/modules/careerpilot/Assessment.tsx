// 网申测评：提供原创模拟练习与本地评分，并复用模拟面试复盘的薄弱知识点；不冒充企业官方真题。
import { useEffect, useMemo, useState } from 'react'
import { useStorageMode, useStore } from '../../core/store'
import { loadPracticeSessions } from '../../core/practiceStore'
import { practiceModeLabel } from '../../core/practice'
import { buildWeakTopicDigest } from '../../core/assessment'
import { attemptsForSpace, loadExerciseAttempts } from '../../core/exerciseStore'
import { exerciseStats } from '../../core/exercise'
import { Badge, DemoTag, Empty, Field } from '../../components/ui'
import { ExercisePractice } from './ExercisePractice'
import { DynamicAssessmentGenerator } from './DynamicAssessmentGenerator'
import { AiTrialGate } from '../../components/AiTrialGate'
import { requestDynamicAssessment } from '../../core/aiClient'
import { consumeQuota, trialMeta, useAiTrial } from '../../core/aiTrial'
import { useAiStatus } from '../../core/aiStatusStore'

const GATEWAY = import.meta.env.VITE_AI_GATEWAY === 'functions'

function fmt(iso: string): string {
  try {
    return new Date(iso).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
  } catch {
    return iso
  }
}

export function Assessment({ context }: { context?: string }) {
  const s = useStore()
  const storageMode = useStorageMode()
  const params = useMemo(() => new URLSearchParams((context ?? '').replace(/^\?/, '')), [context])
  const [appId, setAppId] = useState(params.get('app') ?? '')
  const [sessions, setSessions] = useState<ReturnType<typeof loadPracticeSessions> | null>(null)
  const [exerciseRead, setExerciseRead] = useState<ReturnType<typeof loadExerciseAttempts> | null>(null)
  const trial = useAiTrial(GATEWAY)
  const aiStatus = useAiStatus()

  const refreshAll = () => {
    setSessions(loadPracticeSessions())
    setExerciseRead(loadExerciseAttempts())
  }

  const scrollToPractice = () => {
    document.getElementById('assessment-practice')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  useEffect(() => { refreshAll() }, [])

  const filtered = useMemo(() => {
    const all = sessions?.ok ? sessions.sessions : []
    return all.filter(x => x.isDemo === (storageMode === 'demo')).filter(x => !appId || x.applicationId === appId)
  }, [sessions, storageMode, appId])
  const digest = useMemo(() => buildWeakTopicDigest(sessions?.ok ? sessions.sessions : [], {
    jobs: s.jobs, applicationId: appId || undefined, isDemo: storageMode === 'demo',
  }), [sessions, s.jobs, appId, storageMode])
  const attempts = useMemo(
    () => attemptsForSpace(exerciseRead?.ok ? exerciseRead.attempts : [], storageMode === 'demo'),
    [exerciseRead, storageMode],
  )
  const exercise = useMemo(() => exerciseStats(attempts), [attempts])
  const combinedTopics = useMemo(() => {
    const merged = new Map(digest.topics.map(t => [t.gap, { ...t, drills: [...t.drills], jobLabels: [...t.jobLabels], applicationIds: [...t.applicationIds] }]))
    for (const { tag, count } of exercise.wrongTags) {
      const existing = merged.get(tag)
      if (existing) {
        existing.count += count
        if (!existing.jobLabels.includes('原创模拟练习')) existing.jobLabels.push('原创模拟练习')
      } else {
        merged.set(tag, { gap: tag, count, drills: [], jobLabels: ['原创模拟练习'], applicationIds: [] })
      }
    }
    return [...merged.values()].sort((a, b) => b.count - a.count || a.gap.localeCompare(b.gap))
  }, [digest.topics, exercise.wrongTags])
  const scoredSessions = filtered.filter(x => x.answers.length > 0)
  const combinedAverage = scoredSessions.length + attempts.length
    ? Math.round((scoredSessions.reduce((sum, x) => sum + x.feedback.overall, 0) + attempts.reduce((sum, a) => sum + a.score, 0))
      / (scoredSessions.length + attempts.length))
    : null
  const answeredTotal = digest.answeredCount + attempts.reduce((sum, a) => sum + a.total, 0)
  const assessmentCount = digest.sessionCount + exercise.attemptCount
  const latestAt = [digest.latestAt, ...attempts.map(a => a.completedAt)].filter(Boolean).sort().at(-1) ?? null

  return (
    <div>
      <div className="row spread gj-module-head">
        <div>
          <h2>网申测评</h2>
          <div className="small muted">企业笔试/测评题目由招聘平台提供；这里提供原创模拟练习与薄弱点复习，不冒充官方真题。</div>
        </div>
        <div className="gj-head-right">
          <Badge tone="info">原创练习 · 本地评分</Badge>
          <a className="btn sm" href="#/interview">模拟面试</a>
          <button className="btn sm primary" onClick={scrollToPractice}>开始练习</button>
        </div>
      </div>

      <div className="notice info small">
        <b>能力边界：</b>没有企业官方题库或真题；下方固定 12 题为原创模拟练习，覆盖 Agent 开发与 Business Analyst 基础知识点。{GATEWAY ? '岗位专项练习支持真实模型或明确标注的 Mock 示例，需人工审核；重复作答与查看解析不消耗模型额度。' : '评分与解析均在本地确定性完成，不调用模型。'}
      </div>

      {GATEWAY && (
        <>
          <AiTrialGate />
          <DynamicAssessmentGenerator
            state={s}
            isDemo={storageMode === 'demo'}
            modeLabel={aiStatus.status?.mode === 'real'
              ? 'AI 生成模拟练习 · 非企业真题'
              : aiStatus.status?.mode === 'mock'
                ? 'Mock 模拟练习 · 未调用真实模型'
                : aiStatus.status?.mode === 'unavailable'
                  ? '智能服务不可用 · 固定练习可用'
                  : '正在检测智能服务'}
            practiceSessions={sessions?.ok ? sessions.sessions : []}
            exerciseAttempts={exerciseRead?.ok ? exerciseRead.attempts : []}
            initialApplicationId={appId || undefined}
            generate={async (payload, requestId) => {
              const quota = trial.quota
              if (!quota?.claimed) return { ok: false as const, error: '请先领取一次性免费体验。' }
              if (aiStatus.status?.mode === 'real' && !quota.modelAuthorized) {
                return { ok: false as const, error: '请先独立授权模型出站上下文。' }
              }
              if (aiStatus.status?.mode === 'real' && quota.remaining <= 0) {
                return { ok: false as const, error: '共享模型额度已用完，请继续使用下方固定练习。' }
              }
              try {
                const result = await requestDynamicAssessment(payload, trialMeta('assessment'), requestId)
                if (result.ok) consumeQuota(result.data.quota)
                else void trial.refresh()
                return result
              } catch {
                void trial.refresh()
                return { ok: false as const, error: '智能服务暂不可用，请继续使用下方固定练习。' }
              }
            }}
          />
        </>
      )}

      <div id="assessment-practice">
        <ExercisePractice
          weakTopics={digest.topics.map(t => t.gap)}
          isDemo={storageMode === 'demo'}
          onSaved={refreshAll}
          reviewAttemptId={params.get('review') ?? undefined}
        />
      </div>

      <div className="card">
        <div className="row spread">
          <h3>筛选</h3>
          <button className="btn sm ghost" onClick={refreshAll}>刷新本机记录</button>
        </div>
        <Field label="按申请筛选（可选）">
          <select value={appId} onChange={e => setAppId(e.target.value)}>
            <option value="">全部申请</option>
            {s.applications.map(a => {
              const j = s.jobs.find(x => x.id === a.jobId)
              return <option key={a.id} value={a.id}>{a.id} · {j ? `${j.company} · ${j.title}` : a.jobId}</option>
            })}
          </select>
        </Field>
        {sessions && !sessions.ok && <div className="notice bad small">{sessions.error}</div>}
        {exerciseRead && !exerciseRead.ok && <div className="notice bad small">{exerciseRead.error}</div>}
      </div>

      <div className="grid cols-4">
        <div className="card stat"><div className="num">{assessmentCount}</div><div className="lbl">练习场次</div></div>
        <div className="card stat"><div className="num">{answeredTotal}</div><div className="lbl">已答题目</div></div>
        <div className="card stat"><div className="num">{combinedAverage ?? '—'}</div><div className="lbl">平均分（面试+练习）</div></div>
        <div className="card stat"><div className="num">{combinedTopics.length}</div><div className="lbl">薄弱知识点</div></div>
      </div>

      {combinedTopics.length === 0 ? (
        <div className="card">
          <Empty text="当前空间还没有可汇总的薄弱知识点；先完成一场模拟面试或一组原创练习。" />
          <div className="row">
            <a className="btn primary sm" href="#/interview">去模拟面试</a>
            <a className="btn sm" href="#/resume/audit">先做简历诊断</a>
          </div>
        </div>
      ) : (
        <div className="card">
          <div className="row spread">
            <h3>薄弱知识点与复习建议</h3>
            <span className="small muted">{latestAt ? `最近记录 ${fmt(latestAt)}` : ''}</span>
          </div>
          <div className="small muted" style={{ marginBottom: 8 }}>薄弱点来自模拟面试复盘与原创练习错题，本地汇总，不代表企业测评结论。</div>
          <div className="grid">
            {combinedTopics.map(t => (
              <div key={t.gap} className="card" style={{ margin: 0 }}>
                <div className="row spread">
                  <b>{t.gap}</b>
                  <Badge tone="warn">出现 {t.count} 次</Badge>
                </div>
                <div className="small muted">{t.jobLabels.join('；')}{t.applicationIds.length ? ` · 申请 ${t.applicationIds.join('、')}` : ''}</div>
                {t.drills.length > 0 && (
                  <ul className="clean small" style={{ marginTop: 6 }}>
                    {t.drills.map((d, i) => <li key={i}>复习：{d}</li>)}
                  </ul>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="card">
        <h3>模拟面试记录</h3>
        {filtered.length === 0 ? (
          <Empty text="当前筛选下没有模拟面试记录。面试与原创练习记录均独立存储，不写入 ProfileFact / ResumeVersion / Application。" />
        ) : (
          <ul className="clean small">
            {filtered.slice(0, 12).map(x => {
              const j = s.jobs.find(y => y.id === x.jobId)
              const gaps = x.review?.knowledgeGaps.length ? x.review.knowledgeGaps : x.knowledgeGaps
              const href = `#/interview/app=${x.applicationId}&job=${x.jobId}&resume=${x.resumeVersionId}`
              return (
                <li key={x.sessionId}>
                  <a className="link" href={href}>{j ? `${j.company} · ${j.title}` : x.jobId}</a>
                  {' '}· {practiceModeLabel(x.mode)} · {x.feedback.overall} 分 · {x.answers.length}/{x.maxTurns} 题 · {fmt(x.completedAt ?? x.startedAt)}
                  {x.isDemo && <> <DemoTag /></>}
                  {gaps.length > 0 && <span className="muted"> · 薄弱：{gaps.slice(0, 4).join('、')}</span>}
                </li>
              )
            })}
          </ul>
        )}
        <div className="row" style={{ marginTop: 8 }}>
          <a className="btn sm" href="#/interview">打开模拟面试与复盘</a>
          <a className="btn sm" href="#/schedule/calendar">查看测评日程</a>
        </div>
      </div>
    </div>
  )
}
