// B4 AI 招聘通知解析：本地规则 / AI 提取双模式。模型只产候选，程序校验后交现有去重/改期引擎。
// 草稿 → 用户确认 → 幂等入库；重复提示；改期/取消沿用事件 id；不同公司绝不合并。
import { useEffect, useState } from 'react'
import { useStore } from '../../core/store'
import { EVENT_TYPE_LABEL, type RecruitmentEvent } from '../../core/types'
import { parseNotice, dedupDecision, fmtUtc, autoAssociateApplicationId, type NoticeDraft } from '../../core/notice'
import { makeModelNoticeProvider, draftHasBlocking, updateDraftTime } from '../../core/noticeProvider'
import { useAiStatus } from '../../core/aiStatusStore'
import { commitDraft, applyReschedule, applyCancel } from '../../core/actions'
import { Badge, Field, Empty } from '../../components/ui'

type Flow =
  | { step: 'input' }
  | { step: 'error'; error: string }
  | { step: 'draft'; draft: NoticeDraft; appId: string }
  | { step: 'reschedule'; draft: NoticeDraft; appId: string; candidates: RecruitmentEvent[] }
  | { step: 'cancel'; draft: NoticeDraft; appId: string; candidates: RecruitmentEvent[] }
  | { step: 'duplicate'; reason: string; event: RecruitmentEvent }
  | { step: 'conflict'; reason: string; event: RecruitmentEvent; draft: NoticeDraft; appId: string }
  | { step: 'done'; msg: string }

const SAMPLE = '【示例通知（虚构）】公司：示例智能科技（虚构） 岗位：Agent 开发工程师\n您好，诚邀您参加面试 2026-12-02 15:00 HKT，腾讯会议 https://meeting.example.invalid/123 ，通知编号 N-2001。'
const TIMEZONES = ['Asia/Shanghai', 'Asia/Hong_Kong', 'America/Chicago', 'UTC']

function needsTimezoneConfirmation(draft: NoticeDraft): boolean {
  return draft.pendingQuestions.some(q => q.includes('时区') || q.includes('CST'))
}

