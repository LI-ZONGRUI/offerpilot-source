import { useEffect, useMemo, useRef, useState } from 'react'
import { useStorageMode, useStore } from '../../core/store'
import {
  appendPracticeAnswer,
  applyInterviewTurn,
  buildInterviewTurnPayload,
  buildPracticeQuestions,
  createPracticeSession,
  endPracticeSession,
  PRACTICE_DIFFICULTIES,
  PRACTICE_MODES,
  PRACTICE_STORAGE_KEY,
  practiceDifficultyLabel,
  practiceModeLabel,
  practiceAnswerProviderLabel,
  practiceProviderLabel,
  practiceProviderNote,
  summarizePracticeProviders,
  validatePracticeContext,
  type PracticeDifficulty,
  type PracticeMode,
  type PracticeProvider,
  type PracticeQuestion,
  type PracticeSession,
} from '../../core/practice'
import { loadPracticeSessions, practiceSessionSummary, savePracticeSession } from '../../core/practiceStore'
import { requestInterviewTurn } from '../../core/aiClient'
import { useAiStatus } from '../../core/aiStatusStore'
import { consumeQuota, trialMeta, useAiTrial } from '../../core/aiTrial'
import { AiTrialGate } from '../../components/AiTrialGate'
import { markPracticeReviewed } from '../../core/actions'
import { Badge, DemoTag, Empty } from '../../components/ui'

const GATEWAY = import.meta.env.VITE_AI_GATEWAY === 'functions'

type Engine = 'RULE' | 'AI'

function fmtTime(iso: string): string {
  try {
    return new Date(iso).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
  } catch {
    return iso
  }
}

function providerTone(p?: PracticeProvider): 'info' | 'warn' | 'muted' {
  return p === 'MODEL' ? 'info' : p === 'MOCK' ? 'warn' : 'muted'
}

