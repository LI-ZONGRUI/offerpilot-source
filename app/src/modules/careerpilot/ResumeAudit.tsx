import { useEffect, useMemo, useState } from 'react'
import { useStore } from '../../core/store'
import { markVersionDiagnosed } from '../../core/actions'
import { auditLevelLabel, auditResume, type AuditEvidenceLevel } from '../../core/resumeAudit'
import { Badge, DemoTag, Empty, HelpTip } from '../../components/ui'

const LEVEL_TONE: Record<AuditEvidenceLevel, 'ok' | 'warn' | 'bad'> = {
  STRONG: 'ok',
  QUANTIFY: 'warn',
  CAUTION: 'warn',
  UNSUPPORTED: 'bad',
}

function barColor(score: number): string {
  if (score >= 70) return 'var(--ok)'
  if (score >= 45) return 'var(--warn)'
  return 'var(--bad)'
}

export function ResumeAudit({ initialVersionId }: { initialVersionId?: string }) {
  const s = useStore()
  const [versionId, setVersionId] = useState(() => (
    initialVersionId && s.versions.some(v => v.id === initialVersionId)
      ? initialVersionId
      : s.versions[s.versions.length - 1]?.id ?? ''
  ))
  const [showFull, setShowFull] = useState(false)
  const [marked, setMarked] = useState(false)
  const [selectedJobId, setSelectedJobId] = useState(() => s.jobs[0]?.id ?? '')

  useEffect(() => {
    if (initialVersionId && s.versions.some(v => v.id === initialVersionId)) setVersionId(initialVersionId)
  }, [initialVersionId, s.versions])

  const version = s.versions.find(v => v.id === versionId) ?? s.versions[s.versions.length - 1]
  const diagnosed = !!version && (marked || !!s.workflowProgress?.diagnosedVersionIds?.includes(version.id))
  const job = useMemo(() => (
    version?.jobId ? s.jobs.find(j => j.id === version.jobId) ?? null : null
  ), [version, s.jobs])
  const audit = useMemo(() => (version ? auditResume(version, job) : null), [version, job])
  const priorities = useMemo(() => (audit ? audit.evidence.slice(0, 3) : []), [audit])

  useEffect(() => { setShowFull(false); setMarked(false) }, [version?.id])

  if (!version || !audit) {
    const selectedJob = s.jobs.find(j => j.id === selectedJobId) ?? s.jobs[0]
    return (
      <div>
        <Empty text="还没有可诊断的冻结简历版本。选择岗位并创建第一版，完成审核并冻结后即可回来诊断。" />
        {s.jobs.length > 0 && (
          <label className="form-field" style={{ marginTop: 12 }}>
            <span className="form-label">为哪个岗位创建第一版</span>
            <select value={selectedJob?.id ?? ''} onChange={e => setSelectedJobId(e.target.value)}>
              {s.jobs.map(j => (
                <option key={j.id} value={j.id}>{j.company} · {j.title}{j.isDemo ? '（演示）' : ''}</option>
              ))}
            </select>
          </label>
        )}
        <a className="btn primary" href={selectedJob ? `#/resume/tailored/${selectedJob.id}` : '#/search'}>
          {selectedJob ? '创建第一版' : '先添加岗位'}
        </a>
      </div>
    )
  }

  const primary = version.jobId
    ? { href: `#/resume/tailored/${version.jobId}`, label: '去修改并重新冻结' }
    : { href: '#/resume/tailored', label: '去定制岗位版本' }

  return (
    <div>
      <div className="card audit-bar">
        <div className="audit-bar-main">
          <label className="audit-version">
            <span className="small muted">诊断版本</span>
            <select value={version.id} onChange={e => setVersionId(e.target.value)}>
              {s.versions.map(v => (
                <option key={v.id} value={v.id}>
                  {v.name} · {v.id}{v.jobId === null ? '（母版）' : ''}{v.isDemo ? '（演示）' : ''}
                </option>
              ))}
            </select>
          </label>
          <div className="audit-bar-meta small muted">
            <span>{version.confirmedAt.slice(0, 10)} 冻结 · {version.contentSnapshot.length} 条事实</span>
            <HelpTip label="诊断说明">
              本地规则诊断，不调用模型。只读取该版本的冻结快照与已审核表达，不写入事实库或申请。评分用于自查，不等同企业筛选结果。
            </HelpTip>
          </div>
        </div>
        <div className="row audit-tags">
          {version.jobId === null && <Badge tone="warn">母版 · 不评估岗位相关性</Badge>}
          {version.isDemo && <DemoTag />}
          {audit.company && <span className="small muted">{audit.company} · {audit.jobTitle}</span>}
          {audit.personName && <span className="small muted">{audit.personName}{audit.personSchool ? ` · ${audit.personSchool}` : ''}</span>}
        </div>
      </div>

      <div className="card audit-overview">
        <div className="audit-score">
          <div className="num" style={{ color: barColor(audit.overall) }}>{audit.overall}</div>
          <div className="lbl">综合分 · 规则估读</div>
        </div>
        <div className="audit-summary">
          <h3>{audit.verdict}</h3>
        </div>
        <div className="audit-actions">
          <a className="btn primary" href={primary.href}>{primary.label}</a>
          <button className="btn" aria-expanded={showFull} onClick={() => setShowFull(v => !v)}>
            {showFull ? '收起完整报告' : '查看完整报告'}
          </button>
          {diagnosed ? (
            <a className="btn" href="#/schedule/dashboard">查看下一步</a>
          ) : (
            <button className="btn" onClick={() => { markVersionDiagnosed(version.id); setMarked(true) }}>
              标记诊断完成
            </button>
          )}
        </div>
        {diagnosed && <div className="notice ok small" style={{ marginTop: 10 }}>诊断完成已保存；不会修改简历事实或冻结版本。</div>}
      </div>

      <div className="card audit-priorities">
        <h3>优先处理</h3>
        {priorities.length ? priorities.map((e, i) => (
          <div className="priority-item" key={`${e.factId}@${e.revision}`}>
            <span className="priority-index">{i + 1}</span>
            <div className="priority-body">
              <div className="row">
                <Badge tone={LEVEL_TONE[e.level]}>{auditLevelLabel(e.level)}</Badge>
                <b>{e.title}</b>
                <span className="small faint">{e.org}{e.dateRange ? ` · ${e.dateRange}` : ''}</span>
              </div>
              <div className="small" style={{ marginTop: 2 }}>{e.finding}</div>
              {e.suggestions[0] && <div className="small muted" style={{ marginTop: 2 }}>建议：{e.suggestions[0]}</div>}
            </div>
          </div>
        )) : <Empty text="没有需要优先处理的证据问题。" />}
      </div>

      {showFull && (
        <div id="audit-full">
          <div className="card">
            <div className="row spread">
              <h3>五维评分</h3>
              <span className="small muted">加权综合 {audit.overall}</span>
            </div>
            {audit.dimensions.map(d => (
              <div key={d.key}>
                <div className="bar-row">
                  <span style={{ width: 72 }}>{d.label}</span>
                  <div className="bar-track"><div className="bar-fill" style={{ width: `${d.score}%`, background: barColor(d.score) }} /></div>
                  <b style={{ width: 34, textAlign: 'right' }}>{d.score}</b>
                  <span className="muted" style={{ width: 36, textAlign: 'right' }}>{Math.round(d.weight * 100)}%</span>
                </div>
                <div className="small muted" style={{ marginLeft: 80 }}>{d.note}</div>
              </div>
            ))}
            <div className="audit-counts">
              <span><b>{audit.counts.STRONG}</b> 强证据</span>
              <span><b>{audit.counts.QUANTIFY}</b> 待量化</span>
              <span><b>{audit.counts.CAUTION}</b> 贡献模糊</span>
              <span><b>{audit.counts.UNSUPPORTED}</b> 信息不足</span>
            </div>
          </div>

          <div className="card">
            <div className="row spread">
              <h3>证据逐条诊断</h3>
              <span className="small muted">每条结论可追溯</span>
            </div>
            {audit.evidence.length ? audit.evidence.map(e => (
              <div className="fact-item" key={`${e.factId}@${e.revision}`}>
                <div className="row spread">
                  <div className="row" style={{ gap: 6 }}>
                    <Badge tone={LEVEL_TONE[e.level]}>{auditLevelLabel(e.level)}</Badge>
                    <b>{e.title}</b>
                    {e.reviewed && <Badge tone="info">已审核表达</Badge>}
                  </div>
                  <span className="small muted">修订 {e.revision}</span>
                </div>
                <div className="fact-meta">{e.org}{e.dateRange ? ` · ${e.dateRange}` : ''}</div>
                <div className="small" style={{ marginTop: 4, whiteSpace: 'pre-wrap' }}>{e.text}</div>
                <div className="small" style={{ marginTop: 6 }}>{e.finding}</div>
                {e.suggestions.length > 0 && (
                  <ul className="clean small muted" style={{ marginTop: 4 }}>
                    {e.suggestions.map(x => <li key={x}>· {x}</li>)}
                  </ul>
                )}
              </div>
            )) : <Empty text="该版本没有可诊断的事实快照。" />}
          </div>

          <div className="card">
            <h3>STAR / FAB 追问脚手架</h3>
            <div className="small muted">这些是提示，不是自动生成的答案；编辑后仍需回到定制简历审核流程冻结新版本。</div>
            <ul className="clean small" style={{ marginTop: 6 }}>
              {audit.starPrompts.map(p => <li key={p.label}>· <b>{p.label}</b>：{p.text}</li>)}
            </ul>
          </div>

          <div className="card">
            <h3>诊断边界</h3>
            <ul className="clean small muted">
              {audit.notes.map(n => <li key={n}>· {n}</li>)}
            </ul>
          </div>
        </div>
      )}
    </div>
  )
}