export function NoticeInbox() {
  const s = useStore()
  const [text, setText] = useState('')
  const [flow, setFlow] = useState<Flow>({ step: 'input' })
  const [mode, setMode] = useState<'rule' | 'ai'>('rule')
  const { status: aiStatus, refresh: refreshAiStatus } = useAiStatus()
  const [aiBusy, setAiBusy] = useState(false)
  const [draftSource, setDraftSource] = useState<'rule' | 'real' | 'mock'>('rule')
  const [timezoneAcknowledged, setTimezoneAcknowledged] = useState(false)
  const [draftEditError, setDraftEditError] = useState('')

  // 助手「准备通知解析」确认后只携带原文到此页，仍需用户手动提取与确认入库。
  useEffect(() => {
    const load = () => {
      try {
        const pending = sessionStorage.getItem('offerpilot.agent.noticeText')
        if (pending) {
          setText(pending)
          sessionStorage.removeItem('offerpilot.agent.noticeText')
        }
      } catch { /* 存储不可用则不预填 */ }
    }
    load()
    window.addEventListener('offerpilot:agent-notice', load)
    return () => window.removeEventListener('offerpilot:agent-notice', load)
  }, [])

  const appOf = (id: string) => s.applications.find(a => a.id === id)
  const jobOf = (appId: string) => {
    const a = appOf(appId)
    return a ? s.jobs.find(j => j.id === a.jobId) : undefined
  }
  const appLabel = (id: string) => {
    const j = jobOf(id)
    return j ? `${id} · ${j.company} · ${j.title}` : id
  }

  const parse = () => {
    const r = parseNotice(text)
    if (!r.ok) { setFlow({ step: 'error', error: r.error }); return }
    setDraftSource('rule')
    setTimezoneAcknowledged(false)
    // 公司/岗位提示只做规范化精确匹配；提示失败时留空，不猜测唯一申请
    const appId = autoAssociateApplicationId(s.applications, s.jobs, r.draft.companyHint, r.draft.jobHint)
    setFlow({ step: 'draft', draft: r.draft, appId })
  }

  // AI 提取：用户主动点击＝授权发送本段通知文本（视为不可信数据）。模型只产候选，不直接写日程。
  const aiParse = async () => {
    if (!aiStatus) return
    setAiBusy(true)
    try {
      const provider = makeModelNoticeProvider(aiStatus.mode, aiStatus.model)
      const { draft } = await provider.extract(text)
      setDraftSource(provider.mode === 'real' ? 'real' : 'mock')
      setTimezoneAcknowledged(false)
      const appId = autoAssociateApplicationId(s.applications, s.jobs, draft.companyHint, draft.jobHint)
      setFlow({ step: 'draft', draft, appId })
    } catch (e) {
      setFlow({ step: 'error', error: `智能提取失败：${(e as Error).message}。可改用「基础提取」，不发送任何内容。` })
    } finally {
      setAiBusy(false)
      void refreshAiStatus()
    }
  }

  const confirm = (draft: NoticeDraft, appId: string) => {
    if (draftHasBlocking(draft)) return
    const job = jobOf(appId)
    const company = job?.company ?? draft.companyHint ?? ''
    const title = job?.title ?? draft.jobHint ?? ''
    const dec = dedupDecision(s.events, draft, company, title, appId || null)
    if (dec.kind === 'duplicate') { setFlow({ step: 'duplicate', reason: dec.reason, event: dec.event }); return }
    if (dec.kind === 'conflict') { setFlow({ step: 'conflict', reason: dec.reason, event: dec.event, draft, appId }); return }
    if (dec.kind === 'reschedule') { setFlow({ step: 'reschedule', draft, appId, candidates: dec.candidates }); return }
    if (dec.kind === 'cancel') { setFlow({ step: 'cancel', draft, appId, candidates: dec.candidates }); return }
    const e = commitDraft(draft, appId || null, `${title || draft.companyHint || ''} · ${EVENT_TYPE_LABEL[draft.type]}`.replace(/^ · /, ''))
    setFlow({ step: 'done', msg: `已创建事件 ${e.id}（${fmtUtc(e.startUtc)}）。${appId ? '申请进度已按事件类型更新（来源 EVENT）。' : '未关联申请，可稍后在日历中编辑。'}` })
    setText('')
  }

  const applyTimeEdit = (draft: NoticeDraft, appId: string, patch: { date?: string; time?: string; endTime?: string; timezone?: string }) => {
    try {
      const next = updateDraftTime(draft, patch)
      setDraftEditError('')
      setFlow({ step: 'draft', draft: next, appId })
    } catch (e) {
      setDraftEditError(`时间转换失败：${(e as Error).message}`)
    }
  }

  const draftCard = (draft: NoticeDraft, appId: string, showSelect: boolean) => (
    <div className="draft-card">
      <div className="row spread">
        <b>待确认草稿 <Badge tone="warn">未入库</Badge></b>
        {draftSource === 'rule' && <Badge tone="muted">基础提取 · 本地规则</Badge>}
        {draftSource === 'real' && <Badge tone="info">智能提取 · 已校验</Badge>}
        {draftSource === 'mock' && <Badge tone="warn">示例提取 · 未调用模型</Badge>}
      </div>
      <div className="grid cols-2 small" style={{ marginTop: 6 }}>
        <div>类型：<b>{EVENT_TYPE_LABEL[draft.type]}</b>{draft.isCancellation && <Badge tone="bad">识别为取消通知</Badge>}</div>
        <div>时间：<b>{draft.date} {draft.time || '未提供'}{draft.endTime && `–${draft.endTime}`}</b>（{draft.timezone}）</div>
        <div>UTC：{draft.startUtc ? fmtUtc(draft.startUtc) : '未计算（缺少开始时间）'}{draft.endUtc && ` – ${fmtUtc(draft.endUtc)}`}</div>
        <div>来源 ID：{draft.messageId ?? '无'}{draft.messageUid ? ` · 消息唯一 ID：${draft.messageUid}` : ''}</div>
        {draft.companyHint && <div>公司提示：{draft.companyHint}</div>}
        {draft.jobHint && <div>岗位提示：{draft.jobHint}</div>}
        {draft.link && <div style={{ gridColumn: '1 / -1' }}>链接：{draft.link}</div>}
      </div>
      <div className="evidence">原文依据：{draft.rawText}</div>
      <div className="grid cols-2 small" style={{ marginTop: 6 }}>
        <Field label="开始日期">
          <input type="date" value={draft.date} onChange={e => applyTimeEdit(draft, appId, { date: e.target.value })} />
        </Field>
        <Field label="开始时间（缺时间时必须人工补充）">
          <input type="time" value={draft.time} onChange={e => applyTimeEdit(draft, appId, { time: e.target.value })} />
        </Field>
        <Field label="结束时间（可选）">
          <input type="time" value={draft.endTime ?? ''} onChange={e => applyTimeEdit(draft, appId, { endTime: e.target.value })} />
        </Field>
        <Field label="事件时区">
          <select value={draft.timezone} onChange={e => { setTimezoneAcknowledged(false); applyTimeEdit(draft, appId, { timezone: e.target.value }) }}>
            {TIMEZONES.map(tz => <option key={tz} value={tz}>{tz}{tz === 'Asia/Shanghai' ? '（UTC+8）' : tz === 'America/Chicago' ? '（美国中部，随夏令时）' : ''}</option>)}
          </select>
        </Field>
      </div>
      {draftEditError && <div className="notice bad small">{draftEditError}</div>}
      {draftHasBlocking(draft) && <div className="notice bad small"><b>阻塞确认：</b>以下问题必须解决后才能入库。<ul className="clean">{(draft.blockingQuestions ?? []).map((q, i) => <li key={i}>· {q}</li>)}</ul></div>}
      {draft.pendingQuestions.length > 0 && (
        <div className="notice warn small">
          <b>待确认信息：</b>
          <ul className="clean">{draft.pendingQuestions.map((q, i) => <li key={i}>· {q}</li>)}</ul>
        </div>
      )}
      {needsTimezoneConfirmation(draft) && (
        <div className="notice warn small">
          <div>时区存在歧义，请在上方“事件时区”中明确选择后再确认。</div>
          <label className="row small"><input type="checkbox" style={{ width: 'auto' }} checked={timezoneAcknowledged} onChange={e => setTimezoneAcknowledged(e.target.checked)} />我已核对时区，确认按所选时区解释通知时间</label>
        </div>
      )}
      {showSelect && (
        <Field label="关联申请（判重按申请隔离；同一来源 ID 优先，不同申请绝不合并）">
          <select value={appId} onChange={e => setFlow({ step: 'draft', draft, appId: e.target.value })}>
            <option value="">不关联（时间/归属不明确时请先人工确认）</option>
            {s.applications.map(a => <option key={a.id} value={a.id}>{appLabel(a.id)}</option>)}
          </select>
        </Field>
      )}
      {!appId && <div className="notice warn small">未关联申请：不会按事件类型猜测改期/取消；建议先选择归属。</div>}
      <div className="row">
        <button className="btn primary sm" onClick={() => confirm(draft, appId)} disabled={draftHasBlocking(draft) || (needsTimezoneConfirmation(draft) && !timezoneAcknowledged)}>{draftHasBlocking(draft) ? '请先补充/修正时间' : needsTimezoneConfirmation(draft) && !timezoneAcknowledged ? '请先确认时区' : '确认（先判重再入库）'}</button>
        <button className="btn sm" onClick={() => setFlow({ step: 'input' })}>忽略草稿</button>
      </div>
    </div>
  )

  return (
    <div>
      <div className="card">
        <div className="row spread">
          <h3>粘贴招聘邮件 / 通知文本</h3>
          <div className="row">
            <button className={`btn sm${mode === 'rule' ? ' primary' : ''}`} onClick={() => setMode('rule')}>本地规则</button>
            <button className={`btn sm${mode === 'ai' ? ' primary' : ''}`} onClick={() => setMode('ai')} disabled={!aiStatus}>智能提取</button>
            {mode === 'ai' && aiStatus?.mode === 'real' && <Badge tone="info">智能提取</Badge>}
            {mode === 'ai' && aiStatus?.mode === 'mock' && <Badge tone="warn">示例提取 · 未调用模型</Badge>}
            {mode === 'ai' && !aiStatus && <Badge tone="bad">智能提取暂不可用</Badge>}
          </div>
        </div>
        <p className="small muted">支持：面试/笔试/测评/材料补交/截止；日期（YYYY-MM-DD 或 中文日期）、时间（15:00 / 下午3点）、时区（HKT/CST/UTC）、链接、通知编号、取消通知。模糊时间（如“周五下午”）会停在草稿要求人工确认。{mode === 'ai' ? '智能提取可理解不规则中英文通知；点击提取即授权发送本段文本（已脱敏）至智能服务。通知正文视为不可信数据，只生成待确认草稿，不会直接改日程。' : '基础提取在本机完成，不发送任何内容到外部。'}</p>
        <textarea rows={4} value={text} onChange={e => setText(e.target.value)} placeholder="粘贴通知原文…" />
        <div className="row" style={{ marginTop: 8 }}>
          {mode === 'rule'
            ? <button className="btn primary sm" onClick={parse} disabled={!text.trim()}>提取为草稿（本地规则）</button>
            : <button className="btn primary sm" onClick={() => void aiParse()} disabled={!text.trim() || aiBusy || !aiStatus}>{aiBusy ? '提取中…' : '智能提取为草稿'}</button>}
          <button className="btn sm ghost" onClick={() => setText(SAMPLE)}>填入示例（虚构）</button>
        </div>

        {flow.step === 'error' && <div className="notice bad">{flow.error}</div>}
        {flow.step === 'draft' && draftCard(flow.draft, flow.appId, true)}
        {flow.step === 'duplicate' && (
          <div className="notice warn">
            <b>检测到重复通知（{flow.reason}），不新建事件。</b>
            <div className="small">已有事件 {flow.event.id} · {flow.event.title} · {fmtUtc(flow.event.startUtc)}。措辞不同不影响判重。</div>
            <button className="btn sm" style={{ marginTop: 6 }} onClick={() => setFlow({ step: 'input' })}>知道了</button>
          </div>
        )}
        {flow.step === 'conflict' && (
          <div className="notice bad">
            <b>消息冲突：{flow.reason}</b>
            <div className="small">已处理事件 {flow.event.id} · {flow.event.title} · {fmtUtc(flow.event.startUtc)}。同一消息唯一 ID 内容不一致时不会自动改期。</div>
            <div className="evidence">本次原文：{flow.draft.rawText}</div>
            <div className="row" style={{ marginTop: 6 }}>
              <button className="btn sm ghost" onClick={() => setFlow({ step: 'input' })}>忽略并人工核对</button>
              <button className="btn sm danger" onClick={() => { const e = commitDraft(flow.draft, flow.appId || null, `${jobOf(flow.appId)?.title ?? ''} · ${EVENT_TYPE_LABEL[flow.draft.type]}`.replace(/^ · /, '')); setFlow({ step: 'done', msg: `已人工确认并作为新事件创建 ${e.id}；原事件未改动。` }); setText('') }}>核对后仍作为新事件</button>
            </div>
          </div>
        )}
        {flow.step === 'reschedule' && (
          <div className="notice warn">
            <b>识别为可能改期：</b>同一来源/同一申请已有「{EVENT_TYPE_LABEL[flow.draft.type]}」事件但时间不同。请确认更新原事件（沿用 id，取消旧到期项），还是作为新事件（如另一轮面试）。
            <div className="small">新时间：{flow.draft.date} {flow.draft.time}（{flow.draft.timezone}）→ {fmtUtc(flow.draft.startUtc)}</div>
            <div className="row" style={{ marginTop: 6 }}>
              {flow.candidates.map(c => (
                <button key={c.id} className="btn primary sm" onClick={() => { applyReschedule(c.id, flow.draft); setFlow({ step: 'done', msg: `已更新原事件 ${c.id}（改期留痕，不新建孤儿提醒）。` }); setText('') }}>
                  更新 {c.title} · {c.rawTimeText} · {c.id}
                </button>
              ))}
              <button className="btn sm" onClick={() => { const e = commitDraft(flow.draft, flow.appId || null, `${jobOf(flow.appId)?.title ?? ''} · ${EVENT_TYPE_LABEL[flow.draft.type]}`.replace(/^ · /, '')); setFlow({ step: 'done', msg: `已作为新事件创建 ${e.id}。` }); setText('') }}>作为新事件</button>
              <button className="btn sm ghost" onClick={() => setFlow({ step: 'input' })}>忽略</button>
            </div>
          </div>
        )}
        {flow.step === 'cancel' && (
          <div className="notice bad">
            <b>识别为取消通知。</b>{flow.candidates.length ? '请选择要取消的事件（沿用 id，状态置 CANCELLED，到期列表按最新状态重算）：' : '未找到同类型已确认事件，无需取消。'}
            <div className="row" style={{ marginTop: 6 }}>
              {flow.candidates.map(c => (
                <button key={c.id} className="btn sm danger" onClick={() => { applyCancel(c.id, `取消通知：${flow.draft.rawText.slice(0, 60)}`); setFlow({ step: 'done', msg: `已取消事件 ${c.id}（历史保留）。` }); setText('') }}>
                  取消 {c.title} · {c.rawTimeText} · {c.id}
                </button>
              ))}
              <button className="btn sm ghost" onClick={() => setFlow({ step: 'input' })}>忽略</button>
            </div>
          </div>
        )}
        {flow.step === 'done' && <div className="notice ok">{flow.msg} <a className="link" href="#/schedule/calendar">查看日历 →</a></div>}
      </div>

      <div className="card">
        <h3>已确认事件（{s.events.filter(e => e.status === 'CONFIRMED').length}）</h3>
        {s.events.length === 0 && <Empty text="暂无事件" />}
        {s.events.map(e => (
          <div key={e.id} className="map-line">
            <Badge tone={e.status === 'CANCELLED' ? 'muted' : 'info'}>{EVENT_TYPE_LABEL[e.type]}</Badge>
            <span style={e.status === 'CANCELLED' ? { textDecoration: 'line-through' } : undefined}>{e.title}</span>
            <span className="small muted">{e.rawTimeText} · {fmtUtc(e.startUtc)}</span>
            {e.messageId && <span className="small muted">来源 {e.messageId}</span>}
            {e.isDemo && <Badge tone="warn">演示</Badge>}
            {e.status === 'CANCELLED' && <Badge tone="bad">已取消</Badge>}
            {e.history.some(h => h.action === 'RESCHEDULED') && <Badge tone="warn">曾改期</Badge>}
          </div>
        ))}
        <div className="small muted" style={{ marginTop: 6 }}>保留原始时间文字＋IANA 时区＋UTC 三件套；message_id / event_id / application_id 三者独立。</div>
      </div>
    </div>
  )
}