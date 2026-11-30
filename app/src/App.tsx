import { useEffect, useState } from 'react'
import { useStore, useStorageMode, switchStorageMode, legacyPending, migrateLegacyToPersonal, keepLegacyData, useStorageIssue, retryActiveStorage } from './core/store'
import { MasterResume } from './modules/resume/MasterResume'
import { TailoredResume } from './modules/resume/TailoredResume'
import { ApplicationFields } from './modules/resume/ApplicationFields'
import { Dashboard } from './modules/schedule/Dashboard'
import { Kanban } from './modules/schedule/Kanban'
import { CalendarView } from './modules/schedule/CalendarView'
import { NoticeInbox } from './modules/schedule/NoticeInbox'
import { Placeholder } from './modules/placeholder/Placeholder'
import { JobSearch } from './modules/careerpilot/JobSearch'
import { ApplicationPrep } from './modules/careerpilot/ApplicationPrep'
import { Assessment } from './modules/careerpilot/Assessment'
import { JobMatch } from './modules/careerpilot/JobMatch'
import { ResumeAudit } from './modules/careerpilot/ResumeAudit'
import { MockInterview } from './modules/careerpilot/MockInterview'
import { Assistant } from './components/Assistant'
import { OpeningAnimation } from './components/OpeningAnimation'
import { isActiveFact } from './core/dedup'

const MODULES = [
  { key: 'resume', label: '简历中心', short: '简历', mine: true },
  { key: 'match', label: '岗位匹配', short: '匹配', mine: true },
  { key: 'search', label: '岗位搜索', short: '搜索', mine: true },
  { key: 'apply', label: '岗位投递', short: '投递', mine: true },
  { key: 'schedule', label: '投后日程', short: '日程', mine: true },
  { key: 'assessment', label: '网申测评', short: '测评', mine: true },
  { key: 'interview', label: 'AI 面试', short: '面试', mine: true },
]

const RAIL_GROUPS: { label: string; items: { key: string; href: string; label: string; icon: string }[] }[] = [
  {
    label: '工作台',
    items: [{ key: 'overview', href: '#/schedule/dashboard', label: '求职总览', icon: 'overview' }],
  },
  {
    label: '求职流程',
    items: [
      { key: 'resume', href: '#/resume', label: '简历中心', icon: 'resume' },
      { key: 'match', href: '#/match', label: '岗位匹配', icon: 'match' },
      { key: 'search', href: '#/search', label: '岗位搜索', icon: 'search' },
      { key: 'apply', href: '#/apply', label: '岗位投递', icon: 'apply' },
      { key: 'schedule', href: '#/schedule/calendar', label: '投后日程', icon: 'schedule' },
    ],
  },
  {
    label: '练习与提升',
    items: [
      { key: 'assessment', href: '#/assessment', label: '网申测评', icon: 'assessment' },
      { key: 'interview', href: '#/interview', label: 'AI 面试', icon: 'interview' },
    ],
  },
]

const SUBTABS: Record<string, { key: string; label: string }[]> = {
  resume: [
    { key: 'master', label: '主简历' },
    { key: 'tailored', label: '定制简历' },
    { key: 'audit', label: '简历诊断' },
    { key: 'fields', label: '网申填写字段' },
  ],
  schedule: [
    { key: 'dashboard', label: '数据仪表盘' },
    { key: 'kanban', label: '投递进度看板' },
    { key: 'calendar', label: '日历与待办' },
    { key: 'notices', label: '招聘通知解析' },
  ],
}

const TOP_DATE = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short',
}).format(new Date()).replace(/(周[一二三四五六日])$/, ' $1')

const two = (n: number) => String(n).padStart(2, '0')

