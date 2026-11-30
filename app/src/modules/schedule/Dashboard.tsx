// B1 数据仪表盘：全部统计由真实保存的申请与事件计算；演示数据明确标记。
import { useEffect, useState } from 'react'
import { useStorageMode, useStore } from '../../core/store'
import { getJobSourceStatus } from '../../core/jobClient'
import { loadPracticeSessions } from '../../core/practiceStore'
import { loadExerciseAttempts } from '../../core/exerciseStore'
import { recommendNextStep, type NextStepRecommendation } from '../../core/nextStep'
import {
  STAGE_LABEL, STAGE_ORDER, EVENT_TYPE_LABEL, SUBMISSION_LABEL,
  type EventType, type ProgressStage,
} from '../../core/types'
import { fmtLocal } from '../../core/notice'
import { Badge, Empty } from '../../components/ui'

const two = (n: number) => String(n).padStart(2, '0')
const HOUR = 3600e3

function eventTone(type: EventType): 'brand' | 'bad' | 'warn' | 'info' | 'muted' {
  if (type === 'INTERVIEW') return 'brand'
  if (type === 'DEADLINE') return 'bad'
  if (type === 'WRITTEN_TEST' || type === 'ASSESSMENT') return 'warn'
  if (type === 'MATERIAL') return 'info'
  return 'muted'
}

function eventClass(type: EventType): string {
  if (type === 'INTERVIEW') return 'interview'
  if (type === 'WRITTEN_TEST' || type === 'ASSESSMENT') return 'test'
  if (type === 'DEADLINE') return 'deadline'
  if (type === 'MATERIAL') return 'material'
  return 'other'
}

function stageTone(st: ProgressStage): 'ok' | 'bad' | 'brand' | 'warn' | 'muted' {
  if (st === 'OFFER') return 'ok'
  if (st === 'REJECTED') return 'bad'
  if (st === 'INTERVIEW') return 'brand'
  if (st === 'ASSESSMENT') return 'warn'
  return 'muted'
}

function stageSourceLabel(src: string): string {
  if (src === 'MANUAL') return '手工'
  if (src === 'EVENT') return '日程'
  if (src === 'IMPORT') return '导入'
  return src
}

function untilText(ms: number): string {
  if (ms <= 0) return '进行中'
  const mins = Math.floor(ms / 60000)
  const h = Math.floor(mins / 60)
  const d = Math.floor(h / 24)
  if (d > 0) return `${d} 天 ${two(h % 24)}:${two(mins % 60)}`
  return `${two(h)}:${two(mins % 60)}`
}

function timeInTz(iso: string, tz: string): string {
  try {
    return new Intl.DateTimeFormat('zh-CN', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso))
  } catch {
    return iso.slice(11, 16)
  }
}

function tzShort(tz: string): string {
  if (tz === 'Asia/Hong_Kong') return 'HKT'
  if (tz === 'Asia/Shanghai') return 'CST'
  if (tz === 'America/Chicago') return 'CT'
  return tz
}

function dayLabel(d: Date): string {
  return new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', weekday: 'short' })
    .format(d)
    .replace(/(周[一二三四五六日])$/, ' $1')
}

