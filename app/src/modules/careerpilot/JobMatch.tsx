import { useEffect, useMemo, useState } from 'react'
import { useStore } from '../../core/store'
import { markJobVersionMatched } from '../../core/actions'
import {
  analyzeJobMatch,
  matchSummary,
  requirementLevelLabel,
  type JobRequirement,
  type MatchLevel,
} from '../../core/jobMatch'
import { Badge, DemoTag, Empty, navigate } from '../../components/ui'
import { versionsForJob } from '../../core/jobScope'

const GROUP_META: Record<MatchLevel, { title: string; tone: 'ok' | 'warn' | 'bad'; note: string }> = {
  SUPPORTED: { title: '已支持', tone: 'ok', note: '版本快照中能追溯事实证据' },
  PARTIAL: { title: '部分支持', tone: 'warn', note: '有关键词交集，但证据不完整' },
  MISSING: { title: '缺失', tone: 'bad', note: '当前版本内没有可核对证据' },
}

function RequirementCard({ req }: { req: JobRequirement }) {
  const tone = GROUP_META[req.level].tone
  return (
    <div className="fact-item match-req">
      <div className="row spread">
        <div className="row" style={{ gap: 6 }}>
          <Badge tone={req.kind === 'REQUIREMENT' ? 'brand' : 'muted'}>
            {req.kind === 'REQUIREMENT' ? '要求' : '职责'}
          </Badge>
          <b className="small">{req.text}</b>
        </div>
        <Badge tone={tone}>{requirementLevelLabel(req.level)} · {req.coverage}%</Badge>
      </div>
      <div className="small muted" style={{ marginTop: 4 }}>{req.reason}</div>
      {req.evidence.length > 0 ? (
        <div style={{ marginTop: 6 }}>
          {req.evidence.map(e => (
            <div className="evidence" key={`${e.factId}@${e.revision}`}>
              <div className="row spread">
                <span><b>{e.title}</b> <span className="muted">· 修订 {e.revision}</span></span>
                <span>{e.org}{e.dateRange ? ` · ${e.dateRange}` : ''}</span>
              </div>
              <div style={{ marginTop: 2 }}>{e.text.length > 180 ? `${e.text.slice(0, 180)}…` : e.text}</div>
              <div className="small">命中：{e.matchedTerms.join('、')}</div>
            </div>
          ))}
        </div>
      ) : (
        <div className="small muted" style={{ marginTop: 6 }}>无版本内证据；请补充事实或如实说明缺口。</div>
      )}
    </div>
  )
}

function RequirementGroup({ level, items }: { level: MatchLevel; items: JobRequirement[] }) {
  const meta = GROUP_META[level]
  return (
    <div className="card" style={{ marginBottom: 0 }}>
      <div className="row spread">
        <div>
          <h3><Badge tone={meta.tone}>{meta.title}</Badge> {items.length} 条</h3>
          <div className="small muted">{meta.note}</div>
        </div>
      </div>
      <div style={{ marginTop: 8 }}>
        {items.length ? items.map(r => <RequirementCard key={r.id} req={r} />) : <Empty text={`没有${meta.title}项`} />}
      </div>
    </div>
  )
}

