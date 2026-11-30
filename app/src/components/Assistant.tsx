// 阶段10D：面向求职者的对话式助手。默认只展示业务语言与真实结果；
// 工具名、参数、账本等开发信息收进折叠的调试详情。所有执行仍由白名单工具完成。
import { useEffect, useRef, useState } from 'react'
import { getState, getStorageMode, newId, useStorageMode, useStore } from '../core/store'
import type { StorageMode } from '../core/store'
import { useAiStatus } from '../core/aiStatusStore'
import { buildAgentContext, planLocally, toolCatalogForModel, validateModelPlan } from '../core/agentPlanner'
import { requestAgentConversation, requestAgentPlan } from '../core/aiClient'
import { consumeQuota, trialMeta, useAiTrial } from '../core/aiTrial'
import { AiTrialGate } from './AiTrialGate'
import { resolveVersionFacts } from '../core/jobMatch'
import type { AgentConversationTurn, AgentToolObservation, ModelFactInput } from '../core/aiTypes'
import type { AgentPendingAction, AgentPlan, AgentPlanContext } from '../core/agentTypes'
import {
  RULE_SOURCE, buildReplyFromResults, clarificationPayload, contextActions, executeAgentPlan,
  getPageContext, homeActions, messagePayload, pageContextSignature, pendingActionStatus,
  pendingContextSignature, refusalPayload, resolveAction,
} from '../core/agentExperience'
import type {
  AssistantAction, AssistantIcon, AssistantPageContext, AssistantPayload, AssistantReply,
  ReplyChoice, ReplyChoicePrompt, ReplySection,
} from '../core/agentExperience'
import { navigate } from './ui'

type ResolvedMap = Record<string, 'accepted' | 'rejected' | 'stale'>
type ChatTurn =
  | { id: string; role: 'user'; text: string; at: number; binding?: string }
  | { id: string; role: 'assistant'; reply: AssistantReply; choices?: ReplyChoicePrompt; observations?: AgentToolObservation[]; at: number; binding?: string }

const GATEWAY = import.meta.env.VITE_AI_GATEWAY === 'functions'
const HISTORY: Record<StorageMode, ChatTurn[]> = { demo: loadTurns('demo'), personal: loadTurns('personal') }
const RESOLVED: Record<StorageMode, ResolvedMap> = { demo: loadMap('resolved', 'demo'), personal: loadMap('resolved', 'personal') }
const BINDING: Record<StorageMode, Record<string, string>> = { demo: loadMap('binding', 'demo'), personal: loadMap('binding', 'personal') }

function loadTurns(mode: StorageMode): ChatTurn[] {
  try {
    const value = JSON.parse(localStorage.getItem(`offerpilot.assistant.${mode}.turns`) ?? '[]') as unknown
    return Array.isArray(value) ? value.filter(turn => !!turn && typeof turn === 'object').slice(-60) as ChatTurn[] : []
  } catch { return [] }
}

function loadMap<T extends string>(kind: 'resolved' | 'binding', mode: StorageMode): Record<string, T> {
  try {
    const value = JSON.parse(localStorage.getItem(`offerpilot.assistant.${mode}.${kind}`) ?? '{}') as unknown
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
    return Object.fromEntries(Object.entries(value).filter(([, item]) => typeof item === 'string')) as Record<string, T>
  } catch { return {} }
}

function saveLocal(mode: StorageMode) {
  try {
    localStorage.setItem(`offerpilot.assistant.${mode}.turns`, JSON.stringify(HISTORY[mode].slice(-60)))
    localStorage.setItem(`offerpilot.assistant.${mode}.resolved`, JSON.stringify(RESOLVED[mode]))
    localStorage.setItem(`offerpilot.assistant.${mode}.binding`, JSON.stringify(BINDING[mode]))
  } catch { /* 存储失败不阻断当前对话 */ }
}

function turnId() { return newId('turn') }
function replyKey(turn: string, title: string) { return `${turn}::${title}` }

function versionForContext(state: ReturnType<typeof getState>, ctx: AssistantPageContext) {
  return ctx.version ?? (ctx.job
    ? state.versions.filter(version => version.jobId === ctx.job!.id).sort((a, b) => b.confirmedAt.localeCompare(a.confirmedAt))[0]
    : state.versions.filter(version => version.jobId === null).sort((a, b) => b.confirmedAt.localeCompare(a.confirmedAt))[0])
}

