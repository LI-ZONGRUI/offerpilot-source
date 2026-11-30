// 原创模拟练习：本地确定性评分，不调用模型；记录独立存储并按 demo/personal 隔离。
import { useEffect, useMemo, useState } from 'react'
import { useStore } from '../../core/store'
import { markExerciseReviewed } from '../../core/actions'
import { Badge, DemoTag } from '../../components/ui'
import {
  EXERCISE_TRACKS,
  exerciseTrackLabel,
  questionsForTrack,
  type ExerciseTrack,
} from '../../core/exerciseBank'
import {
  buildExerciseAttempt,
  exerciseStats,
  gradeExercise,
  recommendExercises,
  type ExerciseAttempt,
  type ExerciseRecommendation,
} from '../../core/exercise'
import {
  attemptsForSpace,
  loadExerciseAttempts,
  saveExerciseAttempt,
} from '../../core/exerciseStore'

type Phase = 'idle' | 'active' | 'result'

export function ExercisePractice(props: {
  weakTopics: string[]
  isDemo: boolean
  onSaved?: () => void
  reviewAttemptId?: string
}) {
  const s = useStore()
  const [track, setTrack] = useState<ExerciseTrack>('agent')
  const [phase, setPhase] = useState<Phase>('idle')
  const [activeIds, setActiveIds] = useState<string[]>([])
  const [responses, setResponses] = useState<Record<string, number>>({})
  const [startedAt, setStartedAt] = useState('')
  const [result, setResult] = useState<ExerciseAttempt | null>(null)
  const [message, setMessage] = useState('')
  const [attempts, setAttempts] = useState<ExerciseAttempt[]>([])
  const [marked, setMarked] = useState(false)

  const refresh = () => {
    const loaded = loadExerciseAttempts()
    setAttempts(loaded.ok ? loaded.attempts : [])
    if (!loaded.ok) setMessage(loaded.error ?? '练习记录读取失败。')
  }
  useEffect(refresh, [props.isDemo])

  useEffect(() => {
    if (!props.reviewAttemptId) return
    const attempt = attempts.find(a => a.attemptId === props.reviewAttemptId && a.isDemo === props.isDemo)
    if (!attempt) return
    setTrack(attempt.track)
    setActiveIds(attempt.answers.map(a => a.questionId))
    setResponses(Object.fromEntries(attempt.answers.flatMap(a => a.selectedIndex === null ? [] : [[a.questionId, a.selectedIndex]])))
    setResult(attempt)
    setPhase('result')
    setMessage('正在查看已保存的练习复盘。')
  }, [attempts, props.reviewAttemptId, props.isDemo])

  const spaceAttempts = useMemo(() => attemptsForSpace(attempts, props.isDemo), [attempts, props.isDemo])
  const stats = useMemo(() => exerciseStats(spaceAttempts), [spaceAttempts])
  const questions = useMemo(() => {
    if (activeIds.length) {
      const allowed = new Set(activeIds)
      return questionsForTrack(track).filter(q => allowed.has(q.id))
    }
    return questionsForTrack(track)
  }, [track, activeIds])

  const recAgent = useMemo(() => recommendExercises({
    weakTopics: props.weakTopics, attempts: spaceAttempts, track: 'agent', limit: 4,
  }), [props.weakTopics, spaceAttempts])
  const recBa = useMemo(() => recommendExercises({
    weakTopics: props.weakTopics, attempts: spaceAttempts, track: 'ba', limit: 4,
  }), [props.weakTopics, spaceAttempts])

  const answeredCount = questions.filter(q => responses[q.id] !== undefined).length

  function start(nextTrack: ExerciseTrack, ids?: string[]) {
    setTrack(nextTrack)
    setActiveIds(ids ?? [])
    setResponses({})
    setResult(null)
    setMessage('')
    setStartedAt(new Date().toISOString())
    setPhase('active')
  }

  function submit() {
    if (answeredCount < questions.length) {
      setMessage('请先作答全部题目再提交。')
      return
    }
    const grade = gradeExercise(track, responses, questions.map(q => q.id))
    const attempt = buildExerciseAttempt(grade, { isDemo: props.isDemo, startedAt: startedAt || new Date().toISOString() })
    const saved = saveExerciseAttempt(attempt)
    setResult(attempt)
    setPhase('result')
    setMessage(saved.ok ? `已保存本次练习；错题 ${grade.wrongQuestionIds.length} 道进入本空间错题记录。` : `练习已完成，但保存失败：${saved.error}`)
    if (saved.ok) {
      refresh()
      props.onSaved?.()
    }
  }

  const recommendations = ([
    { track: 'agent', items: recAgent },
    { track: 'ba', items: recBa },
  ] satisfies { track: ExerciseTrack; items: ExerciseRecommendation[] }[]).filter(x => x.items.length > 0)
  const reviewed = !!result && (marked || !!s.workflowProgress?.reviewedExerciseAttemptIds?.includes(result.attemptId))

  return (
    <div className="card quiz-card">
      <div className="row spread">
        <div>
          <h3>原创模拟练习</h3>
          <div className="small muted">本地确定性评分 · 不调用模型 · 非企业官方测评真题</div>
        </div>
        <div className="row">
          <Badge tone="info">原创题</Badge>
          {props.isDemo && <DemoTag />}
        </div>
      </div>

      <div className="notice info small">
        题目为 OfferPilot 原创模拟练习，用于检查知识点与错题复盘，<b>不是企业笔试真题</b>，也不代表任何公司的测评结论。评分与解析均在本地完成。
      </div>

      <div className="row spread quiz-toolbar">
        <div className="seg" role="tablist" aria-label="练习方向">
          {EXERCISE_TRACKS.map(t => (
            <button key={t.key} type="button" className={track === t.key ? 'on' : ''}
              onClick={() => { setTrack(t.key); setPhase('idle'); setActiveIds([]); setResult(null); setMessage('') }}>
              {t.label}
            </button>
          ))}
        </div>
        <span className="small muted">
          本空间已练 {stats.attemptCount} 组{stats.averageScore !== null ? ` · 平均正确率 ${stats.averageScore}%` : ''}
        </span>
      </div>
      <div className="small muted quiz-focus">
        {EXERCISE_TRACKS.find(t => t.key === track)?.focus} · 共 {questionsForTrack(track).length} 题
      </div>

      {recommendations.length > 0 && phase !== 'active' && (
        <div className="quiz-reco">
          <b>根据面试薄弱点与错题推荐</b>
          {recommendations.map(group => (
            <div key={group.track} className="quiz-reco-group">
              <div className="row spread">
                <span>{exerciseTrackLabel(group.track)} · {group.items.length} 题</span>
                <button className="btn sm" type="button"
                  onClick={() => start(group.track, group.items.map(r => r.question.id))}>
                  练这组
                </button>
              </div>
              <ul className="clean small">
                {group.items.map(r => (
                  <li key={r.question.id}>
                    <span className="badge b-info">{r.question.tag}</span>{r.question.prompt}
                    <span className="muted">（{r.reasons.join('；')}）</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}

      {phase === 'idle' && (
        <div className="row quiz-start">
          <button className="btn primary" type="button" onClick={() => start(track)}>开始 {exerciseTrackLabel(track)} 练习</button>
          <span className="small muted">共 {questionsForTrack(track).length} 题，提交后立即评分并显示答案解析。</span>
        </div>
      )}

      {phase === 'active' && (
        <>
          <div className="row spread quiz-progress">
            <span className="small muted">已作答 {answeredCount}/{questions.length}</span>
            <button className="btn sm ghost" type="button" onClick={() => setPhase('idle')}>退出本次练习</button>
          </div>
          {questions.map((q, i) => (
            <div key={q.id} className="quiz-question">
              <div className="row">
                <span className="mono muted">{String(i + 1).padStart(2, '0')}</span>
                <Badge tone="info">{q.tag}</Badge>
              </div>
              <p className="quiz-prompt">{q.prompt}</p>
              <div className="quiz-options">
                {q.options.map((opt, idx) => (
                  <label key={idx} className={`quiz-option ${responses[q.id] === idx ? 'selected' : ''}`}>
                    <input type="radio" name={q.id} checked={responses[q.id] === idx}
                      onChange={() => setResponses(prev => ({ ...prev, [q.id]: idx }))} />
                    <span><b>{String.fromCharCode(65 + idx)}.</b> {opt}</span>
                  </label>
                ))}
              </div>
            </div>
          ))}
          <div className="row">
            <button className="btn primary" type="button" onClick={submit} disabled={answeredCount < questions.length}>
              提交并评分
            </button>
            <span className="small muted">未全部作答时不可提交。</span>
          </div>
        </>
      )}

      {phase === 'result' && result && (
        <div className="quiz-result">
          <div className="quiz-score">
            <div className="num">{result.score}</div>
            <div>
              <b>本次得分</b>
              <div className="small muted">答对 {result.correctCount}/{result.total} 题 · 错题 {result.wrongQuestionIds.length} 道</div>
            </div>
            <div className="quiz-score-actions">
              {result.wrongQuestionIds.length > 0 && (
                <button className="btn sm" type="button" onClick={() => start(result.track, result.wrongQuestionIds)}>错题重练</button>
              )}
              <button className="btn sm primary" type="button" onClick={() => start(result.track)}>再做一组</button>
              {reviewed
                ? <a className="btn sm" href="#/schedule/dashboard">查看下一步</a>
                : <button className="btn sm" type="button" onClick={() => { markExerciseReviewed(result.attemptId); setMarked(true) }}>标记复盘已查看</button>}
            </div>
          </div>
          {message && <div className={`notice small ${result ? 'ok' : 'warn'}`}>{message}</div>}
          {questions.map((q, i) => {
            const answer = result.answers.find(a => a.questionId === q.id)
            const selected = answer?.selectedIndex ?? null
            const wrong = !answer?.correct
            return (
              <div key={q.id} className={`quiz-question ${wrong ? 'is-wrong' : 'is-correct'}`}>
                <div className="row">
                  <span className="mono muted">{String(i + 1).padStart(2, '0')}</span>
                  <Badge tone="info">{q.tag}</Badge>
                  <Badge tone={wrong ? 'bad' : 'ok'}>{wrong ? '答错' : '答对'}</Badge>
                </div>
                <p className="quiz-prompt">{q.prompt}</p>
                <div className="quiz-options">
                  {q.options.map((opt, idx) => {
                    const isCorrect = idx === q.answerIndex
                    const isSelected = idx === selected
                    return (
                      <div key={idx} className={`quiz-option readonly ${isCorrect ? 'correct' : ''} ${isSelected && !isCorrect ? 'wrong' : ''}`}>
                        <span><b>{String.fromCharCode(65 + idx)}.</b> {opt}</span>
                        {isSelected && <span className="small">{isCorrect ? '你的选择 · 正确' : '你的选择'}</span>}
                        {!isSelected && isCorrect && <span className="small">正确答案</span>}
                      </div>
                    )
                  })}
                </div>
                <div className="quiz-explain"><b>解析：</b>{q.explanation}</div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
