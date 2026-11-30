// 岗位搜索：只读已收录岗位库 + 诚实的手动 JD 导入；不自动抓取、不伪造实时结果。
import { useEffect, useMemo, useState } from 'react'
import { useStorageMode, useStore } from '../../core/store'
import { addJob } from '../../core/actions'
import {
  findExistingJob,
  isHttpUrl,
  JOBHUNTER_SOURCES,
  manualJobInput,
  normalizeSourceUrl,
  sourceLabel,
  toJobInput,
  type JobSearchItem,
  type JobSearchResult,
  type JobSourceStatus,
} from '../../core/jobSource'
import { getJobSourceStatus, searchJobs } from '../../core/jobClient'
import { Badge, DemoTag, Empty, Field } from '../../components/ui'

// 完整岗位名常常过于具体；只给出更短的检索词建议，不抓取新页面、不伪造结果。
export function fallbackKeywordFor(keyword: string): string {
  const raw = keyword.trim()
  if (!raw) return ''
  const shorter = raw
    .replace(/[（(][^）)]*[）)]/g, ' ')
    .replace(/[·|｜/、,，]+/g, ' ')
    .replace(/(高级|资深|初级|中级|实习|全职|兼职|校招|社招|远程|急招|急聘)/g, ' ')
    .replace(/分析师$/, '分析')
    .replace(/(开发工程师|工程师|产品经理|项目经理|分析师|经理|专员|助理|实习生|岗位|职位|招聘|工作)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!shorter || shorter.length < 2 || shorter === raw) return ''
  return shorter.slice(0, 40)
}

function fmtFetched(iso: string): string {
  try {
    return new Date(iso).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
  } catch {
    return iso
  }
}