function dayKey(d: Date): string {
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`
}

function useNow(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 30000)
    return () => window.clearInterval(t)
  }, [])
  return now
}

function NextStepCard({ step }: { step: NextStepRecommendation }) {
  return (
    <section className="card next-step-card" aria-label="推荐下一步">
      <div className="row spread">
        <div>
          <div className="small muted">推荐下一步</div>
          <h3>{step.title}</h3>
        </div>
        <Badge tone="brand">一个主要动作</Badge>
      </div>
      <p className="small muted">{step.detail}</p>
      <a className="btn primary" href={step.href}>继续这一步</a>
    </section>
  )
}

export function Dashboard() {
  const s = useStore()
  const storageMode = useStorageMode()
  const now = useNow()
  const [open, setOpen] = useState<string | null>(null)
  const [searchHealth, setSearchHealth] = useState<'unknown' | 'available' | 'unavailable'>('unknown')
  const [practiceSessions, setPracticeSessions] = useState<ReturnType<typeof loadPracticeSessions>['sessions']>([])
  const [exerciseAttempts, setExerciseAttempts] = useState<ReturnType<typeof loadExerciseAttempts>['attempts']>([])

  useEffect(() => {
    let cancelled = false
    const practice = loadPracticeSessions()
    const exercises = loadExerciseAttempts()
    if (!cancelled) {
      setPracticeSessions(practice.sessions)
      setExerciseAttempts(exercises.attempts)
    }
    void getJobSourceStatus().then(result => {
      if (!cancelled) setSearchHealth(result.ok && result.data.available ? 'available' : 'unavailable')
    })
    return () => { cancelled = true }
  }, [storageMode])

  const nextStep = recommendNextStep(s, {
    now, isDemo: storageMode === 'demo', searchHealth, practiceSessions, exerciseAttempts,
  })
  const apps = s.applications
  const count = (st: ProgressStage) => apps.filter(a => a.progressStage === st).length
  const confirmedEvents = s.events.filter(e => e.status === 'CONFIRMED')
  const upcoming = confirmedEvents
    .filter(e => new Date(e.startUtc).getTime() >= now)
    .sort((a, b) => a.startUtc.localeCompare(b.startUtc))
  const next = upcoming[0]
  const nextApp = next?.applicationId ? apps.find(a => a.id === next.applicationId) : undefined
  const upcomingDeadlines = confirmedEvents
    .filter(e => e.deadlineUtc && new Date(e.deadlineUtc).getTime() >= now)
    .sort((a, b) => a.deadlineUtc!.localeCompare(b.deadlineUtc!))
    .slice(0, 6)
  const overdue = confirmedEvents.filter(e => e.deadlineUtc && new Date(e.deadlineUtc).getTime() < now)
  const interviews48 = confirmedEvents.filter(e => {
    if (e.type !== 'INTERVIEW') return false
    const t = new Date(e.startUtc).getTime()
    return t >= now && t < now + 48 * HOUR
  }).length
  const inProgress = apps.filter(a => a.progressStage !== 'REJECTED' && a.progressStage !== 'WITHDRAWN').length
  const receipt = apps.filter(a => a.submissionState === 'RECEIPT_CONFIRMED').length
  const max = Math.max(1, ...STAGE_ORDER.map(count))
  const demoCount = apps.filter(a => a.isDemo).length

  const startOfDay = new Date(now)
  startOfDay.setHours(0, 0, 0, 0)
  const days = [0, 1, 2, 3].map(i => {
    const d = new Date(startOfDay)
    d.setDate(d.getDate() + i)
    return d
  })
  const end = new Date(startOfDay)
  end.setDate(end.getDate() + 4)
  const runwayEvents = confirmedEvents
    .filter(e => {
      const t = new Date(e.startUtc).getTime()
      return t >= startOfDay.getTime() && t < end.getTime()
    })
    .sort((a, b) => a.startUtc.localeCompare(b.startUtc))
  const eventsOf = (d: Date) => runwayEvents.filter(e => dayKey(new Date(e.startUtc)) === dayKey(d))

  const d0 = new Date(now)

  if (apps.length === 0) {
    return (
      <div>
        <div className="page-head">
          <div>
            <h1>今天，{d0.getMonth() + 1} 月 {d0.getDate()} 日</h1>
            <div className="sub">还没有投递记录。先找到目标岗位，再开始第一份投递。</div>
          </div>
        </div>
        <NextStepCard step={nextStep} />
        <div className="card">
          <h3>从找岗位开始</h3>
          <p className="muted">有申请记录后，这里会展示进度统计、未来安排和申请进程。</p>
          <ul className="clean small muted">
            <li>1. 在岗位搜索中检索已收录岗位，或手动导入岗位 JD。</li>
            <li>2. 为该岗位定制简历并冻结版本。</li>
            <li>3. 生成投递准备单，由你本人到官方入口提交。</li>
          </ul>
          <div className="row" style={{ marginTop: 10 }}>
            <a className="btn primary sm" href="#/search">去找岗位</a>
            <a className="btn sm" href="#/resume/tailored">定制简历</a>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>今天，{d0.getMonth() + 1} 月 {d0.getDate()} 日</h1>
          <div className="sub">
            {interviews48} 场面试在 48 小时内 · {inProgress} 个申请在推进 · {receipt} 个已确认回执
          </div>
          <div className="gj-actions" style={{ marginTop: 12 }}>
            <a className="btn" href="#/search">去岗位清单</a>
            <a className="btn primary" href="#/schedule/kanban">查看申请看板</a>
          </div>
        </div>
        <a className="next-box" href="#/schedule/calendar" title="打开日历与待办">
          <div className="k">NEXT / 距下一场</div>
          <div className="v">{next ? untilText(new Date(next.startUtc).getTime() - now) : '—'}</div>
          <div className="s">
            {next
              ? `${fmtLocal(next.startUtc, next.timezone)} · ${nextApp ? `${s.jobs.find(j => j.id === nextApp.jobId)?.company ?? ''} ` : ''}${EVENT_TYPE_LABEL[next.type]} · ${next.timezone}`
              : '暂无已确认事项'}
          </div>
        </a>
      </div>

      <NextStepCard step={nextStep} />

      <div className="metrics">
        <a className="metric" href="#/schedule/kanban">
          <div className="n sig">{inProgress}</div>
          <div className="l">申请在推进 · {demoCount > 0 ? '含演示' : '已记录'}</div>
          <span className="go">打开投递看板 →</span>
        </a>
        <a className="metric" href="#/schedule/calendar">
          <div className="n amber">{interviews48}</div>
          <div className="l">面试 · 48 小时内</div>
          <span className="go">打开日历 →</span>
        </a>
        <a className="metric" href="#/schedule/kanban">
          <div className="n">{count('WAITING') + count('APPLIED')}</div>
          <div className="l">等待回复 · 含自报已投</div>
          <span className="go">查看申请详情 →</span>
        </a>
        <a className="metric" href="#/schedule/kanban">
          <div className="n blue">{count('OFFER')}</div>
          <div className="l">Offer · 未通过 {count('REJECTED')}</div>
          <span className="go">查看申请详情 →</span>
        </a>
      </div>

      {demoCount > 0 && (
        <div className="note">
          统计含 {demoCount} 条<b>虚构演示申请</b>（已标记），非真实求职结果；演示数据不进入个人空间。
        </div>
      )}

      <section className="runway">
        <div className="runway-head">
          <h2>未来 4 天</h2>
          <span className="hint">已确认事项 · 按本机时区 · 实时倒计时</span>
        </div>
        <div className="days">
          {days.map((d, i) => {
            const items = eventsOf(d)
            return (
              <div className={`day${i === 0 ? ' now' : ''}`} key={dayKey(d)}>
                <div className="day-head">
                  <b>{dayLabel(d)}</b>
                  <span>{i === 0 ? 'NOW' : two(i)}</span>
                </div>
                <div className="tick" />
                {items.length === 0
                  ? <div className="ev empty">无已确认事项</div>
                  : items.map(e => {
                    const app = e.applicationId ? apps.find(a => a.id === e.applicationId) : undefined
                    return (
                      <a className={`ev ${eventClass(e.type)}`} key={e.id} href={`#/schedule/calendar/${e.id}`}>
                        <span className="t">{timeInTz(e.startUtc, e.timezone)}</span>
                        <span className="n">{e.title}</span>
                        <span className="m">{app ? s.jobs.find(j => j.id === app.jobId)?.company ?? '关联申请' : '独立'} · {tzShort(e.timezone)}{e.isDemo ? ' · 示例' : ''}</span>
                      </a>
                    )
                  })}
              </div>
            )
          })}
        </div>
      </section>

      <section className="flights">
        <div className="flights-scroll">
          <div className="flights-head">
            <span>序号</span><span>申请</span><span>阶段</span><span>下一事件</span><span>版本 / 提交</span><span />
          </div>
          {apps.map((a, idx) => {
            const job = s.jobs.find(j => j.id === a.jobId)
            const version = a.resumeVersionId ? s.versions.find(v => v.id === a.resumeVersionId) : undefined
            const nextEvent = upcoming.find(e => e.applicationId === a.id)
            const appEvents = s.events.filter(e => e.applicationId === a.id).sort((x, y) => x.startUtc.localeCompare(y.startUtc))
            const expanded = open === a.id
            return (
              <div className={`flight${expanded ? ' open' : ''}`} key={a.id}>
                <div
                  className="flight-sum"
                  role="button"
                  tabIndex={0}
                  aria-expanded={expanded}
                  onClick={() => setOpen(expanded ? null : a.id)}
                  onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpen(expanded ? null : a.id) } }}
                >
                  <div className="fid">{two(idx + 1)}</div>
                  <div className="fmain">
                    <div className="fco">{job?.company ?? '未知公司'} {a.isDemo && <Badge tone="warn">演示</Badge>}</div>
                    <div className="frole">{job?.title ?? '未知岗位'}{job?.region ? ` · ${job.region}` : ''}</div>
                  </div>
                  <div className="fstage"><Badge tone={stageTone(a.progressStage)}>{STAGE_LABEL[a.progressStage]}</Badge></div>
                  <div className="fnext">
                    <span className="t"><span className="mobile-label">下一事件 </span>{nextEvent ? `${fmtLocal(nextEvent.startUtc, nextEvent.timezone)} · ${EVENT_TYPE_LABEL[nextEvent.type]}` : '无已确认事项'}</span>
                    <span className="m">{nextEvent ? nextEvent.title : '等待下一步'}</span>
                  </div>
                  <div className="fmeta">
                    <span className="mobile-label">版本 </span><b>{version ? version.name : '未绑定版本'}</b><br />
                    <span className="mobile-label">提交 </span>{SUBMISSION_LABEL[a.submissionState]}
                  </div>
                  <span className="fgo">→</span>
                </div>
                {expanded && (
                  <div className="flight-detail">
                    <div>
                      <b>简历版本</b>
                      {version
                        ? <>{version.name}<br />冻结于 {version.confirmedAt.slice(0, 10)} · {version.contentSnapshot.length} 条快照事实</>
                        : <>未绑定版本。投递前应锁定该岗简历快照。</>}
                    </div>
                    <div>
                      <b>提交与阶段</b>
                      {SUBMISSION_LABEL[a.submissionState]}
                      {a.evidenceRef ? <><br />回执引用：{a.evidenceRef}</> : <><br />无回执引用</>}
                      <br />阶段来源：{stageSourceLabel(a.stageSource)}
                    </div>
                    <div>
                      <b>关联事件</b>
                      {appEvents.length === 0 ? '暂无面试 / 测评 / 截止事件' : appEvents.slice(0, 3).map(e => (
                        <div key={e.id}>
                          <a href={`#/schedule/calendar/${e.id}`}>{EVENT_TYPE_LABEL[e.type]} · {e.title}</a>
                        </div>
                      ))}
                      <div style={{ marginTop: 6 }}>
                        <a href={`#/schedule/kanban/${a.id}`}>申请详情</a>
                        <a href={`#/resume/tailored/${a.jobId}`}>定制简历</a>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </section>

      <div className="note sig">口径：进度阶段 ≠ 提交状态。自报已投不计为官方确认；无来源方回执不标确认成功。</div>

      <div className="grid cols-2" style={{ marginTop: 14 }}>
        <div className="card">
          <h3>各阶段分布</h3>
          {STAGE_ORDER.map(st => (
            <div className="bar-row" key={st}>
              <span style={{ width: 64 }}>{STAGE_LABEL[st]}</span>
              <div className="bar-track"><div className="bar-fill" style={{ width: `${(count(st) / max) * 100}%` }} /></div>
              <b style={{ width: 20, textAlign: 'right' }}>{count(st)}</b>
            </div>
          ))}
          <div className="small muted" style={{ marginTop: 6 }}>全部由已保存申请计算；演示申请计入并单独标记。</div>
        </div>
        <div className="card">
          <h3>即将截止</h3>
          {upcomingDeadlines.length === 0 ? <Empty text="暂无未来截止事项" /> : upcomingDeadlines.map(e => (
            <div key={e.id} className="map-line">
              <Badge tone={eventTone(e.type)}>{EVENT_TYPE_LABEL[e.type]}</Badge>
              <span>{e.title}</span>
              {e.isDemo && <Badge tone="warn">演示</Badge>}
              <span className="small muted">截止 {fmtLocal(e.deadlineUtc!, e.timezone)}（{e.timezone}）</span>
              <a className="link small" href={`#/schedule/calendar/${e.id}`}>查看事件</a>
            </div>
          ))}
          {overdue.length > 0 && (
            <div className="notice bad small">
              <b>已逾期 {overdue.length} 项：</b>
              {overdue.map(e => <div key={e.id}>{e.title} · 截止 {fmtLocal(e.deadlineUtc!, e.timezone)} · <a className="link" href={`#/schedule/calendar/${e.id}`}>查看事件</a></div>)}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
