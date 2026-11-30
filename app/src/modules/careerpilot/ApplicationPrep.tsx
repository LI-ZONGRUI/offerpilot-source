// 投递准备：L1 官方入口 / L2 材料与人工填写 / L3 未实现；准备单不等于已提交。
import { useMemo, useState } from 'react'
import { useStorageMode, useStore } from '../../core/store'
import { bindVersion, createApplication } from '../../core/actions'
import { buildApplicationPrep, type ApplicationPrep as Prep } from '../../core/applicationPrep'
import { ExportBlockedError, stringifySanitizedExport } from '../../core/exportPrivacy'
import { isHttpUrl } from '../../core/jobSource'
import { Badge, DemoTag, Empty, Field } from '../../components/ui'
import { STAGE_LABEL, SUBMISSION_LABEL } from '../../core/types'

function downloadPrep(prep: Prep, contactAuthorized: boolean): string | null {
  try {
    const text = stringifySanitizedExport(prep, { contactAuthorized })
    const blob = new Blob([text], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `application-prep-${prep.job.id}-${prep.resumeVersion.id}.json`
    a.click()
    URL.revokeObjectURL(url)
    return null
  } catch (e) {
    return e instanceof ExportBlockedError ? e.message : `准备单导出失败：${(e as Error).message}`
  }
}

export function ApplicationPrep({ context }: { context?: string }) {
  const s = useStore()
  const storageMode = useStorageMode()
  const params = useMemo(() => new URLSearchParams((context ?? '').replace(/^\?/, '')), [context])
  const contextApp = s.applications.find(a => a.id === params.get('app'))
  const jobsWithVersion = s.jobs.filter(j => s.versions.some(v => v.jobId === j.id))
  const requestedJobId = contextApp?.jobId ?? (params.get('job') ?? '')
  const requestedJob = s.jobs.find(j => j.id === requestedJobId)
  const requestedHasVersion = !!requestedJob && s.versions.some(v => v.jobId === requestedJob.id)
  const missingRequestedVersion = !!requestedJob && !requestedHasVersion
  const firstJobId = contextApp?.jobId ?? (requestedHasVersion ? requestedJob!.id : jobsWithVersion[0]?.id ?? '')
  const [selectedJobId, setSelectedJobId] = useState(firstJobId)
  const jobId = jobsWithVersion.some(j => j.id === selectedJobId) ? selectedJobId : jobsWithVersion[0]?.id ?? ''
  const versionsForJob = s.versions.filter(v => v.jobId === jobId)
  const requestedVersionId = contextApp?.jobId === jobId ? contextApp.resumeVersionId : params.get('resume')
  const [selectedVersionId, setSelectedVersionId] = useState(requestedVersionId ?? versionsForJob[0]?.id ?? '')
  const versionId = versionsForJob.some(v => v.id === selectedVersionId) ? selectedVersionId : versionsForJob[0]?.id ?? ''
  const [createdAppId, setCreatedAppId] = useState('')
  const [demoAck, setDemoAck] = useState(false)
  const [msg, setMsg] = useState('')

  const appForJob = s.applications.find(a => a.jobId === jobId && a.resumeVersionId === versionId)
    ?? s.applications.find(a => a.jobId === jobId)
  const activeApp = contextApp && contextApp.jobId === jobId ? contextApp : appForJob
  const displayApp = s.applications.find(a => a.id === createdAppId) ?? activeApp
  const prepAppId = displayApp && (!displayApp.resumeVersionId || displayApp.resumeVersionId === versionId) ? displayApp.id : undefined

  const built = useMemo(() => {
    if (!jobId || !versionId) return null
    return buildApplicationPrep(s, {
      jobId, resumeVersionId: versionId, applicationId: prepAppId,
      includeDemo: storageMode === 'demo',
    })
  }, [s, jobId, versionId, prepAppId, storageMode])

  const job = s.jobs.find(j => j.id === jobId)
  const version = s.versions.find(v => v.id === versionId)
  const mismatched = !!activeApp && !!activeApp.resumeVersionId && activeApp.resumeVersionId !== versionId

  const createOrBind = () => {
    setMsg('')
    try {
      let appId = displayApp?.id
      if (displayApp && displayApp.jobId === jobId) {
        if (displayApp.resumeVersionId !== versionId) {
          bindVersion(displayApp.id, versionId)
          setMsg('已换绑到所选版本（投递前允许；已投递则会被拒绝）。')
        } else {
          setMsg(`已复用现有申请（${SUBMISSION_LABEL[displayApp.submissionState]}）；本页不会改变提交状态。`)
        }
        appId = displayApp.id
      } else {
        const app = createApplication(jobId, versionId)
        appId = app.id
        setMsg('已创建投递准备单；这只是准备，不是已提交。')
      }
      setCreatedAppId(appId)
    } catch (e) {
      setMsg((e as Error).message)
    }
  }

  if (!job || !version || missingRequestedVersion) {
    return (
      <div>
        <h2>岗位投递准备</h2>
        <div className="notice info small">
          {missingRequestedVersion
            ? <>岗位「{requestedJob!.company} · {requestedJob!.title}」还没有该岗位的冻结定制版本；母版简历不能作为投递附件。</>
            : '投递准备需要「岗位 + 该岗位已冻结的定制简历版本」。当前没有可用组合。'}
        </div>
        <div className="row">
          <a className="btn sm" href={missingRequestedVersion ? `#/resume/tailored/${requestedJob!.id}` : '#/search'}>
            {missingRequestedVersion ? '为该岗位定制并冻结版本' : '去岗位搜索'}
          </a>
          <a className="btn sm" href="#/resume/tailored">去定制简历</a>
        </div>
        <Empty text="母版简历不能作为投递附件；请先为岗位生成并冻结定制版本。" />
      </div>
    )
  }

  return (
    <div>
      <div className="row spread gj-module-head">
        <div>
          <h2>岗位投递准备</h2>
          <div className="small muted">官方入口由你本人提交；本页只做材料准备。准备 ≠ 提交。</div>
        </div>
        <div className="gj-head-right">
          <Badge tone="warn">不代提交 · 不登录账号</Badge>
          <a className="btn sm" href="#/schedule/kanban">投递看板</a>
          <a className="btn sm primary" href="#/schedule/calendar">投后日程</a>
        </div>
      </div>

      <div className="card">
        <div className="grid cols-2">
          <Field label="岗位">
            <select value={jobId} onChange={e => {
              setSelectedJobId(e.target.value)
              setCreatedAppId('')
              setMsg('')
              const v = s.versions.find(x => x.jobId === e.target.value)
              setSelectedVersionId(v?.id ?? '')
            }}>
              {jobsWithVersion.map(j => <option key={j.id} value={j.id}>{j.title} · {j.company}</option>)}
            </select>
          </Field>
          <Field label="冻结简历版本（必须属于该岗位）">
            <select value={versionId} onChange={e => { setSelectedVersionId(e.target.value); setCreatedAppId(''); setMsg('') }}>
              {versionsForJob.map(v => <option key={v.id} value={v.id}>{v.name}{v.isDemo ? '（示例）' : ''}</option>)}
            </select>
          </Field>
        </div>
        <div className="small muted">
          {job.company} · {job.title} · {job.region || '地区未填'} · 来源 {job.sourceLabel || job.source || '未标注'}
          {job.isDemo && <> <DemoTag /></>}
          {version.isDemo && <> <DemoTag /></>}
        </div>
      </div>

      {mismatched && (
        <div className="notice warn small">
          该岗位已有申请，当前绑定的简历版本与所选版本不同。
          {activeApp!.submissionState === 'NOT_SUBMITTED'
            ? '可在下方换绑；投递前允许更换同岗位版本。'
            : `申请已为「${SUBMISSION_LABEL[activeApp!.submissionState]}」，提交版本锁定，不能换绑。`}
        </div>
      )}

      {built && !built.ok && <div className="notice bad small">{built.error}</div>}

      {built && built.ok && (
        <>
          <div className="card">
            <h3>三步边界</h3>
            <div className="grid cols-3">
              {built.prep.steps.map(step => (
                <div key={step.level} className="card" style={{ margin: 0 }}>
                  <div className="row spread">
                    <b>{step.level} · {step.label}</b>
                    <Badge tone={step.available ? 'ok' : 'muted'}>{step.available ? '可用' : '本轮不提供'}</Badge>
                  </div>
                  <div className="small muted" style={{ marginTop: 6 }}>{step.note}</div>
                  {step.level === 'L1' && isHttpUrl(job.sourceUrl) && (
                    <a className="btn sm" style={{ marginTop: 8 }} href={job.sourceUrl} target="_blank" rel="noreferrer noopener">打开官方入口</a>
                  )}
                  {step.level === 'L2' && (
                    <a className="btn sm" style={{ marginTop: 8 }} href="#/resume/fields">查看网申字段与导出</a>
                  )}
                </div>
              ))}
            </div>
          </div>

          <div className="grid cols-2">
            <div className="card">
              <h3>材料与字段</h3>
              <ul className="clean small">
                <li>冻结版本：<b>{built.prep.resumeVersion.name}</b> · {built.prep.resumeVersion.factCount} 条快照事实{built.prep.resumeVersion.reviewedCount ? ` · ${built.prep.resumeVersion.reviewedCount} 条审核表达` : ''}</li>
                <li>已确认字段：{built.prep.fields.fields.length} 条；联系方式导出：{built.prep.fields.person.contactAuthorized ? '已授权' : '未授权（默认不导出）'}</li>
                <li>明确没有的经历：{built.prep.fields.noneDeclarations.length ? built.prep.fields.noneDeclarations.join('、') : '未声明'}</li>
                <li>来源链接：{isHttpUrl(job.sourceUrl) ? <a href={job.sourceUrl} target="_blank" rel="noreferrer noopener">{job.sourceUrl}</a> : '未提供，不得凭样例链接投递'}</li>
                <li>来源方标注：{job.verified ? '已认证' : '未认证'}（仅为来源方声明，本应用不独立核验职位）</li>
              </ul>
              <div className="row">
                <button className="btn primary sm" onClick={createOrBind}>
                  {displayApp ? '复用/绑定此申请' : '创建投递准备单'}
                </button>
                {displayApp && <Badge tone={displayApp.submissionState === 'RECEIPT_CONFIRMED' ? 'ok' : displayApp.submissionState === 'SELF_REPORTED' ? 'warn' : 'muted'}>{SUBMISSION_LABEL[displayApp.submissionState]}</Badge>}
              </div>
              {msg && <div className="notice info small" style={{ marginTop: 8 }}>{msg}</div>}
              {built.prep.containsDemoData && storageMode === 'demo' && (
                <label className="small row" style={{ marginTop: 8, gap: 6 }}>
                  <input type="checkbox" style={{ width: 'auto' }} checked={demoAck} onChange={e => setDemoAck(e.target.checked)} />
                  我确认这些是虚构示例内容，仅用于体验，不用于真实投递
                </label>
              )}
              <div className="row" style={{ marginTop: 8 }}>
                <button className="btn sm" onClick={() => { const err = downloadPrep(built.prep, !!s.exportContactAuthorized); if (err) setMsg(err) }} disabled={!displayApp || (built.prep.containsDemoData && storageMode === 'demo' && !demoAck)}>
                  下载准备单 JSON
                </button>
                <span className="small muted">不含登录状态与 Cookie</span>
              </div>
            </div>

            <div className="card">
              <h3>提交状态与回执</h3>
              <p className="small muted">
                当前申请：{displayApp ? <><b>{SUBMISSION_LABEL[displayApp.submissionState]}</b> · {STAGE_LABEL[displayApp.progressStage]}</> : '尚未创建'}
              </p>
              <ul className="clean small">
                <li>准备材料、预填表单、下载 JSON 都不改变申请状态。</li>
                <li>只有你本人确认已提交后，才可在看板标记“自报已投”（无回执）。</li>
                <li>“回执声明”必须附来源方回执引用；本应用不独立核验回执。</li>
                <li>示例回执仅用于体验，不得冒充真实平台回执。</li>
              </ul>
              <div className="row">
                {displayApp && <a className="btn sm" href={`#/schedule/kanban/${displayApp.id}`}>去申请详情登记回执</a>}
                <a className="btn sm" href="#/schedule/kanban">打开投递看板</a>
              </div>
            </div>
          </div>

          <div className="note sig">{built.prep.constraints.join(' ')}</div>
        </>
      )}
    </div>
  )
}