function ModuleIcon({ k }: { k: string }) {
  const common = { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const }
  if (k === 'overview') return <svg {...common}><rect x="4" y="4" width="7" height="7" rx="1.5" /><rect x="13" y="4" width="7" height="7" rx="1.5" /><rect x="4" y="13" width="7" height="7" rx="1.5" /><rect x="13" y="13" width="7" height="7" rx="1.5" /></svg>
  if (k === 'resume') return <svg {...common}><path d="M7 3h7l4 4v14H7z" /><path d="M14 3v4h4" /><path d="M9 12h6M9 16h4" /></svg>
  if (k === 'match') return <svg {...common}><path d="M4 7h10M18 7h2M4 17h2M10 17h10" /><circle cx="16" cy="7" r="2" /><circle cx="8" cy="17" r="2" /></svg>
  if (k === 'search') return <svg {...common}><circle cx="11" cy="11" r="6" /><path d="m16 16 4 4" /></svg>
  if (k === 'apply') return <svg {...common}><path d="M4 5h16v14H4z" /><path d="M4 8h16M8 12h8M8 15h5" /></svg>
  if (k === 'schedule') return <svg {...common}><rect x="4" y="5" width="16" height="15" rx="1.5" /><path d="M4 9h16M8 3v4M16 3v4" /><path d="M8 13h3v3H8z" /></svg>
  if (k === 'assessment') return <svg {...common}><path d="M5 4h14v16H5z" /><path d="M8 9h8M8 13h8M8 17h5" /></svg>
  return <svg {...common}><path d="M4 5h16v11H9l-4 4v-4H4z" /><path d="M8 9h8M8 12h5" /></svg>
}