export function JobMatch({ initialJobId, initialVersionId }: { initialJobId?: string; initialVersionId?: string }) {
  const s = useStore()
  const [jobId, setJobId] = useState(() => (
    initialJobId && s.jobs.some(j => j.id === initialJobId) ? initialJobId : s.jobs[0]?.id ?? ''
  ))
  const [versionId, setVersionId] = useState(initialVersionId ?? '')
  const [marked, setMarked] = useState(false)

  useEffect(() => {
    if (initialJobId && s.jobs.some(j => j.id === initialJobId)) setJobId(initialJobId)
  }, [initialJobId, s.jobs])
  useEffect(() => {
    if (initialVersionId) setVersionId(initialVersionId)
  }, [initialVersionId])

  const job = s.jobs.find(j => j.id === jobId) ?? s.jobs[0]
  const jobVersions = useMemo(() => versionsForJob(s.versions, job?.id ?? ''), [s.versions, job?.id])
  const versionOptions = useMemo(() => {
    if (!job) return []
    return s.versions.filter(v => v.jobId === job.id || v.jobId === null)
  }, [job, s.versions])
  const version = versionOptions.find(v => v.id === versionId)
    ?? versionOptions.find(v => v.jobId === job?.id)
    ?? versionOptions[0]
  const matched = !!job && !!version && (marked || !!s.workflowProgress?.matchedJobVersions?.includes(`${job.id}:${version.id}`))

  useEffect(() => { setMarked(false) }, [job?.id, version?.id])

  // 选中岗位/版本必须立即成为当前路由上下文；助手的“这个岗位”只认这里。
  useEffect(() => {
    if (!job) return
    const target = version ? `#/match/${job.id}/${version.id}` : `#/match/${job.id}`
    if (location.hash === target) return
    history.replaceState(null, '', target)
    window.dispatchEvent(new Event('hashchange'))
  }, [job?.id, version?.id])

  useEffect(() => {
    if (job && version && version.id !== versionId && versionOptions.some(v => v.id === version.id)) {
      setVersionId(version.id)
    }
  }, [job, version, versionId, versionOptions])

  const result = job && version ? analyzeJobMatch(job, version) : null
  const usingMaster = !!version && version.jobId === null

  return (
    <div>
      <div className="row spread gj-module-head">
        <div>
          <h2>岗位匹配</h2>
          <div className="small muted">基于当前岗位与你冻结的简历版本动态对照；每条证据都回到具体经历。</div>
        </div>
        <div className="gj-head-right">
          <Badge tone="info">基础匹配</Badge>
          <a className="btn sm" href="#/search">打开岗位搜索</a>
          <a className="btn sm primary" href={job ? `#/resume/tailored/${job.id}` : '#/resume/tailored'}>定制简历</a>
        </div>
      </div>

      <div className="notice info">
        匹配只读取所选版本的简历快照与审核表达，不会修改你的资料或版本；结果仅作参考，最终以人工判断为准。
      </div>

      {!s.jobs.length ? <Empty text="暂无岗位。请先在定制简历中新增岗位。" /> : (
        <>
          <div className="card">
            <div className="grid cols-2">
              <label className="form-field">
                <span className="form-label">岗位</span>
                <select value={job?.id ?? ''} onChange={e => {
                  const next = e.target.value
                  setJobId(next)
                  setVersionId('')
                  navigate(`#/match/${next}`)
                }}>
                  {s.jobs.map(j => <option key={j.id} value={j.id}>{j.company} · {j.title}{j.isDemo ? '（演示）' : ''}</option>)}
                </select>
              </label>
              <label className="form-field">
                <span className="form-label">简历版本（冻结快照）</span>
                <select value={version?.id ?? ''} onChange={e => {
                  const next = e.target.value
                  setVersionId(next)
                  if (job) navigate(`#/match/${job.id}/${next}`)
                }} disabled={!versionOptions.length}>
                  {versionOptions.map(v => (
                    <option key={v.id} value={v.id}>
                      {v.name}{v.jobId === null ? '（母版）' : ''}{v.isDemo ? '（示例）' : ''}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {job && !version && (
              <div className="notice warn small">
                「{job.company} · {job.title}」还没有冻结的简历版本（也没有可用的母版）。先为该岗位创建并冻结版本，回到本页后会自动继续匹配。
                <div className="row" style={{ marginTop: 6 }}>
                  <a className="btn sm primary" href={`#/resume/tailored/${job.id}`}>为该岗位创建第一版</a>
                  <a className="btn sm" href="#/resume/master">先补充主简历</a>
                </div>
              </div>
            )}
            {job && usingMaster && (
              <div className="notice info small">
                {jobVersions.length
                  ? '当前使用母版快照匹配，不借用其他岗位的旧版本。若要有更准确的岗位证据，建议先冻结该岗位的定制版本。'
                  : `「${job.company} · ${job.title}」还没有该岗位的冻结版本。当前仅用母版快照匹配，不会借用其他岗位版本。`}
                <a className="btn sm" style={{ marginLeft: 8 }} href={`#/resume/tailored/${job.id}`}>
                  {jobVersions.length ? '去创建' : '为该岗位创建第一版'}
                </a>
              </div>
            )}
            {job && (
              <div className="row small muted">
                <span>{job.company}</span><span>·</span><span>{job.title}</span><span>·</span><span>{job.region}</span>
                {job.isDemo && <DemoTag />}
                {version && <Badge tone="muted">版本冻结于 {version.confirmedAt.slice(0, 10)}</Badge>}
                {version && <Badge tone="muted">{version.contentSnapshot.length} 条事实</Badge>}
              </div>
            )}
            {result && (
              <div className="row spread" style={{ marginTop: 10 }}>
                <div className="small">
                  <b>{matchSummary(result)}</b>
                  <span className="muted"> · 仅展示规则可解析项，最终以人工判断为准。</span>
                </div>
                <div className="row" style={{ gap: 6 }}>
                  {job && version && (matched
                    ? <a className="btn sm" href="#/schedule/dashboard">查看下一步</a>
                    : <button className="btn sm" onClick={() => { markJobVersionMatched(job.id, version.id); setMarked(true) }}>标记匹配完成</button>)}
                  {job && <a className="btn sm" href={`#/resume/tailored/${job.id}`}>去定制简历 →</a>}
                </div>
              </div>
            )}
            {result && matched && <div className="notice ok small" style={{ marginTop: 8 }}>匹配完成已保存；不会修改岗位、事实或冻结版本。</div>}
            {result && !result.isDemo && (job?.isDemo || version?.isDemo) && (
              <div className="notice warn small">岗位与版本的示例身份不一致，请核对数据来源。</div>
            )}
          </div>

          {job && (
            <div className="card">
              <div className="row spread">
                <h3>JD 原文</h3>
                <span className="tag-note">只读</span>
              </div>
              <div className="jd-box">{job.jdOriginal}</div>
            </div>
          )}

          {result && (
            <>
              <div className="grid cols-3" style={{ alignItems: 'start' }}>
                <RequirementGroup level="SUPPORTED" items={result.supported} />
                <RequirementGroup level="PARTIAL" items={result.partial} />
                <RequirementGroup level="MISSING" items={result.missing} />
              </div>
              <div className="card" style={{ marginTop: 14 }}>
                <h3>计算说明</h3>
                <ul className="clean small muted">
                  {result.notes.map(n => <li key={n}>· {n}</li>)}
                </ul>
              </div>
            </>
          )}
        </>
      )}
    </div>
  )
}