export function MockInterview({ context }: { context?: string }) {
  const s = useStore()
  const storageMode = useStorageMode()
  const { status: aiStatus, loaded: aiLoaded, refresh: refreshAi } = useAiStatus()
  const trial = useAiTrial(GATEWAY)
  const params = useMemo(() => new URLSearchParams((context ?? '').replace(/^\?/, '')), [context])
  const contextAppId = params.get('app') ?? ''
  const contextJobId = params.get('job') ?? ''
  const contextResumeId = params.get('resume') ?? ''
  const contextReviewId = params.get('review') ?? ''

  const apps = useMemo(() => s.applications.filter(a => {
    if (!a.resumeVersionId) return false
    return s.jobs.some(j => j.id === a.jobId) && s.versions.some(v => v.id === a.resumeVersionId)
  }), [s.applications, s.jobs, s.versions])

  const [selectedAppId, setSelectedAppId] = useState(() => (
    contextAppId && apps.some(a => a.id === contextAppId) ? contextAppId : apps[0]?.id ?? ''
  ))
  const [mode, setMode] = useState<PracticeMode>('business')
  const [difficulty, setDifficulty] = useState<PracticeDifficulty>('standard')
  const [engine, setEngine] = useState<Engine>('AI')
  const [session, setSession] = useState<PracticeSession | null>(null)
  const [fallbackQueue, setFallbackQueue] = useState<PracticeQuestion[]>([])
  const [draft, setDraft] = useState('')
  const [message, setMessage] = useState('')
  const [aiError, setAiError] = useState('')
  const [busy, setBusy] = useState(false)
  const submitting = useRef(false)
  const [history, setHistory] = useState<PracticeSession[]>([])
  const [historyError, setHistoryError] = useState('')
  const [openHistory, setOpenHistory] = useState<string | null>(contextReviewId || null)

  const refreshHistory = () => {
    const r = loadPracticeSessions()
    setHistory(r.sessions)
    setHistoryError(r.error ?? '')
  }
  useEffect(() => { refreshHistory() }, [])
  useEffect(() => { if (contextReviewId) setOpenHistory(contextReviewId) }, [contextReviewId])

  useEffect(() => {
    if (contextAppId && apps.some(a => a.id === contextAppId)) setSelectedAppId(contextAppId)
  }, [contextAppId, apps])

  useEffect(() => {
    // 服务端确认不可用时才回落；首次挂载的 null 不清掉用户默认的 AI 选择。
    if (aiLoaded && !aiStatus) setEngine('RULE')
  }, [aiLoaded, aiStatus])

  const contextValidation = contextAppId
    ? validatePracticeContext(s, {
      applicationId: contextAppId,
      jobId: contextJobId || undefined,
      resumeVersionId: contextResumeId || undefined,
    })
    : null
  const selectedApp = s.applications.find(a => a.id === selectedAppId)
  const selectedValidation = selectedApp
    ? validatePracticeContext(s, {
      applicationId: selectedApp.id,
      jobId: selectedApp.jobId,
      resumeVersionId: selectedApp.resumeVersionId ?? undefined,
    })
    : null
  const currentQuestion = session ? session.questions[session.answers.length] : undefined
  const completed = !!session && (!!session.completedAt || session.answers.length >= session.maxTurns)
  const lastAnswer = session?.answers[session.answers.length - 1]
  const demoSpace = storageMode === 'demo'
  const visibleHistory = history.filter(h => h.isDemo === demoSpace)
  const aiGateReason = !GATEWAY || engine === 'RULE'
    ? ''
    : !trial.quota?.claimed
      ? '请先领取一次性免费体验。'
      : !aiStatus
        ? aiLoaded ? '智能服务暂不可用，可切换本地规则继续。' : '正在检测智能服务，请稍候。'
        : aiStatus.mode === 'unavailable'
          ? '智能服务当前不可用，可切换本地规则继续。'
          : aiStatus.mode === 'real' && !trial.quota.modelAuthorized
            ? '请先独立授权模型出站上下文。'
            : aiStatus.mode === 'real' && trial.quota.remaining <= 0
              ? '共享模型额度已用完，可继续使用本地规则。'
              : ''

  const plannedProvider: PracticeProvider = engine === 'RULE'
    ? 'RULE'
    : aiStatus?.mode === 'real' ? 'MODEL' : aiStatus?.mode === 'mock' ? 'MOCK' : 'RULE'
  const plannedLabel = practiceProviderLabel(plannedProvider)
  const sessionProviderSummary = session ? summarizePracticeProviders(session) : null
  const hasAnswered = !!session?.answers.length
  const displayLabel = hasAnswered && sessionProviderSummary ? sessionProviderSummary.label : plannedLabel
  const displayTone = hasAnswered && sessionProviderSummary ? sessionProviderSummary.tone : providerTone(plannedProvider)
  const displayNote = hasAnswered && sessionProviderSummary ? sessionProviderSummary.note : practiceProviderNote(plannedProvider)

  const jobOf = (sess: PracticeSession | null) => sess ? s.jobs.find(j => j.id === sess.jobId) : undefined
  const versionOf = (sess: PracticeSession | null) => sess ? s.versions.find(v => v.id === sess.resumeVersionId) : undefined

  const finishIfDone = (sess: PracticeSession): PracticeSession => {
    if (!sess.completedAt) return sess
    return endPracticeSession(sess, { job: jobOf(sess) })
  }

  const persist = (sess: PracticeSession, prefix: string) => {
    const saved = savePracticeSession(sess)
    setSession(sess)
    setMessage(saved.ok ? `${prefix}已保存到独立练习记录。` : `${prefix}，但记录未保存：${saved.error}`)
    refreshHistory()
  }

  const start = () => {
    if (aiGateReason) {
      setMessage(aiGateReason)
      return
    }
    if (!selectedValidation || !selectedValidation.ok) {
      setMessage(selectedValidation?.error ?? '请选择一条已绑定岗位简历的申请。')
      return
    }
    const all = buildPracticeQuestions(selectedValidation.context.job, selectedValidation.context.version, mode)
    // AI 模式从规则首题起步，后续由模型根据回答动态追问；规则模式保留固定 5 题。
    const questions = engine === 'AI' ? all.slice(0, 1) : all
    const next = createPracticeSession({
      context: selectedValidation.context,
      mode,
      questions,
      provider: plannedProvider,
      difficulty,
      maxTurns: 5,
    })
    setFallbackQueue(all)
    setDraft('')
    setAiError('')
    setSession(next)
    const saved = savePracticeSession(next)
    setMessage(saved.ok
      ? `练习已开始（${plannedLabel}）并保存；每题提交后更新练习记录。`
      : `练习开始，但记录未保存：${saved.error}`)
    refreshHistory()
  }

  const localTurn = (sess: PracticeSession, question: PracticeQuestion, text: string): PracticeSession => {
    const updated = appendPracticeAnswer(sess, { questionId: question.id, text })
    if (sess.provider !== 'RULE' && !updated.completedAt) {
      const next = fallbackQueue[updated.answers.length]
      if (next) {
        updated.questions = [...updated.questions, { ...next, id: `q${updated.questions.length + 1}`, source: 'RULE' }]
      }
    }
    return finishIfDone(updated)
  }

  const submit = async () => {
    if (!session || !currentQuestion || !draft.trim() || busy || submitting.current) return
    const question = currentQuestion
    const text = draft
    const useLocalFallback = (reason: string) => {
      setAiError(`${reason}。本题已改用本地规则评分，未自动重试。`)
      const updated = localTurn(session, question, text)
      setDraft('')
      setMessage('本题已按本地规则完成并保存。')
      setSession(updated)
      const saved = savePracticeSession(updated)
      if (!saved.ok) setMessage(`本题已按本地规则完成，但记录未保存：${saved.error}`)
      refreshHistory()
    }
    if (session.provider === 'RULE' || !aiStatus || (GATEWAY && aiGateReason)) {
      useLocalFallback(session.provider === 'RULE' ? '当前为本地规则模式' : aiGateReason || '智能服务暂不可用')
      return
    }

    const job = jobOf(session)
    const version = versionOf(session)
    if (!job || !version) {
      useLocalFallback('岗位或简历版本记录缺失')
      return
    }

    submitting.current = true
    setBusy(true)
    setAiError('')
    try {
      const payload = buildInterviewTurnPayload(session, job, version, { question: question.text, answer: text })
      const r = await requestInterviewTurn(
        payload,
        GATEWAY ? trialMeta('interview') : undefined,
        GATEWAY ? crypto.randomUUID() : undefined,
      )
      void refreshAi()
      if (GATEWAY) {
        if (r.ok && 'quota' in r.data) consumeQuota(r.data.quota)
        else void trial.refresh()
      }
      if (!r.ok || !r.data.evaluation) {
        useLocalFallback(r.ok ? (r.data.error ?? '未返回有效评价') : r.error)
        return
      }
      const provider: PracticeProvider = r.data.mode === 'real' ? 'MODEL' : 'MOCK'
      const ev = r.data.evaluation
      const nq = r.data.nextQuestion
      const nextQuestion: PracticeQuestion | null = nq
        ? {
          id: 'next',
          text: nq.text,
          focus: nq.focus,
          source: provider,
          ...(nq.factId ? { factId: nq.factId } : {}),
          ...(nq.factRevision !== null ? { factRevision: nq.factRevision } : {}),
        }
        : null
      const updated = applyInterviewTurn(session, {
        questionId: question.id,
        text,
        provider,
        evaluation: {
          score: ev.score,
          checks: [],
          issues: ev.issues,
          summary: ev.summary,
          strengths: ev.strengths,
          knowledgeGaps: ev.knowledgeGaps,
          suggestions: ev.suggestions,
        },
        nextQuestion,
        shouldEnd: r.data.shouldEnd,
      })
      const withReview = finishIfDone(updated)
      setDraft('')
      persist(withReview, `本题已由${practiceProviderLabel(provider)}评价并`)
    } catch {
      useLocalFallback('智能服务响应异常')
      if (GATEWAY) void trial.refresh()
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }

  const endNow = () => {
    if (!session) return
    const ended = endPracticeSession(session, { job: jobOf(session) })
    setDraft('')
    persist(ended, '面试已结束，复习清单已本地汇总并')
  }

  const reset = () => {
    setSession(null)
    setDraft('')
    setMessage('')
    setAiError('')
    setFallbackQueue([])
    refreshHistory()
  }

  return (
    <div>
      <div className="row spread gj-module-head">
        <div>
          <h2>模拟面试</h2>
          <div className="small muted">从真实 Application 进入，读取其实际绑定的 Job 与冻结 ResumeVersion。</div>
        </div>
        <div className="gj-head-right">
          <Badge tone={displayTone}>{displayLabel}</Badge>
          <a className="btn sm" href="#/assessment">网申测评</a>
          <a className="btn sm primary" href="#/schedule/kanban">查看申请看板</a>
        </div>
      </div>

      {GATEWAY && <AiTrialGate />}

      <div className="notice warn">
        <b>{displayLabel}</b>：{displayNote}
        {' '}基础练习完全离线；智能模式下每题最多一次请求，失败改用基础规则，不冒充智能生成。
      </div>

      {contextValidation && !contextValidation.ok && (
        <div className="notice bad">
          <b>入口上下文校验失败，未开始练习。</b>
          <div className="small">{contextValidation.error}</div>
        </div>
      )}

      {!session && (
        <>
          <div className="card">
            <h3>1. 选择申请</h3>
            {apps.length ? (
              <>
                <label className="form-field">
                  <span className="form-label">申请（必须已绑定该岗位的简历版本）</span>
                  <select value={selectedAppId} onChange={e => { setSelectedAppId(e.target.value); setMessage('') }}>
                    {apps.map(a => {
                      const job = s.jobs.find(j => j.id === a.jobId)
                      const v = s.versions.find(x => x.id === a.resumeVersionId)
                      return (
                        <option key={a.id} value={a.id}>
                          {job?.company ?? '关联企业'} · {job?.title ?? '关联岗位'} · {v?.name ?? '关联版本'}
                          {a.isDemo ? '（示例）' : ''}
                        </option>
                      )
                    })}
                  </select>
                </label>
                {selectedValidation && !selectedValidation.ok && (
                  <div className="notice bad small">{selectedValidation.error}</div>
                )}
                {selectedValidation?.ok && (
                  <div className="small muted">
                    将使用 {selectedValidation.context.job.company} · {selectedValidation.context.job.title} 与版本
                    「{selectedValidation.context.version.name}」。三者绑定关系已校验。
                  </div>
                )}
              </>
            ) : <Empty text="暂无已绑定岗位简历的申请。请先在投后日程或定制简历中创建申请。" />}
          </div>

          <div className="card">
            <h3>2. 面试设置</h3>
            <div className="row">
              {PRACTICE_MODES.map(m => (
                <button
                  key={m.key}
                  className={`btn sm${mode === m.key ? ' primary' : ''}`}
                  onClick={() => setMode(m.key)}
                  title={m.focus}
                >
                  {m.label}
                </button>
              ))}
            </div>
            <div className="row" style={{ marginTop: 10 }}>
              {PRACTICE_DIFFICULTIES.map(d => (
                <button
                  key={d.key}
                  className={`btn sm${difficulty === d.key ? ' primary' : ''}`}
                  onClick={() => setDifficulty(d.key)}
                  title={d.focus}
                >
                  {d.label}
                </button>
              ))}
            </div>
            <div className="row" style={{ marginTop: 10 }}>
              <button className={`btn sm${engine === 'RULE' ? ' primary' : ''}`} onClick={() => setEngine('RULE')}>本地规则</button>
              <button className={`btn sm${engine === 'AI' ? ' primary' : ''}`} onClick={() => setEngine('AI')} disabled={!aiStatus}>智能面试</button>
              {aiStatus
                ? <span className="small muted">{aiStatus.mode === 'real' ? '智能面试已就绪' : '示例对话 · 未调用模型'}</span>
                : aiLoaded && <Badge tone="warn">智能面试暂不可用，仅基础练习可用</Badge>}
            </div>
            <div className="small muted" style={{ marginTop: 8 }}>
              模式：{practiceModeLabel(mode)} · 难度：{practiceDifficultyLabel(difficulty)} · 最多 5 题
              {engine === 'AI' && ' · 首题由本地规则生成，后续题目会结合上一轮回答动态追问'}
            </div>
            {aiGateReason && <div className="notice warn small">{aiGateReason}</div>}
            <div className="row" style={{ marginTop: 10 }}>
              <button className="btn primary" disabled={!selectedValidation?.ok || activeInvalid(selectedValidation) || !!aiGateReason} onClick={start}>
                开始模拟面试
              </button>
              <span className="small muted">{plannedLabel}。</span>
            </div>
          </div>

          <HistorySection
            sessions={visibleHistory}
            demoSpace={demoSpace}
            error={historyError}
            openId={openHistory}
            onToggle={id => setOpenHistory(prev => prev === id ? null : id)}
            reviewedIds={s.workflowProgress?.reviewedPracticeSessionIds ?? []}
            onReviewed={markPracticeReviewed}
            jobLabel={jobId => {
              const job = s.jobs.find(j => j.id === jobId)
              return job ? `${job.company} · ${job.title}` : jobId
            }}
          />
        </>
      )}

      {session && (
        <>
          <div className="card">
            <div className="row spread">
              <div>
                <h3>{practiceModeLabel(session.mode)} · {practiceDifficultyLabel(session.difficulty)}</h3>
                <div className="small muted">
                  {s.jobs.find(j => j.id === session.jobId)?.title ?? '关联岗位'} · {s.versions.find(v => v.id === session.resumeVersionId)?.name ?? '关联版本'} · {session.isDemo ? '示例空间' : '个人空间'} · {
                    session.answers.length
                      ? summarizePracticeProviders(session).label
                      : `尚未产生回答 · 预计 ${practiceProviderLabel(session.provider)}`
                  }
                </div>
              </div>
              <div className="row">
                <Badge tone="info">{session.answers.length}/{session.maxTurns} 题</Badge>
                <button className="btn sm" onClick={reset} disabled={busy}>返回设置</button>
              </div>
            </div>
            <div className="bar-track" style={{ marginTop: 10 }}>
              <div className="bar-fill" style={{ width: `${Math.min(100, (session.answers.length / session.maxTurns) * 100)}%` }} />
            </div>
          </div>

          {aiError && <div className="notice bad small">{aiError}</div>}

          {!completed && currentQuestion && (
            <div className="card">
              <div className="row spread">
                <h3>第 {session.answers.length + 1} 题</h3>
                <div className="row" style={{ gap: 6 }}>
                  <Badge tone="muted">{currentQuestion.focus}</Badge>
                  <Badge tone={providerTone(currentQuestion.source)}>{practiceProviderLabel(currentQuestion.source)}出题</Badge>
                </div>
              </div>
              <div style={{ marginTop: 8, fontSize: 15 }}>{currentQuestion.text}</div>
              {currentQuestion.factId && (
                <div className="evidence" style={{ marginTop: 8 }}>
                  关联经历：<b>{s.facts.find(f => f.id === currentQuestion.factId)?.title ?? '相关经历'}</b>
                </div>
              )}
              <label className="form-field" style={{ marginTop: 12 }}>
                <span className="form-label">
                  {session.provider === 'RULE' ? '你的回答（基础规则评分，不会发送到外部）' : '你的回答（提交后最多一次智能请求，不自动重试）'}
                </span>
                <textarea
                  rows={7}
                  value={draft}
                  disabled={busy}
                  onChange={e => setDraft(e.target.value)}
                  placeholder="按背景-任务-行动-结果回答；没有数据请明确说 [待补充]。"
                />
              </label>
              <div className="row">
                <button className="btn primary" disabled={!draft.trim() || busy} onClick={() => void submit()}>
                  {busy ? '等待本轮评价…' : session.answers.length + 1 >= session.maxTurns ? '提交并完成' : '提交本题'}
                </button>
                <button className="btn sm ghost" onClick={endNow} disabled={busy || !session.answers.length}>提前结束并生成复习</button>
                <span className="small muted">
                  {session.provider === 'RULE' ? '提交后立即用本地规则给出检查。' : `${practiceProviderLabel(session.provider)}评价；失败会自动降级为本地规则。`}
                </span>
              </div>
              {lastAnswer && (
                <EvaluationCard answer={lastAnswer} />
              )}
            </div>
          )}

          {completed && (
            <ReviewCard session={session} onRestart={reset} />
          )}
        </>
      )}

      {message && <div className="notice info small">{message}</div>}
    </div>
  )
}

function activeInvalid(v: ReturnType<typeof validatePracticeContext> | null): boolean {
  return !!v && !v.ok
}

function EvaluationCard({ answer }: { answer: PracticeSession['answers'][number] }) {
  const ev = answer.evaluation
  const provider = answer.provider
  return (
    <div className="notice info" style={{ marginTop: 12 }}>
      <div className="row spread">
        <div className="row" style={{ gap: 6 }}>
          <b>上一题即时反馈</b>
          <Badge tone={providerTone(provider)}>{practiceAnswerProviderLabel(provider)}</Badge>
        </div>
        <Badge tone={ev.score >= 70 ? 'ok' : ev.score >= 50 ? 'warn' : 'bad'}>{ev.score} 分</Badge>
      </div>
      <div className="small">{answer.text}</div>
      <div className="small" style={{ marginTop: 4 }}>{ev.summary}</div>
      {ev.checks.length > 0 && (
        <ul className="clean small">
          {ev.checks.map(c => <li key={c.label}>· {c.pass ? '✓' : '×'} {c.label}：{c.hint}</li>)}
        </ul>
      )}
      {!!ev.strengths?.length && <div className="small" style={{ marginTop: 6 }}><b>亮点</b>：{ev.strengths.join('；')}</div>}
      {!!ev.issues.length && (
        <div className="small" style={{ marginTop: 4 }}>
          <b>问题与遗漏</b>
          <ul className="clean small">{ev.issues.map(x => <li key={x}>· {x}</li>)}</ul>
        </div>
      )}
      {!!ev.knowledgeGaps?.length && <div className="small" style={{ marginTop: 4 }}><b>知识薄弱点</b>：{ev.knowledgeGaps.join('、')}</div>}
      {!!ev.suggestions?.length && (
        <div className="small" style={{ marginTop: 4 }}>
          <b>改进建议</b>
          <ul className="clean small">{ev.suggestions.map(x => <li key={x}>· {x}</li>)}</ul>
        </div>
      )}
    </div>
  )
}

function ReviewCard({ session, onRestart }: { session: PracticeSession; onRestart: () => void }) {
  const s = useStore()
  const [marked, setMarked] = useState(false)
  const reviewed = marked || !!s.workflowProgress?.reviewedPracticeSessionIds?.includes(session.sessionId)
  const review = session.review
  const providerSummary = summarizePracticeProviders(session)
  return (
    <div className="card">
      <div className="row spread">
        <h3>面试复习</h3>
        <div className="row" style={{ gap: 6 }}>
          <Badge tone={providerSummary.tone}>{providerSummary.label}</Badge>
          <Badge tone={session.feedback.overall >= 70 ? 'ok' : session.feedback.overall >= 50 ? 'warn' : 'bad'}>{session.feedback.overall} 分</Badge>
          <Badge tone="muted">本地汇总 · 未额外调用智能服务</Badge>
        </div>
      </div>
      <div className="notice info">{review?.summary ?? session.feedback.summary}</div>
      {review && (
        <>
          <div className="small" style={{ marginTop: 8 }}>
            <b>知识薄弱点（{review.knowledgeGaps.length}）</b>
            {review.knowledgeGaps.length
              ? <div>{review.knowledgeGaps.join('、')}</div>
              : <div className="muted">未识别到薄弱点。</div>}
          </div>
          <div className="small" style={{ marginTop: 8 }}><b>复习顺序</b>：{review.reviewOrder.join(' → ') || '无'}</div>
          {review.drills.length > 0 && (
            <ul className="clean small" style={{ marginTop: 6 }}>
              {review.drills.map(d => <li key={d.gap}>· <b>{d.gap}</b>：{d.question}</li>)}
            </ul>
          )}
        </>
      )}
      <h4 style={{ marginTop: 12 }}>逐题回顾</h4>
      <ul className="clean">
        {session.questions.slice(0, session.answers.length).map((q, i) => {
          const a = session.answers.find(x => x.questionId === q.id)
          if (!a) return null
          return (
            <li key={q.id} className="fact-item">
              <div className="row spread">
                <b className="small">第 {i + 1} 题 · {q.focus}</b>
                <div className="row" style={{ gap: 6 }}>
                  <Badge tone={providerTone(a.provider)}>{practiceAnswerProviderLabel(a.provider)}</Badge>
                  <Badge tone={a.evaluation.score >= 70 ? 'ok' : a.evaluation.score >= 50 ? 'warn' : 'bad'}>{a.evaluation.score} 分</Badge>
                </div>
              </div>
              <div className="small" style={{ marginTop: 4 }}>{q.text}</div>
              <div className="small muted" style={{ marginTop: 4 }}>你的回答：{a.text}</div>
              <div className="small" style={{ marginTop: 4 }}>{a.evaluation.summary}</div>
              {!!a.evaluation.issues.length && (
                <ul className="clean small muted">{a.evaluation.issues.map(x => <li key={x}>· {x}</li>)}</ul>
              )}
            </li>
          )
        })}
      </ul>
      <div className="row" style={{ marginTop: 8 }}>
        <button className="btn primary" onClick={onRestart}>再练一场</button>
        {reviewed
          ? <a className="btn" href="#/schedule/dashboard">查看下一步</a>
          : <button className="btn" onClick={() => { markPracticeReviewed(session.sessionId); setMarked(true) }}>标记复盘已查看</button>}
        <a className="btn" href="#/resume/audit">回去做简历诊断 →</a>
      </div>
      {reviewed && <div className="notice ok small" style={{ marginTop: 8 }}>复盘已标记为已查看；下一步推荐会继续前进。</div>}
    </div>
  )
}

function HistorySection({ sessions, demoSpace, error, openId, onToggle, reviewedIds, onReviewed, jobLabel }: {
  sessions: PracticeSession[]
  demoSpace: boolean
  error: string
  openId: string | null
  onToggle: (id: string) => void
  reviewedIds: string[]
  onReviewed: (id: string) => void
  jobLabel: (jobId: string) => string
}) {
  return (
    <div className="card">
      <div className="row spread">
        <h3>练习记录</h3>
        <Badge tone="muted">{demoSpace ? '演示空间' : '个人空间'} · 独立存储</Badge>
      </div>
      <div className="small muted">存储在 {PRACTICE_STORAGE_KEY}，不写入核心 AppState，也不参与 demo/personal 迁移。</div>
      {error && <div className="notice bad small">{error}</div>}
      {sessions.length ? (
        <div style={{ marginTop: 8 }}>
          {sessions.slice(0, 8).map(h => {
            const providerSummary = summarizePracticeProviders(h)
            return (
            <div className="fact-item" key={h.sessionId}>
              <div className="row spread">
                <div className="row" style={{ gap: 6 }}>
                  <b className="small">{jobLabel(h.jobId)}</b>
                  <Badge tone="muted">{practiceModeLabel(h.mode)}</Badge>
                  <Badge tone={providerSummary.tone}>{providerSummary.label}</Badge>
                  {h.isDemo && <DemoTag />}
                </div>
                <span className="small muted">{practiceSessionSummary(h)}</span>
              </div>
              <div className="row spread" style={{ marginTop: 4 }}>
                <span className="small muted">{fmtTime(h.startedAt)} · {h.maxTurns} 题上限</span>
                <button className="btn sm ghost" onClick={() => onToggle(h.sessionId)}>
                  {openId === h.sessionId ? '收起' : '查看问答与复习'}
                </button>
              </div>
              {openId === h.sessionId && (
                <div className="notice" style={{ marginTop: 6 }}>
                  {h.review ? (
                    <>
                      <div className="small">{h.review.summary}</div>
                      <div className="small" style={{ marginTop: 4 }}><b>薄弱点</b>：{h.review.knowledgeGaps.join('、') || '无'}</div>
                      {h.review.drills.length > 0 && (
                        <ul className="clean small">{h.review.drills.map(d => <li key={d.gap}>· <b>{d.gap}</b>：{d.question}</li>)}</ul>
                      )}
                    </>
                  ) : <div className="small muted">该场次未生成复习清单。</div>}
                  {h.answers.length > 0 && (
                    <ul className="clean small" style={{ marginTop: 4 }}>
                      {h.answers.map(a => {
                        const q = h.questions.find(x => x.id === a.questionId)
                        return (
                          <li key={a.questionId}>
                            · {q ? q.text : a.questionId} · {a.evaluation.score} 分 · {practiceAnswerProviderLabel(a.provider)}
                          </li>
                        )
                      })}
                    </ul>
                  )}
                  {h.completedAt && (
                    <div className="row" style={{ marginTop: 6 }}>
                      {reviewedIds.includes(h.sessionId)
                        ? <a className="btn sm" href="#/schedule/dashboard">查看下一步</a>
                        : <button className="btn sm" onClick={() => onReviewed(h.sessionId)}>标记复盘已查看</button>}
                    </div>
                  )}
                </div>
              )}
            </div>
            )
          })}
        </div>
      ) : <Empty text="当前空间还没有练习记录。" />}
    </div>
  )
}