// B3 可视化日历与待办：月/周视图、当天详情、手动增改取消、冲突检测、到期/逾期、事件时间线。
import { useEffect, useMemo, useState } from 'react'
import { useStore, getState } from '../../core/store'
import { EVENT_TYPE_LABEL, type EventType, type RecruitmentEvent } from '../../core/types'
import { toUTC, toUtcRange, fmtLocal, fmtUtc, type DstDisambiguation } from '../../core/notice'
import { saveManualEvent, applyCancel, editEvent, deadlineForType } from '../../core/actions'
import { newId, nowIso } from '../../core/store'
import { Badge, DemoTag, Modal, Field, Empty } from '../../components/ui'
import { buildIcs } from '../../core/icsExport'
import { ExportBlockedError } from '../../core/exportPrivacy'

function dayKey(iso: string, tz: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso))
  } catch { return iso.slice(0, 10) }
}

function dateAdd(d: Date, n: number): Date { const x = new Date(d); x.setDate(x.getDate() + n); return x }
function keyOf(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日']
const TZ_OPTIONS = ['Asia/Shanghai', 'Asia/Hong_Kong', 'America/Chicago', 'UTC']

const EV_CLASS: Record<EventType, string> = {
  INTERVIEW: 'interview', WRITTEN_TEST: 'test', ASSESSMENT: 'test', MATERIAL: 'material', DEADLINE: 'deadline', OTHER: 'other',
}

function eventTone(type: EventType): 'brand' | 'bad' | 'warn' | 'info' | 'muted' {
  if (type === 'INTERVIEW') return 'brand'
  if (type === 'DEADLINE') return 'bad'
  if (type === 'WRITTEN_TEST' || type === 'ASSESSMENT') return 'warn'
  if (type === 'MATERIAL') return 'info'
  return 'muted'
}

interface EvForm { title: string; type: EventType; date: string; time: string; endDate: string; endTime: string; timezone: string; disambiguation: '' | DstDisambiguation; applicationId: string; link: string }

function preferredDst(date: string, time: string, timezone: string, savedUtc: string): '' | DstDisambiguation {
  try {
    const earlier = toUTC(date, time, timezone, { disambiguation: 'EARLIER' })
    const later = toUTC(date, time, timezone, { disambiguation: 'LATER' })
    if (earlier === later) return ''
    return savedUtc === earlier ? 'EARLIER' : 'LATER'
  } catch { return '' }
}

export function CalendarView({ initialEventId }: { initialEventId?: string }) {
  const s = useStore()
  const localTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const today = new Date()
  const [view, setView] = useState<'month' | 'week'>('month')
  const [anchor, setAnchor] = useState(today)
  const [selected, setSelected] = useState(keyOf(today))
  const [form, setForm] = useState<EvForm | null>(null)
  const [formError, setFormError] = useState('')
  const [editId, setEditId] = useState<string | null>(null)
  const [detailId, setDetailId] = useState<string | null>(null)
  const [icsMsg, setIcsMsg] = useState('')
  // 详情由 id 派生，事件更新后内容实时刷新，且不会持有过期对象。
  const detail = detailId ? s.events.find(e => e.id === detailId) ?? null : null

  useEffect(() => {
    if (!initialEventId) return
    const event = getState().events.find(e => e.id === initialEventId)
    if (!event) return
    const local = new Date(event.startUtc)
    setAnchor(new Date(local.getFullYear(), local.getMonth(), local.getDate()))
    setSelected(dayKey(event.startUtc, localTimezone))
    setDetailId(event.id)
    // 只在入口事件或本机时区变化时打开；其他事件变更不得让已关闭的详情弹回。
  }, [initialEventId, localTimezone])

  const downloadIcs = () => {
    if (!active.length) return
    setIcsMsg('')
    try {
      const blob = new Blob([buildIcs(active)], { type: 'text/calendar;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = 'offerpilot-events.ics'
      a.click()
      setTimeout(() => URL.revokeObjectURL(url), 0)
    } catch (e) {
      setIcsMsg(e instanceof ExportBlockedError ? e.message : `日历导出失败：${(e as Error).message}`)
    }
  }

  const active = s.events.filter(e => e.status === 'CONFIRMED')
  const byDay = useMemo(() => {
    const m = new Map<string, RecruitmentEvent[]>()
    for (const e of s.events) {
      const k = dayKey(e.startUtc, localTimezone)
      m.set(k, [...(m.get(k) ?? []), e])
    }
    for (const list of m.values()) list.sort((a, b) => a.startUtc.localeCompare(b.startUtc))
    return m
  }, [s.events, localTimezone])

  // 冲突：同一天、时间区间重叠、且属于不同申请（或无申请）的已确认事件
  const conflicts = useMemo(() => {
    const out: [RecruitmentEvent, RecruitmentEvent][] = []
    const endOf = (e: RecruitmentEvent) => e.endUtc ?? new Date(new Date(e.startUtc).getTime() + 3600e3).toISOString()
    for (let i = 0; i < active.length; i++) {
      for (let j = i + 1; j < active.length; j++) {
        const a = active[i], b = active[j]
        if (a.applicationId && a.applicationId === b.applicationId) continue
        if (a.startUtc < endOf(b) && b.startUtc < endOf(a)) out.push([a, b])
      }
    }
    return out
  }, [active])

  const days: Date[] = useMemo(() => {
    if (view === 'week') {
      const dow = (anchor.getDay() + 6) % 7
      const monday = dateAdd(anchor, -dow)
      return Array.from({ length: 7 }, (_, i) => dateAdd(monday, i))
    }
    const first = new Date(anchor.getFullYear(), anchor.getMonth(), 1)
    const start = dateAdd(first, -((first.getDay() + 6) % 7))
    return Array.from({ length: 42 }, (_, i) => dateAdd(start, i))
  }, [view, anchor])

  const selectedEvents = byDay.get(selected) ?? []
  const now = Date.now()
  const upcoming = active.filter(e => new Date(e.startUtc).getTime() >= now).sort((a, b) => a.startUtc.localeCompare(b.startUtc)).slice(0, 8)
  const overdue = active.filter(e => e.deadlineUtc && new Date(e.deadlineUtc).getTime() < now)

  const openNew = () => {
    setEditId(null)
    setFormError('')
    setForm({ title: '', type: 'INTERVIEW', date: selected, time: '10:00', endDate: selected, endTime: '', timezone: 'Asia/Shanghai', disambiguation: '', applicationId: '', link: '' })
  }
  const openEdit = (e: RecruitmentEvent) => {
    const date = dayKey(e.startUtc, e.timezone)
    const time = fmtLocal(e.startUtc, e.timezone).slice(-5)
    setEditId(e.id)
    setFormError('')
    setForm({
      title: e.title, type: e.type, date, time,
      endDate: e.endUtc ? dayKey(e.endUtc, e.timezone) : date,
      endTime: e.endUtc ? fmtLocal(e.endUtc, e.timezone).slice(-5) : '',
      timezone: e.timezone, disambiguation: preferredDst(date, time, e.timezone, e.startUtc),
      applicationId: e.applicationId ?? '', link: e.link ?? '',
    })
    setDetailId(null)
  }
  const submitForm = () => {
    if (!form || !form.title.trim()) return
    let range: { startUtc: string; endUtc?: string }
    try {
      range = toUtcRange(form.date, form.time, form.timezone, form.endDate, form.endTime, form.disambiguation ? { disambiguation: form.disambiguation } : undefined)
    } catch (e) {
      setFormError(`时间无法保存：${(e as Error).message}`)
      return
    }
    const rawTimeText = `${form.date} ${form.time}${form.endTime ? `–${form.endTime}` : ''}${form.endDate !== form.date ? `（结束 ${form.endDate}）` : ''}`
    if (editId) {
      editEvent(editId, {
        title: form.title, type: form.type, startUtc: range.startUtc, endUtc: range.endUtc, timezone: form.timezone, link: form.link || undefined,
        deadlineUtc: deadlineForType(form.type, range.startUtc), rawTimeText,
      })
    } else {
      saveManualEvent({
        id: newId('E'), applicationId: form.applicationId || null, messageId: null,
        type: form.type, title: form.title, startUtc: range.startUtc, endUtc: range.endUtc,
        deadlineUtc: deadlineForType(form.type, range.startUtc),
        timezone: form.timezone, rawTimeText: `${rawTimeText}（手动创建）`, rawText: '用户手动创建事件',
        link: form.link || undefined, status: 'CONFIRMED',
        history: [{ at: nowIso(), action: 'CREATED', detail: '用户手动创建' }],
      })
    }
    setForm(null)
    setEditId(null)
    setFormError('')
  }

  const shift = (dir: -1 | 1) => {
    if (view === 'week') setAnchor(dateAdd(anchor, dir * 7))
    else setAnchor(new Date(anchor.getFullYear(), anchor.getMonth() + dir, 1))
  }

  const appLabel = (id: string | null) => {
    const a = s.applications.find(x => x.id === id)
    const j = a && s.jobs.find(x => x.id === a.jobId)
    return j ? `${j.company} · ${j.title}` : id ?? '无关联申请'
  }
  const detailApp = detail && s.applications.find(a => a.id === detail.applicationId)
  const detailJob = detailApp && s.jobs.find(j => j.id === detailApp.jobId)
  const detailVersion = detailApp?.resumeVersionId && s.versions.find(v => v.id === detailApp.resumeVersionId)
  const teammateContext = detailApp
    ? `app=${detailApp.id}&job=${detailApp.jobId}${detailApp.resumeVersionId ? `&resume=${detailApp.resumeVersionId}` : ''}`
    : ''

  return (
    <div>
      <div className="row spread" style={{ marginBottom: 10 }}>
        <div className="row">
          <button className="btn sm" onClick={() => shift(-1)}>←</button>
          <b>{view === 'month' ? `${anchor.getFullYear()} 年 ${anchor.getMonth() + 1} 月` : `周视图 · ${keyOf(days[0])} 起`}</b>
          <button className="btn sm" onClick={() => shift(1)}>→</button>
          <button className="btn sm ghost" onClick={() => { setAnchor(today); setSelected(keyOf(today)) }}>今天</button>
        </div>
        <div className="row">
          <button className={`btn sm${view === 'month' ? ' primary' : ''}`} onClick={() => setView('month')}>月</button>
          <button className={`btn sm${view === 'week' ? ' primary' : ''}`} onClick={() => setView('week')}>周</button>
          <button className="btn sm" onClick={downloadIcs} disabled={!active.length}>导出 ICS（已确认）</button>
          <button className="btn primary sm" onClick={openNew}>新增事件</button>
        </div>
      </div>

      {icsMsg && <div className="notice bad small">{icsMsg}</div>}

      {conflicts.length > 0 && (
        <div className="notice bad small">
          <b>检测到 {conflicts.length} 组时间冲突：</b>
          {conflicts.map(([a, b], i) => <div key={i}>「{a.title}」与「{b.title}」时间重叠（{fmtUtc(a.startUtc)} / {fmtUtc(b.startUtc)}）。不同公司的事件不会自动合并，请人工协调。</div>)}
        </div>
      )}

      <div className="grid schedule-layout">
        <div className="card">
          <div className="cal-grid">
            {WEEKDAYS.map(w => <div className="cal-head" key={w}>周{w}</div>)}
            {days.map(d => {
              const k = keyOf(d)
              const evs = byDay.get(k) ?? []
              const dim = view === 'month' && d.getMonth() !== anchor.getMonth()
              return (
                <div key={k}
                  className={`cal-cell${dim ? ' dim' : ''}${k === keyOf(today) ? ' today' : ''}${k === selected ? ' selected' : ''}${view === 'week' ? ' cal-week-cell' : ''}`}
                  onClick={() => setSelected(k)}>
                  <div className="cal-day">{d.getDate()}</div>
                  {evs.slice(0, view === 'week' ? 8 : 3).map(e => (
                    <div key={e.id} className={`cal-ev ${EV_CLASS[e.type]}${e.status === 'CANCELLED' ? ' cancelled' : ''}`}
                      title={`${fmtLocal(e.startUtc, e.timezone)} · ${e.title}`}
                      onClick={ev => { ev.stopPropagation(); setDetailId(e.id) }}>
                      <span className="cal-time">{fmtLocal(e.startUtc, e.timezone).slice(-5)}</span>
                      <span className="cal-label">{EVENT_TYPE_LABEL[e.type]}</span>
                    </div>
                  ))}
                  {evs.length > (view === 'week' ? 8 : 3) && <div className="muted">+{evs.length - (view === 'week' ? 8 : 3)}</div>}
                </div>
              )
            })}
          </div>
          <div className="small muted" style={{ marginTop: 6 }}>日历日期按本机时区（{localTimezone}）排列；事件标签按各自 IANA 时区显示。点击事件看详情/改期/取消。</div>
        </div>

        <div className="schedule-side">
          <div className="card">
            <div className="row spread"><h3>{selected} 当天事件</h3><button className="btn sm" onClick={openNew}>新增</button></div>
            {selectedEvents.length === 0 && <Empty text="当天无事件" />}
            {selectedEvents.map(e => (
              <div key={e.id} className="fact-item" style={{ opacity: e.status === 'CANCELLED' ? 0.55 : 1 }}>
                <div className="row spread">
                  <div className="row"><Badge tone={eventTone(e.type)}>{EVENT_TYPE_LABEL[e.type]}</Badge><b className="small">{e.title}</b>{e.isDemo && <DemoTag />}</div>
                </div>
                <div className="small muted">{fmtLocal(e.startUtc, e.timezone)}（{e.timezone}）· {fmtUtc(e.startUtc)}</div>
                <div className="small muted">{appLabel(e.applicationId)}</div>
                {e.status === 'CANCELLED' && <Badge tone="bad">已取消</Badge>}
                <div className="row" style={{ marginTop: 4 }}>
                  <button className="btn sm" onClick={() => setDetailId(e.id)}>详情</button>
                  {e.status === 'CONFIRMED' && <button className="btn sm" onClick={() => openEdit(e)}>修改</button>}
                  {e.status === 'CONFIRMED' && <button className="btn sm danger" onClick={() => applyCancel(e.id, '用户手动取消')}>取消</button>}
                </div>
              </div>
            ))}
          </div>
          <div className="card">
            <h3>即将到期</h3>
            {overdue.length > 0 && <div className="notice bad small">{overdue.length} 项已逾期：{overdue.map(e => e.title).join('、')}</div>}
            {upcoming.length === 0 && <Empty text="暂无未来事件" />}
            {upcoming.map(e => (
              <div key={e.id} className="map-line">
                <Badge tone={eventTone(e.type)}>{EVENT_TYPE_LABEL[e.type]}</Badge>
                <span className="small">{e.title}</span>
                <span className="due-actions">
                  <span className="small muted">{fmtLocal(e.startUtc, e.timezone)}</span>
                  <button className="btn sm ghost" onClick={() => setDetailId(e.id)}>详情</button>
                </span>
              </div>
            ))}
            <div className="small muted">提醒为站内列表，仅打开产品时可见；不承诺系统级推送。</div>
          </div>
        </div>
      </div>

      {form && (
        <Modal title={editId ? `修改事件 ${editId}（沿用 id，不新建）` : '手动新增事件'} onClose={() => { setForm(null); setEditId(null) }}>
          <div className="form-grid">
            <Field label="标题"><input value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} /></Field>
            <Field label="类型">
              <select value={form.type} onChange={e => setForm({ ...form, type: e.target.value as EventType })}>
                {Object.entries(EVENT_TYPE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </Field>
            <Field label="日期"><input type="date" value={form.date} onChange={e => setForm({ ...form, date: e.target.value })} /></Field>
            <Field label="开始时间"><input type="time" value={form.time} onChange={e => setForm({ ...form, time: e.target.value })} /></Field>
            <Field label="结束日期（跨日事件必须填写次日）"><input type="date" value={form.endDate} onChange={e => setForm({ ...form, endDate: e.target.value })} /></Field>
            <Field label="结束时间（可空，冲突检测默认按 1 小时）"><input type="time" value={form.endTime} onChange={e => setForm({ ...form, endTime: e.target.value })} /></Field>
            <Field label="时区">
              <select value={form.timezone} onChange={e => setForm({ ...form, timezone: e.target.value })}>
                {TZ_OPTIONS.map(t => <option key={t} value={t}>{t}</option>)}
              </select>
            </Field>
            <Field label="夏令时歧义（回拨重复时刻必须明确选择）">
              <select value={form.disambiguation} onChange={e => setForm({ ...form, disambiguation: e.target.value as '' | DstDisambiguation })}>
                <option value="">自动（遇歧义则拒绝保存）</option>
                <option value="EARLIER">较早偏移</option>
                <option value="LATER">较晚偏移</option>
              </select>
            </Field>
          </div>
          {formError && <div className="notice bad small">{formError}</div>}
          <Field label="关联申请（可空）">
            <select value={form.applicationId} onChange={e => setForm({ ...form, applicationId: e.target.value })}>
              <option value="">无关联</option>
              {s.applications.map(a => <option key={a.id} value={a.id}>{a.id} · {appLabel(a.id)}</option>)}
            </select>
          </Field>
          <Field label="会议/测评链接（可空）"><input value={form.link} onChange={e => setForm({ ...form, link: e.target.value })} /></Field>
          <button className="btn primary" onClick={submitForm} disabled={!form.title.trim() || !form.date || !form.time}>{editId ? '保存修改' : '创建事件'}</button>
        </Modal>
      )}

      {detail && (
        <Modal title={detail.title} onClose={() => setDetailId(null)}>
          <div className="row" style={{ marginBottom: 8 }}>
            <Badge tone={eventTone(detail.type)}>{EVENT_TYPE_LABEL[detail.type]}</Badge>
            {detail.status === 'CANCELLED' ? <Badge tone="bad">已取消</Badge> : <Badge tone="ok">已确认</Badge>}
            {detail.isDemo && <DemoTag />}
            <span className="small muted">事件 {detail.id}{detail.messageId && ` · 通知 ${detail.messageId}`}</span>
          </div>
          <div className="small">时间：{detail.rawTimeText} · {detail.timezone}</div>
          <div className="small">UTC：{fmtUtc(detail.startUtc)}{detail.endUtc && ` – ${fmtUtc(detail.endUtc)}`}</div>
          <div className="small">关联：{appLabel(detail.applicationId)}</div>
          {detailApp && <div className="small">岗位：{detailJob?.company ?? '未知公司'} · {detailJob?.title ?? '未知岗位'}（{detailApp.jobId}）</div>}
          <div className="small">简历版本：{detailVersion ? `${detailVersion.name}（${detailVersion.id}）· 冻结于 ${detailVersion.confirmedAt.slice(0, 10)} · ${detailVersion.contentSnapshot.length} 条快照事实` : detailApp?.resumeVersionId ? `已绑定 ${detailApp.resumeVersionId}，但版本记录不存在` : '未绑定'}</div>
          {detail.link && <div className="small">链接：{detail.link}</div>}
          <div className="evidence">时间提取依据：{detail.rawTimeText} · {detail.timezone}<br />通知原文：{detail.rawText}</div>
          {detail.sourceMessages && detail.sourceMessages.length > 0 && (
            <>
              <div className="section-title">来源消息历史（{detail.sourceMessages.length}）</div>
              <p className="small muted">同一事件可能对应多封通知（如初约＋改期）。全部保留，改期沿用事件 id。</p>
              {detail.sourceMessages.map((m, i) => (
                <div key={i} className="history-line">
                  <span className="small muted">{m.receivedAt.slice(0, 16).replace('T', ' ')}{m.messageId && ` · 来源 ID ${m.messageId}`}</span>
                  <div className="small">{m.rawText}</div>
                </div>
              ))}
            </>
          )}
          {detail.applicationId && (
            <div className="row" style={{ marginTop: 8 }}>
              <a className="btn sm" href={`#/schedule/kanban/${detail.applicationId}`}>查看申请</a>
              {detail.type === 'INTERVIEW' && <a className="btn sm" href={`#/interview/${teammateContext}`}>去模拟面试</a>}
              {(detail.type === 'WRITTEN_TEST' || detail.type === 'ASSESSMENT') && <a className="btn sm" href={`#/assessment/${teammateContext}`}>去网申测评</a>}
            </div>
          )}
          <div className="section-title">事件时间线</div>
          {detail.history.map((h, i) => (
            <div key={i} className="history-line">{h.at.slice(0, 16).replace('T', ' ')} · {h.action} · {h.detail}</div>
          ))}
        </Modal>
      )}
    </div>
  )
}