function useRoute(): string[] {
  const [hash, setHash] = useState(location.hash)
  useEffect(() => {
    const h = () => setHash(location.hash)
    window.addEventListener('hashchange', h)
    return () => window.removeEventListener('hashchange', h)
  }, [])
  const parts = hash.replace(/^#\/?/, '').split('/')
  return [parts[0] || 'resume', parts[1] || '', parts.slice(2).join('/')]
}

export default function App() {
  const s = useStore()
  const storageMode = useStorageMode()
  const storageIssue = useStorageIssue()
  const [mod, sub, rest] = useRoute()
  const [assistantOpen, setAssistantOpen] = useState(false)
  const [legacyBanner, setLegacyBanner] = useState(() => legacyPending())
  const [storageMsg, setStorageMsg] = useState('')
  const activeMod = MODULES.some(m => m.key === mod) ? mod : 'resume'
  const tabs = SUBTABS[activeMod]
  const activeSub = tabs ? (tabs.some(t => t.key === sub) ? sub : tabs[0].key) : ''
  const moduleMeta = MODULES.find(m => m.key === activeMod)!
  const isOverview = activeMod === 'schedule' && activeSub === 'dashboard'

  let content: React.ReactNode
  if (activeMod === 'resume') {
    content = activeSub === 'master'
      ? <MasterResume />
      : activeSub === 'tailored'
        ? <TailoredResume initialJobId={rest || undefined} />
        : activeSub === 'audit'
          ? <ResumeAudit initialVersionId={rest || undefined} />
          : <ApplicationFields />
  } else if (activeMod === 'schedule') {
    content = activeSub === 'dashboard' ? <Dashboard /> : activeSub === 'kanban' ? <Kanban initialId={rest || undefined} /> : activeSub === 'calendar' ? <CalendarView initialEventId={rest || undefined} /> : <NoticeInbox />
  } else if (activeMod === 'match') {
    content = <JobMatch initialJobId={sub || undefined} initialVersionId={rest || undefined} />
  } else if (activeMod === 'interview') {
    const context = [sub, rest].filter(Boolean).join('/')
    content = <MockInterview context={context} />
  } else if (activeMod === 'search') {
    content = <JobSearch context={[sub, rest].filter(Boolean).join('/')} />
  } else if (activeMod === 'apply') {
    content = <ApplicationPrep context={[sub, rest].filter(Boolean).join('/')} />
  } else if (activeMod === 'assessment') {
    content = <Assessment context={[sub, rest].filter(Boolean).join('/')} />
  } else {
    const context = tabs ? rest : [sub, rest].filter(Boolean).join('/')
    content = <Placeholder moduleKey={activeMod} context={context} />
  }

  const confirmedFacts = s.facts.filter(f => isActiveFact(f) && f.confirmationStatus === 'CONFIRMED').length

  const tabCount = (key: string): string | null => {
    if (activeMod === 'resume') {
      if (key === 'master') return two(confirmedFacts)
      if (key === 'tailored' || key === 'audit') return two(s.versions.length)
      return null
    }
    if (activeMod === 'schedule') {
      if (key === 'dashboard' || key === 'kanban') return two(s.applications.length)
      if (key === 'calendar') return two(s.events.filter(e => e.status === 'CONFIRMED').length)
      return null
    }
    return null
  }

  const navActive = (key: string): boolean => {
    if (key === 'overview') return isOverview
    if (key === 'schedule') return activeMod === 'schedule' && !isOverview
    return activeMod === key
  }

  const hasNotices = !!storageIssue || !!legacyBanner || !!storageMsg || storageMode === 'demo'

  return (
    <div className="app gj-app">
      <OpeningAnimation />
      <aside className="gj-rail" aria-label="功能导航">
        <a className="gj-railbrand" href="#/schedule/dashboard" aria-label="OfferPilot 求职操作台" title="OfferPilot 求职操作台">
          <span className="gj-logo">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M4 8.5A2.5 2.5 0 0 1 6.5 6h11A2.5 2.5 0 0 1 20 8.5v9A2.5 2.5 0 0 1 17.5 20h-11A2.5 2.5 0 0 1 4 17.5z" />
              <path d="M9 6V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v1M4 11h16M10 14h4" />
            </svg>
          </span>
        </a>

        <nav className="gj-railnav" aria-label="模块">
          {RAIL_GROUPS.map((g, gi) => (
            <div className={`gj-railsection${gi > 0 ? ' separated' : ''}`} key={g.label}>
              {g.items.map(it => (
                <a
                  key={it.key}
                  className={`gj-railitem${navActive(it.key) ? ' active' : ''}`}
                  href={it.href}
                  aria-label={it.label}
                  data-tip={it.label}
                  aria-current={navActive(it.key) ? 'page' : undefined}
                >
                  <ModuleIcon k={it.icon} />
                </a>
              ))}
            </div>
          ))}
        </nav>

        <div className="gj-railfoot">
          <span className="gj-railhealth" role="status" aria-label="本地运行 · 不自动抓取" data-tip="本地运行 · 不自动抓取">
            <span className="gj-health-dot" />
          </span>
        </div>
      </aside>

      <div className="gj-main">
        <header className="gj-topbar">
          <a className="gj-mobile-brand" href="#/schedule/dashboard">
            <span className="gj-logo sm">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M4 8.5A2.5 2.5 0 0 1 6.5 6h11A2.5 2.5 0 0 1 20 8.5v9A2.5 2.5 0 0 1 17.5 20h-11A2.5 2.5 0 0 1 4 17.5z" />
                <path d="M9 6V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v1M4 11h16M10 14h4" />
              </svg>
            </span>
            <b>OfferPilot</b>
          </a>
          <nav className="gj-steps" aria-label="工作流程">
            {MODULES.map((m, i) => (
              <a
                key={m.key}
                className={`gj-step${activeMod === m.key ? ' active' : ''}`}
                href={`#/${m.key}`}
                title={m.label}
                aria-current={activeMod === m.key ? 'page' : undefined}
              >
                <ModuleIcon k={m.key} />
                <span className="gj-step-label">{m.label}</span>
                <span className="gj-step-no">{two(i + 1)}</span>
              </a>
            ))}
          </nav>
          <div className="gj-top-actions">
            <span className="gj-topdate">{TOP_DATE}</span>
            {storageMode === 'demo'
              ? <button className="btn sm ghost" onClick={() => switchStorageMode('personal')} title="返回个人空间">返回个人空间</button>
              : <button className="btn sm ghost" onClick={() => switchStorageMode('demo')} title="查看示例（虚构数据）">查看示例</button>}
            <button
              className={`btn sm gj-agent-toggle${assistantOpen ? ' on' : ''}`}
              onClick={() => setAssistantOpen(v => !v)}
              aria-expanded={assistantOpen}
              title={assistantOpen ? '收起求职助手' : '打开求职助手'}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M4 5h16v11H9l-4 4v-4H4z" />
                <path d="M8 9h8M8 12h5" />
              </svg>
              <span>助手</span>
            </button>
          </div>
        </header>

        <div className="gj-body">
          <div className="gj-content">
            {hasNotices && (
              <div className="notices gj-notices">
                {storageIssue && (
                  <div className="notice bad">
                    <b>个人数据读取失败，原数据未覆盖。</b>
                    <div className="small">
                      {storageIssue.message}
                      恢复前不会把空状态写回，请先备份原始数据或继续使用另一空间。
                    </div>
                    <div className="row" style={{ marginTop: 6 }}>
                      <button className="btn sm" onClick={() => {
                        const ok = retryActiveStorage()
                        setStorageMsg(ok ? '已重新读取，页面数据已刷新。' : '仍无法读取；原数据未被修改，请先备份或修复后再重试。')
                      }}>重试读取</button>
                    </div>
                  </div>
                )}
                {legacyBanner && (
                  <div className="notice warn">
                    <b>检测到旧版数据，未自动迁移或覆盖。</b>
                    <div className="small">可把非演示资料迁入个人空间；迁移后旧数据仍会保留，不会混入示例内容。</div>
                    <div className="row" style={{ marginTop: 6 }}>
                      <button className="btn sm primary" onClick={() => {
                        try {
                          const { imported, droppedDemo } = migrateLegacyToPersonal()
                          setLegacyBanner(false)
                          setStorageMsg(`已迁移到个人空间，共 ${imported.facts.length} 条真实资料；示例内容已排除 ${droppedDemo} 条。`)
                        } catch (e) {
                          setStorageMsg(`迁移未完成：${(e as Error).message}`)
                        }
                      }}>迁移到个人空间</button>
                      <button className="btn sm" onClick={() => { keepLegacyData(); setLegacyBanner(false); setStorageMsg('已保留旧版数据，不迁移。') }}>暂不迁移</button>
                    </div>
                  </div>
                )}
                {storageMsg && <div className="notice info small">{storageMsg}</div>}
                {storageMode === 'demo' && (
                  <div className="demo-banner">
                    <span className="demo-banner-text"><b>示例空间</b> · 全部为虚构演示数据，与个人资料严格隔离，不代表真实求职结果</span>
                    <button className="btn sm ghost" onClick={() => switchStorageMode('personal')}>返回个人空间</button>
                  </div>
                )}
              </div>
            )}

            {tabs && (
              <nav className="gj-tabs" aria-label={`${moduleMeta.label}子视图`}>
                {tabs.map(t => (
                  <a key={t.key} className={`gj-tab${activeSub === t.key ? ' active' : ''}`} href={`#/${activeMod}/${t.key}`}>
                    <span>{t.label}</span>
                    {tabCount(t.key) && <span className="gj-tabnum">{tabCount(t.key)}</span>}
                  </a>
                ))}
              </nav>
            )}

            <main className="main gj-maincontent">{content}</main>
          </div>

          {assistantOpen && (
            <>
              <div className="assistant-scrim" onClick={() => setAssistantOpen(false)} />
              <aside className="assistant gj-assistant" aria-label="求职助手">
                <Assistant onClose={() => setAssistantOpen(false)} />
              </aside>
            </>
          )}
        </div>
      </div>

      <nav className="gj-mobilenav" aria-label="模块">
        {MODULES.map(m => (
          <a key={m.key} className={activeMod === m.key ? 'active' : ''} href={`#/${m.key}`} title={m.label}>
            <ModuleIcon k={m.key} />
            <span>{m.short}</span>
          </a>
        ))}
      </nav>
    </div>
  )
}