function conversationSignature(ctx: AssistantPageContext, space: StorageMode, versionId: string | null): string {
  return JSON.stringify({
    space, jobId: ctx.job?.id ?? null, versionId: ctx.version?.id ?? versionId,
    applicationId: ctx.application?.id ?? null,
  })
}

function choicePayload(prompt: ReplyChoicePrompt): AssistantPayload {
  return {
    reply: {
      id: '', kind: 'clarify', icon: 'plan', title: prompt.title ?? '请选择',
      sections: prompt.description ? [{ kind: 'text', text: prompt.description }] : [],
      links: [], source: RULE_SOURCE,
    },
    choices: prompt,
  }
}

function AsstIcon({ name, size = 18 }: { name: AssistantIcon; size?: number }) {
  const common = {
    width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
    stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const,
  }
  if (name === 'resume') return <svg {...common}><path d="M6 3h9l4 4v14H6z" /><path d="M14 3v5h5M9 12h7M9 16h5" /></svg>
  if (name === 'calendar') return <svg {...common}><rect x="4" y="5" width="16" height="15" rx="2" /><path d="M4 9h16M8 3v4M16 3v4M8 13h3v3H8z" /></svg>
  if (name === 'interview') return <svg {...common}><path d="M4 5h16v11H9l-4 4v-4H4z" /><path d="M8 9h8M8 12h5" /></svg>
  if (name === 'match') return <svg {...common}><circle cx="11" cy="11" r="7" /><path d="m8 11 2 2 4-4M16 16l4 4" /></svg>
  if (name === 'search') return <svg {...common}><circle cx="11" cy="11" r="6" /><path d="m16 16 4 4" /></svg>
  if (name === 'apply') return <svg {...common}><path d="M4 5h16v14H4z" /><path d="M4 8h16M8 12h8M8 15h5" /></svg>
  if (name === 'weak') return <svg {...common}><path d="M12 4 3 20h18z" /><path d="M12 9v5M12 17h.01" /></svg>
  if (name === 'profile') return <svg {...common}><circle cx="12" cy="8" r="3.5" /><path d="M5 20c.8-4 3.4-6 7-6s6.2 2 7 6" /></svg>
  if (name === 'versions') return <svg {...common}><path d="m12 3 8 4-8 4-8-4z" /><path d="m4 12 8 4 8-4M4 17l8 4 8-4" /></svg>
  if (name === 'job') return <svg {...common}><rect x="3" y="7" width="18" height="13" rx="2" /><path d="M9 7V4h6v3M3 12h18M10 12v2h4v-2" /></svg>
  return <svg {...common}><circle cx="12" cy="12" r="8" /><path d="m15 9-2 4-4 2 2-4z" /></svg>
}

function toneClass(tone?: string) {
  return tone ? ` t-${tone}` : ''
}

function Sections({ sections }: { sections: ReplySection[] }) {
  return (
    <>
      {sections.map((section, i) => {
        if (section.kind === 'text') {
          return <p key={i} className="asst-text">{section.text}</p>
        }
        if (section.kind === 'list') {
          return (
            <div key={i} className="asst-section">
              {section.title && <div className="asst-section-title">{section.title}</div>}
              <ul className={`asst-list${toneClass(section.tone)}`}>
                {(section.items ?? []).map((item, j) => <li key={j}>{item}</li>)}
              </ul>
            </div>
          )
        }
        if (section.kind === 'bars') {
          return (
            <div key={i} className="asst-section">
              {section.title && <div className="asst-section-title">{section.title}</div>}
              <div className="asst-bars">
                {(section.bars ?? []).map((bar, j) => (
                  <div className="asst-bar" key={j}>
                    <div className="asst-bar-head"><span>{bar.label}</span><b>{bar.value}</b></div>
                    <div className="asst-bar-track"><span style={{ width: `${Math.max(0, Math.min(100, bar.value))}%` }} /></div>
                    {bar.note && <div className="asst-bar-note">{bar.note}</div>}
                  </div>
                ))}
              </div>
            </div>
          )
        }
        return (
          <div key={i} className="asst-section">
            {section.title && <div className="asst-section-title">{section.title}</div>}
            <div className="asst-rows">
              {(section.rows ?? []).map((row, j) => {
                const body = (
                  <>
                    <span className="asst-row-main">
                      <span className="asst-row-primary">{row.primary}</span>
                      {row.secondary && <span className="asst-row-secondary">{row.secondary}</span>}
                      {row.meta && <span className="asst-row-meta">{row.meta}</span>}
                    </span>
                    {row.badge && <span className={`asst-row-badge${toneClass(row.tone)}`}>{row.badge}</span>}
                  </>
                )
                return row.href
                  ? <a key={j} className="asst-row is-link" href={row.href}>{body}</a>
                  : <div key={j} className={`asst-row${toneClass(row.tone)}`}>{body}</div>
              })}
            </div>
          </div>
        )
      })}
    </>
  )
}