export function JobSearch({ context }: { context?: string }) {
  const s = useStore()
  const storageMode = useStorageMode()
  const params = useMemo(() => new URLSearchParams((context ?? '').replace(/^\?/, '')), [context])
  const [keyword, setKeyword] = useState(params.get('kw') ?? '')
  const [location, setLocation] = useState(params.get('loc') ?? '')
  const [source, setSource] = useState(params.get('source') ?? '')
  const [jobType, setJobType] = useState('')
  const [status, setStatus] = useState<JobSourceStatus | null>(null)
  const [statusError, setStatusError] = useState('')
  const [statusBusy, setStatusBusy] = useState(false)
  const [result, setResult] = useState<JobSearchResult | null>(null)
  const [searchError, setSearchError] = useState('')
  const [searching, setSearching] = useState(false)
  const [fallbackKeyword, setFallbackKeyword] = useState('')
  const [openId, setOpenId] = useState('')
  const [msg, setMsg] = useState('')
  const [importedId, setImportedId] = useState('')
  const [form, setForm] = useState({ company: '', title: '', region: '', sourceUrl: '', jdOriginal: '' })
  const [formMsg, setFormMsg] = useState('')

  const refreshStatus = async () => {
    setStatusBusy(true)
    setStatusError('')
    const r = await getJobSourceStatus()
    if (r.ok) setStatus(r.data)
    else { setStatus(null); setStatusError(r.error) }
    setStatusBusy(false)
  }

  useEffect(() => { void refreshStatus() }, [])

  const doSearch = async (page = 1, keywordOverride?: string) => {
    setSearching(true)
    setSearchError('')
    setMsg('')
    setFallbackKeyword('')
    const effectiveKeyword = keywordOverride ?? keyword
    const r = await searchJobs({ keyword: effectiveKeyword, location, source: source || undefined, jobType: jobType || undefined, page, perPage: 20 })
    if (r.ok) {
      setResult(r.data)
      if (r.data.total === 0) {
        const shorter = fallbackKeywordFor(effectiveKeyword)
        if (shorter) setFallbackKeyword(shorter)
      }
    } else {
      setResult(null)
      setSearchError(r.note ? `${r.error}；${r.note}` : r.error)
    }
    setSearching(false)
  }

  const importItem = (item: JobSearchItem) => {
    setMsg('')
    if (item.isDemo && storageMode !== 'demo') {
      setMsg('虚构示例仅用于体验，不会加入个人岗位库；请在下方手动导入你确认过的岗位。')
      return
    }
    const existing = findExistingJob(s.jobs, item)
    if (existing) {
      setImportedId(existing.id)
      setMsg('该岗位已在你的岗位库，未重复导入。')
      return
    }
    try {
      const job = addJob(toJobInput(item))
      setImportedId(job.id)
      setMsg(`已加入岗位库（来源：${item.sourceLabel}）。可继续做匹配或定制简历。`)
    } catch (e) {
      setMsg((e as Error).message)
    }
  }

  const submitManual = () => {
    setFormMsg('')
    if (!form.company.trim() || !form.title.trim() || !form.jdOriginal.trim()) {
      setFormMsg('请至少填写公司、职位与 JD 原文；缺失信息不要编造。')
      return
    }
    if (form.sourceUrl.trim() && !isHttpUrl(form.sourceUrl.trim())) {
      setFormMsg('来源链接必须是 http(s) 地址；没有链接可以留空。')
      return
    }
    const normalized = normalizeSourceUrl(form.sourceUrl)
    if (normalized && s.jobs.some(j => normalizeSourceUrl(j.sourceUrl) === normalized)) {
      setFormMsg('同一来源链接已在岗位库，未重复导入。')
      return
    }
    try {
      const job = addJob(manualJobInput(form, { isDemo: storageMode === 'demo' }))
      setImportedId(job.id)
      setFormMsg(`已加入岗位库。${storageMode === 'demo' ? '当前为示例空间，录入内容仅用于体验。' : ''}`)
      setForm({ company: '', title: '', region: '', sourceUrl: '', jdOriginal: '' })
    } catch (e) {
      setFormMsg((e as Error).message)
    }
  }

  const total = result?.total ?? 0
  const canPrev = !!result && result.page > 1
  const canNext = !!result && result.page * result.perPage < total

  return (
    <div>
      <div className="row spread gj-module-head">
        <div>
          <h2>岗位搜索</h2>
          <div className="small muted">{status?.kind === 'examples' ? '源码示例：当前检索仅返回明确标注的虚构岗位。' : status?.kind === 'snapshot' ? '从公网来源收录的岗位快照。' : '从本机岗位库检索已收录岗位；结果来自来源方采集，未经本应用核验。'}</div>
        </div>
        <div className="gj-head-right">
          <Badge tone={status?.available ? 'ok' : 'warn'}>
            {statusBusy ? '检测中' : status?.kind === 'examples' ? '虚构示例 · 授权降级' : status?.available ? '搜索服务已连接' : '搜索服务不可用'}
          </Badge>
          <a className="btn sm" href="#/resume/tailored">定制简历</a>
          <a className="btn sm primary" href="#/apply">去投递准备</a>
        </div>
      </div>

      {status?.available && status.kind === 'snapshot' && (
        <div className="small muted" style={{ margin: '2px 0 12px' }}>
          {status.total ?? '—'} 个真实岗位 · 收录于 {status.publishedThrough ?? '—'} · 请以招聘方最新信息为准
        </div>
      )}

      {(!status?.available || status?.kind === 'examples') && (
        <div className={`notice ${status?.available ? 'ok' : 'warn'} small`}>
          {status?.available
            ? <>真实岗位快照的再分发许可未确认，已停止公开返回。当前 <b>{status.total ?? '—'}</b> 条均为虚构示例；请勿投递，可在下方手动导入已确认岗位。</>
            : <>搜索服务暂不可用。你仍可在下方手动导入岗位 JD，或稍后重试连接。</>}
          <button className="btn sm ghost" style={{ marginLeft: 8 }} onClick={() => void refreshStatus()} disabled={statusBusy} title={statusError || undefined}>
            重试连接
          </button>
        </div>
      )}

      <div className="card">
        <div className="grid cols-4">
          <Field label="关键词"><input value={keyword} onChange={e => setKeyword(e.target.value)} placeholder="岗位 / 公司关键词" maxLength={80} /></Field>
          <Field label="地区"><input value={location} onChange={e => setLocation(e.target.value)} placeholder="如 香港 / 深圳" maxLength={80} /></Field>
          <Field label="来源">
            <select value={source} onChange={e => setSource(e.target.value)}>
              <option value="">全部来源</option>
              {JOBHUNTER_SOURCES.map(x => <option key={x} value={x}>{sourceLabel(x)}</option>)}
            </select>
          </Field>
          <Field label="类型">
            <select value={jobType} onChange={e => setJobType(e.target.value)}>
              <option value="">全部</option>
              <option value="intern">实习</option>
              <option value="graduate">校招</option>
            </select>
          </Field>
        </div>
        <div className="row">
          <button className="btn primary" onClick={() => void doSearch(1)} disabled={searching}>{searching ? '检索中…' : status?.kind === 'examples' ? '搜索虚构示例' : '搜索已收录岗位'}</button>
          <span className="small muted">{status?.kind === 'examples' ? '仅用于体验检索与筛选，不代表真实在招岗位。' : `只检索${status?.kind === 'snapshot' ? '公网收录快照' : '本机已收录岗位'}，不会自动抓取新页面。`}</span>
        </div>
        {searchError && <div className="notice bad small" style={{ marginTop: 8 }}>{searchError}</div>}
        {msg && <div className="notice info small" style={{ marginTop: 8 }}>{msg}</div>}
        {importedId && (
          <div className="row small" style={{ marginTop: 6 }}>
            <a className="link" href={`#/match/${importedId}`}>去岗位匹配</a>
            <a className="link" href={`#/resume/tailored/${importedId}`}>去定制简历</a>
            <a className="link" href={`#/apply/job=${importedId}`}>去投递准备</a>
          </div>
        )}
      </div>

      {result && (
        <div className="card">
          <div className="row spread">
            <h3>检索结果</h3>
            <span className="small muted">共 {total} 条 · 第 {result.page} 页 · 更新于 {fmtFetched(result.fetchedAt)}</span>
          </div>
          <div className="small muted">{result.note}</div>
          {result.items.length === 0 ? (
            <div>
              <Empty text="没有匹配岗位。可调整条件，或在下方手动导入岗位。" />
              {fallbackKeyword && (
                <div className="notice warn small">
                  岗位名可能过于具体。可改用更短的关键词「{fallbackKeyword}」再检索一次。
                  <div style={{ marginTop: 6 }}>
                    <button
                      className="btn sm"
                      disabled={searching}
                      onClick={() => { setKeyword(fallbackKeyword); void doSearch(1, fallbackKeyword) }}
                    >
                      用「{fallbackKeyword}」重新搜索
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="grid">
              {result.items.map(item => {
                const existing = findExistingJob(s.jobs, item)
                const open = openId === item.stableId
                return (
                  <div
                    key={item.stableId}
                    className={`card gj-clickable${open ? ' is-open' : ''}`}
                    style={{ margin: 0 }}
                    role="button"
                    tabIndex={0}
                    aria-expanded={open}
                    onClick={() => setOpenId(open ? '' : item.stableId)}
                    onKeyDown={e => {
                      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpenId(open ? '' : item.stableId) }
                    }}
                  >
                    <div className="row spread">
                      <div>
                        <b>{item.title}</b>
                        <span className="muted"> · {item.company}</span>
                        {item.isDemo && <> <DemoTag /></>}
                      </div>
                      <div className="row">
                        <Badge tone="muted">{item.sourceLabel}</Badge>
                        {existing && <Badge tone="ok">已在岗位库</Badge>}
                      </div>
                    </div>
                    <div className="small muted">
                      {item.region || '地区未提供'} · {item.salaryText || '薪资未提供'} · {item.jobTypeLabel || item.jobType || '类型未提供'} · {item.education || '学历未提供'}
                      {item.publishedAt && ` · 发布 ${item.publishedAt}`}
                    </div>
                    <div className="small">
                      来源链接：{isHttpUrl(item.sourceUrl)
                        ? <a href={item.sourceUrl} target="_blank" rel="noreferrer noopener" onClick={e => e.stopPropagation()}>{item.sourceUrl}</a>
                        : <span className="muted">未提供；不得凭样例链接投递</span>}
                    </div>
                    <div className="row" style={{ marginTop: 8 }}>
                      {item.jdOriginal ? (
                        <button className="btn sm" onClick={e => { e.stopPropagation(); setOpenId(open ? '' : item.stableId) }}>{open ? '收起 JD' : '查看 JD'}</button>
                      ) : isHttpUrl(item.sourceUrl) ? (
                        <a className="btn sm" href={item.sourceUrl} target="_blank" rel="noreferrer noopener" onClick={e => e.stopPropagation()}>查看原始岗位</a>
                      ) : null}
                      <button className="btn primary sm" onClick={e => { e.stopPropagation(); importItem(item) }} disabled={!!existing || (item.isDemo && storageMode !== 'demo')}>
                        {existing ? '已在岗位库' : item.isDemo && storageMode !== 'demo' ? '虚构示例' : '加入岗位库'}
                      </button>
                      {!item.jdOriginal && <span className="small muted">来源未提供岗位描述；本应用不编造 JD。</span>}
                    </div>
                    {open && (
                      <div className="notice info small" style={{ marginTop: 8, whiteSpace: 'pre-wrap' }}>
                        {item.jdOriginal || '来源未提供 JD 原文；本应用不编造岗位描述。'}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
          <div className="row" style={{ marginTop: 10 }}>
            <button className="btn sm" onClick={() => void doSearch(result.page - 1)} disabled={!canPrev || searching}>上一页</button>
            <button className="btn sm" onClick={() => void doSearch(result.page + 1)} disabled={!canNext || searching}>下一页</button>
          </div>
        </div>
      )}

      <div className="card">
        <h3>手动导入 JD / 岗位</h3>
        <div className="small muted" style={{ marginBottom: 8 }}>
          可手动粘贴你已确认的 JD，或补充来源未提供的岗位描述。只填写你确认过的信息；缺失字段留空，不编造。示例空间录入的内容仅用于体验。
        </div>
        <div className="grid cols-2">
          <Field label="公司 *"><input value={form.company} onChange={e => setForm({ ...form, company: e.target.value })} maxLength={120} /></Field>
          <Field label="职位 *"><input value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} maxLength={120} /></Field>
          <Field label="地区"><input value={form.region} onChange={e => setForm({ ...form, region: e.target.value })} maxLength={80} /></Field>
          <Field label="来源链接（http/https，可留空）"><input value={form.sourceUrl} onChange={e => setForm({ ...form, sourceUrl: e.target.value })} maxLength={500} /></Field>
        </div>
        <Field label="JD 原文 *"><textarea rows={6} value={form.jdOriginal} onChange={e => setForm({ ...form, jdOriginal: e.target.value })} placeholder="粘贴岗位描述原文，保留原语言；不要粘贴个人隐私或登录凭据。" maxLength={20_000} /></Field>
        {formMsg && <div className="notice info small">{formMsg}</div>}
        <button className="btn primary" onClick={submitManual}>手动加入岗位库</button>
      </div>
    </div>
  )
}