function ReplyCard({
  reply, choices, resolved, running, onChoice, onAccept, onReject,
}: {
  reply: AssistantReply
  choices?: ReplyChoicePrompt
  resolved?: 'accepted' | 'rejected' | 'stale'
  running: boolean
  onChoice: (choice: ReplyChoice) => void
  onAccept: (pending: AgentPendingAction) => void
  onReject: (pending: AgentPendingAction) => void
}) {
  return (
    <div className={`asst-turn asst-assistant${reply.kind === 'error' || reply.kind === 'refused' ? ' is-alert' : ''}`}>
      <div className="asst-avatar"><AsstIcon name={reply.icon} size={16} /></div>
      <div className="asst-bubble">
        <div className="asst-reply-head">
          <b>{reply.title}</b>
          {reply.subtitle && <span>{reply.subtitle}</span>}
        </div>
        {reply.stats && reply.stats.length > 0 && (
          <div className="asst-stats">
            {reply.stats.map((stat, i) => (
              <div className={`asst-stat${toneClass(stat.tone)}`} key={i}>
                <b>{stat.value}</b><span>{stat.label}</span>
              </div>
            ))}
          </div>
        )}
        <Sections sections={reply.sections} />
        {choices && choices.options.length > 0 && (
          <div className="asst-choices">
            {choices.options.map((choice, i) => (
              <button
                key={`${choice.label}-${i}`}
                className="asst-choice"
                onClick={() => onChoice(choice)}
                disabled={running}
              >
                <span>{choice.label}</span>
                {choice.description && <small>{choice.description}</small>}
              </button>
            ))}
          </div>
        )}
        {reply.links.length > 0 && (
          <div className="asst-links">
            {reply.links.map((link, i) => (
              <a key={`${link.href}-${i}`} className={`asst-link${link.primary ? ' primary' : ''}`} href={link.href}>
                {link.label}
              </a>
            ))}
          </div>
        )}
        {reply.pending && (
          <div className="asst-pending">
            <div className="asst-pending-label">需要你确认后才会进入业务流程</div>
            {resolved === 'accepted' ? (
              <span className="asst-done ok">已打开对应页面，数据未被自动修改</span>
            ) : resolved === 'rejected' ? (
              <span className="asst-done muted">已取消，未做任何修改</span>
            ) : resolved === 'stale' ? (
              <span className="asst-done muted">岗位、版本或申请已变化，这次准备任务已失效；请基于当前页面重新发起。</span>
            ) : (
              <div className="asst-pending-actions">
                <button className="btn sm primary" onClick={() => onAccept(reply.pending!)} disabled={running}>
                  {reply.pending.acceptLabel}
                </button>
                <button className="btn sm ghost" onClick={() => onReject(reply.pending!)} disabled={running}>
                  暂不处理
                </button>
              </div>
            )}
          </div>
        )}
        {reply.note && <p className="asst-note">{reply.note}</p>}
        <div className="asst-source">{reply.source}</div>
      </div>
    </div>
  )
}

function actionPlace(pending: AgentPendingAction): string {
  if (pending.kind === 'RESUME_TAILORING') return '定制简历'
  if (pending.kind === 'NOTICE_EXTRACTION') return '通知解析'
  if (pending.kind === 'JOB_SEARCH') return '岗位搜索'
  if (pending.kind === 'APPLICATION_PREP') return '投递准备'
  return '模拟面试'
}

function actionDoneText(pending: AgentPendingAction): string {
  if (pending.kind === 'RESUME_TAILORING') return '已打开定制简历。接下来的逐条审核和保存需要你手动完成。'
  if (pending.kind === 'NOTICE_EXTRACTION') return '已打开通知解析。请核对原文并逐项确认，确认后才会写入日程。'
  if (pending.kind === 'JOB_SEARCH') return '已打开岗位搜索。检索与 JD 导入需要你手动完成，助手不会抓取网页。'
  if (pending.kind === 'APPLICATION_PREP') return '已打开投递准备。助手没有提交申请，也没有登录招聘账号。'
  return '已打开模拟面试。题目与作答由你在页面内完成。'
}

export function Assistant({ onClose }: { onClose?: () => void }) {
  const s = useStore()
  const storageMode = useStorageMode()
  const { status: aiStatus, loaded: aiLoaded, refresh: refreshAi } = useAiStatus()
  const trial = useAiTrial(GATEWAY)
  const [hash, setHash] = useState(location.hash)
  const [input, setInput] = useState('')
  const [mode, setMode] = useState<'rule' | 'ai'>('rule')
  const [running, setRunning] = useState(false)
  const submitting = useRef(false)
  const [turns, setTurns] = useState<ChatTurn[]>(() => HISTORY[getStorageMode()])
  const [resolved, setResolved] = useState<ResolvedMap>(() => RESOLVED[getStorageMode()])
  const scrollRef = useRef<HTMLDivElement | null>(null)
  // 每次页面上下文变化/新请求递增；旧异步结果序号不匹配时直接丢弃。
  const requestSeq = useRef(0)
  const prevMode = useRef<StorageMode>(storageMode)

  useEffect(() => {
    const h = () => {
      requestSeq.current += 1
      setHash(location.hash)
    }
    window.addEventListener('hashchange', h)
    return () => window.removeEventListener('hashchange', h)
  }, [])

  // 切换数据空间：作废上一空间所有未处理任务，并让在途异步结果失效（切回也不复活）。
  useEffect(() => {
    const prev = prevMode.current
    if (prev === storageMode) return
    requestSeq.current += 1
    const next = { ...RESOLVED[prev] }
    let changed = false
    for (const turn of HISTORY[prev]) {
      if (turn.role !== 'assistant' || !turn.reply.pending) continue
      const key = replyKey(turn.id, turn.reply.pending.title)
      if (!next[key]) { next[key] = 'stale'; changed = true }
    }
    if (changed) { RESOLVED[prev] = next; saveLocal(prev) }
    prevMode.current = storageMode
  }, [storageMode])

  useEffect(() => {
    setTurns(HISTORY[storageMode])
    setResolved(RESOLVED[storageMode])
  }, [storageMode])

  // 待确认任务一旦因岗位/版本/申请变化或离开原绑定上下文而失效，就永久失效。
  useEffect(() => {
    if (!turns.length || prevMode.current !== storageMode) return
    const current = getState()
    const ctxNow = getPageContext(location.hash, current)
    const sigNow = pendingContextSignature(ctxNow, storageMode)
    const next = { ...RESOLVED[storageMode] }
    let changed = false
    for (const turn of turns) {
      if (turn.role !== 'assistant' || !turn.reply.pending) continue
      const key = replyKey(turn.id, turn.reply.pending.title)
      if (next[key]) continue
      const bound = BINDING[storageMode][key]
      const status = pendingActionStatus(turn.reply.pending, ctxNow, current)
      if (status !== 'ok' || (bound && bound !== sigNow)) { next[key] = 'stale'; changed = true }
    }
    if (changed) { RESOLVED[storageMode] = next; saveLocal(storageMode); setResolved(next) }
  }, [turns, hash, s, storageMode])

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    if (running) {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
      return
    }
    const replies = el.querySelectorAll<HTMLElement>('.asst-turn.asst-assistant')
    const last = replies[replies.length - 1]
    if (!last) {
      el.scrollTo({ top: 0, behavior: 'smooth' })
      return
    }
    const lastRect = last.getBoundingClientRect()
    if (lastRect.height > el.clientHeight - 32) {
      const top = lastRect.top - el.getBoundingClientRect().top + el.scrollTop
      el.scrollTo({ top: Math.max(0, top), behavior: 'smooth' })
    } else {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
    }
  }, [turns, running])

  const ctx: AssistantPageContext = getPageContext(hash, s)
  const actions = contextActions(ctx, s)
  const home = homeActions()
  const planContext = (page: AssistantPageContext): AgentPlanContext => ({
    ...(page.job ? { jobId: page.job.id } : {}),
    ...(page.version ? { resumeVersionId: page.version.id } : {}),
    ...(page.application ? { applicationId: page.application.id } : {}),
  })

  const appendTurn = (turn: ChatTurn, target: StorageMode = storageMode) => {
    const next = [...HISTORY[target], turn]
    HISTORY[target] = next
    saveLocal(target)
    if (getStorageMode() === target) setTurns(next)
  }

  const addUser = (text: string, target: StorageMode = storageMode, binding?: string) => {
    appendTurn({ id: turnId(), role: 'user', text, at: Date.now(), binding }, target)
  }

  const addReply = (payload: AssistantPayload, target: StorageMode = storageMode, observations?: AgentToolObservation[], binding?: string) => {
    const reply = { ...payload.reply, id: payload.reply.id || newId('reply') }
    const id = turnId()
    if (reply.pending) {
      BINDING[target][replyKey(id, reply.pending.title)] =
        pendingContextSignature(getPageContext(location.hash, getState()), target)
      saveLocal(target)
    }
    appendTurn({ id, role: 'assistant', reply, choices: payload.choices, observations, at: Date.now(), binding }, target)
  }

  const runPlan = (
    value: AgentPlan,
    source: string,
    target: StorageMode = storageMode,
    snapshot = getState(),
    binding?: string,
  ) => {
    if (value.refused) {
      addReply(refusalPayload(value, source), target, undefined, binding)
      return
    }
    if (!value.steps.length) {
      if (value.clarification) addReply(clarificationPayload(value, source), target, undefined, binding)
      else addReply(messagePayload('暂时没有可执行的步骤', '请换一种说法，或点选下方的建议操作。', [], source), target, undefined, binding)
      return
    }
    const results = executeAgentPlan(value, snapshot, Date.now(), target)
    addReply({ reply: buildReplyFromResults(value, results, snapshot, source) }, target, results.map(result => ({
      tool: result.tool, ok: result.ok, summary: result.summary, bullets: result.bullets,
    })), binding)
  }

  const applyResolution = (resolution: ReturnType<typeof resolveAction>, target: StorageMode = storageMode, binding?: string) => {
    if (resolution.kind === 'execute') {
      runPlan(resolution.plan, RULE_SOURCE, target, getState(), binding)
      return
    }
    if (resolution.kind === 'choice') {
      addReply(choicePayload(resolution.prompt), target, undefined, binding)
      return
    }
    addReply(resolution.payload, target, undefined, binding)
  }

  const runAction = (action: AssistantAction) => {
    if (running) return
    const snapshot = getState()
    const liveCtx = getPageContext(location.hash, snapshot)
    const binding = conversationSignature(liveCtx, storageMode, versionForContext(snapshot, liveCtx)?.id ?? null)
    addUser(action.label, storageMode, binding)
    applyResolution(resolveAction(action.id, liveCtx, snapshot), storageMode, binding)
  }

  const fallbackToBasic = (
    reason: string,
    text: string,
    target: StorageMode,
    snapshot: ReturnType<typeof getState>,
    liveCtx: AssistantPageContext,
    binding: string,
  ) => {
    addReply(messagePayload('已改用基础业务帮助', `${reason}。以下结果由本机规则生成，不调用模型。`, [], RULE_SOURCE), target, undefined, binding)
    runPlan(planLocally(text, snapshot, planContext(liveCtx)), RULE_SOURCE, target, snapshot, binding)
  }

  const submitText = async (raw: string, overrideMode: 'rule' | 'ai' = mode, display = raw) => {
    const text = raw.trim()
    if (!text || running || submitting.current) return
    setInput('')
    const target = getStorageMode()
    const snapshot = getState()
    const liveCtx = getPageContext(location.hash, snapshot)
    const selectedVersion = versionForContext(snapshot, liveCtx)
    const binding = conversationSignature(liveCtx, target, selectedVersion?.id ?? null)
    addUser(display, target, binding)
    if (overrideMode === 'rule') {
      runPlan(planLocally(text, snapshot, planContext(liveCtx)), RULE_SOURCE, target, snapshot, binding)
      return
    }
    if (!aiStatus || aiStatus.mode === 'unavailable') {
      fallbackToBasic(aiStatus?.mode === 'unavailable' ? '当前智能服务不可用' : aiLoaded ? '当前智能服务不可用' : '智能服务仍在检测', text, target, snapshot, liveCtx, binding)
      return
    }
    if (GATEWAY && (!trial.quota?.claimed || (aiStatus.mode === 'real' && (!trial.quota.modelAuthorized || trial.quota.remaining <= 0)))) {
      const reason = !trial.quota?.claimed
        ? '请先领取一次性免费体验'
        : !trial.quota.modelAuthorized
          ? '真实模型需要独立的出站授权'
          : '共享的 5 次模型请求已用完'
      fallbackToBasic(reason, text, target, snapshot, liveCtx, binding)
      return
    }
    submitting.current = true
    setRunning(true)
    const requestSeqAtStart = ++requestSeq.current
    const requestedSig = pageContextSignature(liveCtx, target)
    try {
      if (GATEWAY) {
        const facts: ModelFactInput[] = selectedVersion && (!liveCtx.job || !selectedVersion.jobId || selectedVersion.jobId === liveCtx.job.id)
          ? resolveVersionFacts(selectedVersion).slice(0, 12).map(fact => ({
            factId: fact.factId, revision: fact.revision, type: fact.type,
            title: fact.title, org: fact.org, dateRange: fact.dateRange, text: fact.text,
          }))
          : []
        const recent = HISTORY[target].filter(turn => turn.binding === binding).slice(-6)
        const history: AgentConversationTurn[] = recent.map(turn => ({
          role: turn.role,
          content: turn.role === 'user' ? turn.text : [turn.reply.title, ...turn.reply.sections.map(section => section.kind === 'text' ? section.text : section.kind === 'list' ? (section.items ?? []).join('；') : '')].join('\n'),
          createdAt: new Date(turn.at).toISOString(),
        }))
        const observations: AgentToolObservation[] = recent.flatMap(turn => turn.role === 'assistant' ? (turn.observations ?? []) : []).slice(-8)
        const r = await requestAgentConversation({
          text,
          context: buildAgentContext(snapshot, liveCtx.module, liveCtx.sub, planContext(liveCtx)),
          tools: toolCatalogForModel(), history, observations, facts,
          ...(liveCtx.job ? { job: { id: liveCtx.job.id, company: liveCtx.job.company, title: liveCtx.job.title, jd: liveCtx.job.jdOriginal } } : {}),
        }, trialMeta('agent'), newId('ai'))
        if (r.ok) consumeQuota(r.data.quota)
        else void trial.refresh()
        void refreshAi()
        if (requestSeqAtStart !== requestSeq.current
          || requestedSig !== pageContextSignature(getPageContext(location.hash, getState()), getStorageMode())) {
          addReply(messagePayload('页面岗位已变化，这次结果已作废', '等待期间页面或数据空间已变化，本次结果没有展示；请基于当前岗位重新提问。', [], RULE_SOURCE), target, undefined, binding)
          return
        }
        if (!r.ok) { fallbackToBasic(r.error, text, target, snapshot, liveCtx, binding); return }
        const source = r.data.mode === 'real' ? '真实模型对话 · 工具由程序校验执行' : 'Mock 对话 · 未调用真实模型'
        if (r.data.plan) {
          const valid = validateModelPlan(r.data.plan, snapshot)
          if (!valid.ok) { fallbackToBasic(valid.error, text, target, snapshot, liveCtx, binding); return }
          addReply(messagePayload('助手回复', r.data.reply, [], source), target, undefined, binding)
          runPlan(valid.plan, source, target, snapshot, binding)
        } else {
          addReply(messagePayload('助手回复', r.data.reply, [], source), target, undefined, binding)
        }
        return
      }
      const r = await requestAgentPlan(
        text,
        buildAgentContext(snapshot, liveCtx.module, liveCtx.sub, planContext(liveCtx)),
        toolCatalogForModel(),
      )
      void refreshAi()
      if (requestSeqAtStart !== requestSeq.current
        || requestedSig !== pageContextSignature(getPageContext(location.hash, getState()), getStorageMode())) {
        addReply(messagePayload(
          '页面岗位已变化，这次结果已作废',
          '等待期间你切换了岗位、简历版本或数据空间。为避免把旧岗位的结论套到新岗位上，本次结果没有展示；请基于当前岗位重新提问。',
          [],
          RULE_SOURCE,
        ), target, undefined, binding)
        return
      }
      if (!r.ok) {
        fallbackToBasic(r.error, text, target, snapshot, liveCtx, binding)
        return
      }
      if (!r.data.plan) {
        fallbackToBasic(r.data.error ?? '未返回可执行计划', text, target, snapshot, liveCtx, binding)
        return
      }
      const valid = validateModelPlan(r.data.plan, snapshot)
      if (!valid.ok) {
        fallbackToBasic(valid.error, text, target, snapshot, liveCtx, binding)
        return
      }
      const source = r.data.mode === 'real'
        ? '智能规划 · 结果由本机工具执行'
        : r.data.mode === 'mock'
          ? '示例规划 · 未调用模型 · 结果由本机工具执行'
          : '基础规划 · 结果由本机工具执行'
      runPlan(valid.plan, source, target, snapshot, binding)
    } catch {
      if (requestSeqAtStart !== requestSeq.current
        || requestedSig !== pageContextSignature(getPageContext(location.hash, getState()), getStorageMode())) return
      fallbackToBasic('智能服务请求失败', text, target, snapshot, liveCtx, binding)
    } finally {
      submitting.current = false
      setRunning(false)
    }
  }

  const runChoice = (choice: ReplyChoice) => {
    if (running) return
    if (choice.plan) {
      addUser(choice.label)
      runPlan(choice.plan, RULE_SOURCE)
      return
    }
    if (choice.text) {
      const nextMode = choice.mode ?? mode
      if (choice.mode) setMode(choice.mode)
      void submitText(choice.text, nextMode, choice.label || choice.text)
    }
  }

  const markResolved = (key: string, value: 'accepted' | 'rejected' | 'stale') => {
    const next = { ...RESOLVED[storageMode], [key]: value }
    RESOLVED[storageMode] = next
    saveLocal(storageMode)
    setResolved(next)
  }

  const acceptPending = (pending: AgentPendingAction, key: string) => {
    const current = getState()
    const ctxNow = getPageContext(location.hash, current)
    const bound = BINDING[storageMode][key]
    const sigNow = pendingContextSignature(ctxNow, storageMode)
    const invalidated = resolved[key] === 'stale'
    if (invalidated
      || pendingActionStatus(pending, ctxNow, current, { invalidated }) !== 'ok'
      || (bound && bound !== sigNow)) {
      markResolved(key, 'stale')
      addReply(messagePayload(
        '这次准备任务已失效',
        '任务对应的岗位、简历版本或申请已经发生变化。为避免把旧对象带入新流程，请基于当前页面重新发起。',
        [],
        '本地操作 · 不调用模型',
      ))
      return
    }
    if (pending.kind === 'NOTICE_EXTRACTION' && pending.context?.rawText) {
      try { sessionStorage.setItem('offerpilot.agent.noticeText', pending.context.rawText) } catch { /* 存储不可用时只跳转 */ }
      window.dispatchEvent(new CustomEvent('offerpilot:agent-notice'))
    }
    markResolved(key, 'accepted')
    navigate(pending.route)
    addReply(messagePayload(`已进入${actionPlace(pending)}`, actionDoneText(pending), [], '本地操作 · 不调用模型'))
  }

  const rejectPending = (key: string) => {
    markResolved(key, 'rejected')
    addReply(messagePayload('已取消这次准备任务', '没有打开页面，也没有修改任何资料、申请或日程。', [], '本地操作 · 不调用模型'))
  }

  const newConversation = () => {
    requestSeq.current += 1
    HISTORY[storageMode] = []
    RESOLVED[storageMode] = {}
    BINDING[storageMode] = {}
    saveLocal(storageMode)
    setResolved({})
    setTurns([])
    setInput('')
  }

  const sourcePill = mode === 'ai'
    ? aiStatus
      ? aiStatus.mode === 'real' ? 'AI 对话 · 真实模型' : aiStatus.mode === 'mock' ? 'Mock 对话 · 未调用模型' : 'AI 暂不可用'
      : 'AI 对话 · 未连接'
    : '基础建议 · 不调用模型'

  return (
    <div className="assistant-inner asst-shell">
      <div className="assistant-head asst-head">
        <div className="asst-brand">
          <span className="asst-brand-mark"><AsstIcon name="plan" size={17} /></span>
          <div>
            <b>求职助手</b>
            <span>OfferPilot</span>
          </div>
        </div>
        <div className="asst-head-actions">
          {turns.length > 0 && (
            <button className="asst-head-btn" onClick={newConversation} title="清空当前空间的对话记录" disabled={running}>新对话</button>
          )}
          {onClose && <button className="asst-close-btn" onClick={onClose} aria-label="收起助手">×</button>}
        </div>
      </div>

      <div className="asst-context">
        <div className="asst-context-line">
          <span className="asst-context-dot" />
          <span>正在查看</span>
          <b>{ctx.pageLabel}</b>
          {ctx.objectLabel && <span className="asst-context-object">{ctx.objectLabel}</span>}
        </div>
        {GATEWAY && <AiTrialGate compact />}
        <div className="asst-suggestions">
          {actions.map(action => (
            <button
              key={action.id}
              className="asst-suggestion"
              onClick={() => runAction(action)}
              disabled={running}
              title={action.description}
            >
              <AsstIcon name={action.icon} size={14} />
              <span>{action.label}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="asst-scroll" ref={scrollRef}>
        {turns.length === 0 && (
          <div className="asst-home">
            <div className="asst-hello">
              <h3>今天想先处理哪件事？</h3>
              <p>我会读取你在这个空间保存的资料、简历版本、投递和日程，再用真实业务工具给出结果。</p>
            </div>
            <div className="asst-home-grid">
              {home.map(action => (
                <button key={action.id} className="asst-action-card" onClick={() => runAction(action)} disabled={running}>
                  <span className="asst-action-icon"><AsstIcon name={action.icon} size={18} /></span>
                  <span className="asst-action-text">
                    <b>{action.label}</b>
                    <small>{action.description}</small>
                  </span>
                </button>
              ))}
            </div>
            <div className="asst-home-foot">
              {mode === 'ai' && aiStatus
                ? aiStatus.mode === 'real' ? '真实模型只接收已授权的最小上下文；不会自动修改资料或投递。' : '当前为 Mock 对话，未调用真实模型；可验证多轮上下文与工具链路。'
                : '默认使用基础问答，不调用模型；涉及投递、保存和删除的操作始终由你手动完成。'}
            </div>
          </div>
        )}

        {turns.map(turn => {
          if (turn.role === 'user') {
            return <div key={turn.id} className="asst-turn asst-user"><div className="asst-user-bubble">{turn.text}</div></div>
          }
          const pending = turn.reply.pending
          const pendingKey = pending ? replyKey(turn.id, pending.title) : ''
          const bound = pending ? BINDING[storageMode][pendingKey] : undefined
          const liveStale = pending
            ? pendingActionStatus(pending, ctx, s) === 'stale'
              || (!!bound && bound !== pendingContextSignature(ctx, storageMode))
            : false
          const pendingState = pending
            ? resolved[pendingKey] ?? (liveStale ? 'stale' : undefined)
            : undefined
          return (
            <ReplyCard
              key={turn.id}
              reply={turn.reply}
              choices={turn.choices}
              resolved={pendingState}
              running={running}
              onChoice={runChoice}
              onAccept={p => acceptPending(p, replyKey(turn.id, p.title))}
              onReject={() => { if (pending) rejectPending(replyKey(turn.id, pending.title)) }}
            />
          )
        })}

        {running && (
          <div className="asst-turn asst-assistant">
            <div className="asst-avatar"><AsstIcon name="plan" size={16} /></div>
            <div className="asst-typing"><span /><span /><span /><em>正在整理…</em></div>
          </div>
        )}

      </div>

      <div className="asst-composer">
        <div className="asst-compose-top">
          <span className={`asst-source-pill${mode === 'ai' ? ' ai' : ''}`}>{sourcePill}</span>
          <button
            className="asst-mode-btn"
            onClick={() => setMode(prev => prev === 'rule' ? 'ai' : 'rule')}
            disabled={mode === 'rule' && !aiStatus}
            title={mode === 'rule'
              ? (aiStatus ? '改用 AI 对话，工具仍由程序校验执行' : '当前未连接智能服务，可使用基础问答')
              : '切回基础问答'}
          >
            {mode === 'rule'
              ? (aiLoaded ? (aiStatus ? '试用 AI 对话' : 'AI 对话未连接') : '检测中…')
              : '切回基础问答'}
          </button>
        </div>
        <form className="asst-form" onSubmit={e => { e.preventDefault(); void submitText(input) }}>
          <input
            aria-label="向求职助手提问"
            placeholder="问岗位、简历、申请或日程…"
            value={input}
            onChange={e => setInput(e.target.value)}
            disabled={running}
          />
          <button className="asst-send" type="submit" disabled={running || !input.trim()} aria-label="发送">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M4 12 20 4l-5 16-3-7z" /><path d="m12 13 8-9" /></svg>
          </button>
        </form>
        <div className="asst-disclaimer">只读取当前空间；不会自动投递、删除日程或覆盖历史版本。</div>
      </div>
    </div>
  )
}
