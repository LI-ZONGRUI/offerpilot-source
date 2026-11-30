// B2 投递进度看板：八阶段；状态变更留痕；自报≠官方。
import { useEffect, useState } from 'react'
import { useStore, getState } from '../../core/store'
import { STAGE_LABEL, STAGE_ORDER, SUBMISSION_LABEL, EVENT_TYPE_LABEL, type Application, type EventType, type ProgressStage, type StageSource } from '../../core/types'
import { createApplication, markSelfReported, setStage, bindVersion, importApplication } from '../../core/actions'
import { parseJsonInput, validateApplicationInput } from '../../core/contractImport'
import { fmtLocal } from '../../core/notice'
import { Badge, DemoTag, Modal, Field, Empty } from '../../components/ui'

const STAGE_SOURCE_LABEL: Record<StageSource, string> = {
  MANUAL: '手动', EVENT: '日程', IMPORT: '导入',
}

function eventTone(type: EventType): 'brand' | 'bad' | 'warn' | 'info' | 'muted' {
  if (type === 'INTERVIEW') return 'brand'
  if (type === 'DEADLINE') return 'bad'
  if (type === 'WRITTEN_TEST' || type === 'ASSESSMENT') return 'warn'
  if (type === 'MATERIAL') return 'info'
  return 'muted'
}

export function Kanban({ initialId }: { initialId?: string }) {
  const s = useStore()
  const [detailId, setDetailId] = useState<string | null>(initialId ?? null)

  // 路由切换时打开对应申请；只在 initialId 变化时触发，避免其他申请变更把已关详情弹回。
  useEffect(() => {
    if (initialId && getState().applications.some(a => a.id === initialId)) setDetailId(initialId)
  }, [initialId])
  const [showNew, setShowNew] = useState(false)
  const [newJob, setNewJob] = useState(s.jobs[0]?.id ?? '')
  const [newVersion, setNewVersion] = useState('')
  const [showImport, setShowImport] = useState(false)
  const [importText, setImportText] = useState('')
  const [importErr, setImportErr] = useState('')
  const [bindErr, setBindErr] = useState('')

  const doImport = () => {
    setImportErr('')
    const parsed = parseJsonInput(importText)
    if (!parsed.ok) { setImportErr(parsed.error); return }
    const v = validateApplicationInput(parsed.value)
    if (!v.ok) { setImportErr(v.error); return }
    if (!s.jobs.some(j => j.id === v.value.jobId)) { setImportErr(`jobId ${v.value.jobId} 不存在。请先导入对应 Job（定制简历页「导入 Job JSON」），再导入申请。`); return }
    if (v.value.resumeVersionId && !s.versions.some(x => x.id === v.value.resumeVersionId)) { setImportErr(`resumeVersionId ${v.value.resumeVersionId} 不存在。可置 null 稍后绑定。`); return }
    const ver = s.versions.find(x => x.id === v.value.resumeVersionId)
    if (ver && ver.jobId !== v.value.jobId) { setImportErr(`resumeVersionId ${ver.id} 不是该岗位的定制版本（${ver.jobId ? '属于其他岗位' : '主简历母版'}），不能作为投递附件。可置 null 稍后绑定。`); return }
    const a = (() => {
      try { return importApplication(v.value) }
      catch (e) { setImportErr((e as Error).message); return null }
    })()
    if (!a) return
    setShowImport(false); setImportText(''); setDetailId(a.id)
  }

  const detail = s.applications.find(a => a.id === detailId)
  const jobOf = (a: Application) => s.jobs.find(j => j.id === a.jobId)
  const eventsOf = (id: string) => s.events.filter(e => e.applicationId === id)

  return (
    <div>
      <div className="row" style={{ marginBottom: 12, justifyContent: 'flex-end' }}>
        <button className="btn sm" onClick={() => setShowImport(true)}>导入 Application JSON</button>
        <button className="btn primary sm" onClick={() => setShowNew(true)}>新增申请</button>
      </div>
      {s.applications.length === 0 && <Empty text="暂无申请。新增申请（待投递）后开始追踪。准备好材料 ≠ 已投递。" />}
      <div className="kanban">
        {STAGE_ORDER.map(st => {
          const items = s.applications.filter(a => a.progressStage === st)
          return (
            <div className="kcol" key={st}>
              <h4>{STAGE_LABEL[st]}</h4>
              <div className="count">{items.length}</div>
              {items.map(a => {
                const j = jobOf(a)
                return (
                  <div
                    className="kcard"
                    key={a.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => setDetailId(a.id)}
                    onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setDetailId(a.id) } }}
                  >
                    <div className="co">{j?.title ?? '未知岗位'}</div>
                    <div className="muted">{j?.company}</div>
                    <div style={{ marginTop: 4 }}>
                      <Badge tone={a.submissionState === 'RECEIPT_CONFIRMED' ? 'ok' : a.submissionState === 'SELF_REPORTED' ? 'warn' : 'muted'}>{SUBMISSION_LABEL[a.submissionState]}</Badge>
                      {a.isDemo && <DemoTag />}
                    </div>
                    <div className="small muted">简历 {a.resumeVersionId ?? '未绑定'}{a.submittedAt && ` · ${a.submittedAt}`}</div>
                  </div>
                )
              })}
            </div>
          )
        })}
      </div>

      {showNew && (
        <Modal title="新增申请（初始为待投递）" onClose={() => setShowNew(false)}>
          {s.jobs.length === 0 ? (
            <div className="notice warn">暂无岗位。请先到「简历中心 → 定制简历」手动输入 JD 创建岗位。</div>
          ) : (
            <>
              <Field label="岗位">
                <select value={newJob} onChange={e => {
                  const job = e.target.value
                  setNewJob(job)
                  if (!s.versions.some(v => v.id === newVersion && v.jobId === job)) setNewVersion('')
                }}>
                  {s.jobs.map(j => <option key={j.id} value={j.id}>{j.title} · {j.company}</option>)}
                </select>
              </Field>
              <Field label="锁定简历版本（可稍后绑定；投递前应锁定）">
                <select value={newVersion} onChange={e => setNewVersion(e.target.value)}>
                  <option value="">暂不绑定</option>
                  {s.versions.filter(v => v.jobId === newJob).map(v => <option key={v.id} value={v.id}>{v.name}{v.isDemo ? '（示例）' : ''}</option>)}
                </select>
              </Field>
              <div className="small muted">只列出该岗位的定制版本；主简历母版与其他岗位版本不能作为投递附件。</div>
              {!s.versions.some(v => v.jobId === newJob) && <div className="notice warn small">该岗位暂无定制版本，可稍后绑定；正式投递前须先到「定制简历」生成并冻结。</div>}
              <button className="btn primary" onClick={() => { createApplication(newJob, newVersion || null); setShowNew(false) }}>创建</button>
            </>
          )}
        </Modal>
      )}

      {showImport && (
        <Modal title="导入投递记录 JSON" onClose={() => setShowImport(false)}>
          <p className="small muted">粘贴其他工具导出的投递记录。岗位需已存在；标记“回执声明”必须附来源方回执引用，该引用仅为来源方声明，本应用不独立核验。仅在本机处理。</p>
          <textarea rows={8} value={importText} onChange={e => setImportText(e.target.value)} placeholder='{"jobId":"J-…","resumeVersionId":null,"submissionState":"SELF_REPORTED","progressStage":"APPLIED","submittedAt":"2026-11-20"}' />
          {importErr && <div className="notice bad small">{importErr}</div>}
          <div className="row" style={{ marginTop: 8 }}>
            <button className="btn primary sm" onClick={doImport} disabled={!importText.trim()}>校验并导入</button>
            <button className="btn sm ghost" onClick={() => setShowImport(false)}>取消</button>
          </div>
        </Modal>
      )}

      {detail && (() => {
        const j = jobOf(detail)
        const evs = eventsOf(detail.id)
        const version = s.versions.find(v => v.id === detail.resumeVersionId)
        const teammateContext = `app=${detail.id}&job=${detail.jobId}${detail.resumeVersionId ? `&resume=${detail.resumeVersionId}` : ''}`
        return (
          <Modal title={`${j?.title ?? ''} · ${j?.company ?? ''}`} onClose={() => setDetailId(null)} wide>
            <div className="row" style={{ marginBottom: 8 }}>
              <Badge tone={detail.submissionState === 'RECEIPT_CONFIRMED' ? 'ok' : detail.submissionState === 'SELF_REPORTED' ? 'warn' : 'muted'}>{SUBMISSION_LABEL[detail.submissionState]}</Badge>
              <Badge tone="brand">{STAGE_LABEL[detail.progressStage]}</Badge>
              <Badge tone="muted">来源 {STAGE_SOURCE_LABEL[detail.stageSource]}</Badge>
              {detail.isDemo && <DemoTag />}
            </div>
            {detail.submissionState === 'SELF_REPORTED' && <div className="notice warn small">自报已投（{detail.submittedAt}），无来源方回执，不标确认成功。{detail.evidenceRef && ` 证据：${detail.evidenceRef}`}</div>}
            {detail.submissionState === 'RECEIPT_CONFIRMED' && (
              <div className="notice info small">
                来源方声明的投递回执：{detail.evidenceRef || '未提供引用'}。本应用未独立核验，核验责任在投递模块与来源方。
              </div>
            )}

            <div className="grid cols-2">
              <div>
                <div className="section-title">操作</div>
                <Field label="进度阶段（手动更新会标记 MANUAL 并留痕）">
                  <select value={detail.progressStage} onChange={e => setStage(detail.id, e.target.value as ProgressStage, 'MANUAL', '用户手动更新')}>
                    {STAGE_ORDER.map(st => <option key={st} value={st}>{STAGE_LABEL[st]}</option>)}
                  </select>
                </Field>
                {detail.submissionState === 'NOT_SUBMITTED' && !detail.submittedAt ? (
                  <Field label="绑定简历版本（投递前可更换同岗位版本）">
                    <select value={detail.resumeVersionId ?? ''} onChange={e => {
                      setBindErr('')
                      try { bindVersion(detail.id, e.target.value) } catch (err) { setBindErr((err as Error).message) }
                    }}>
                      <option value="" disabled>选择版本</option>
                      {s.versions.filter(v => v.jobId === detail.jobId).map(v => <option key={v.id} value={v.id}>{v.name}{v.isDemo ? '（示例）' : ''}</option>)}
                    </select>
                  </Field>
                ) : (
                  <Field label="投递简历版本（已锁定，不可覆盖当次提交）">
                    <div className="small">{version ? version.name : '未记录版本'}</div>
                  </Field>
                )}
                {bindErr && <div className="notice bad small">{bindErr}</div>}
                {detail.submissionState !== 'NOT_SUBMITTED' && (
                  <div className="notice info small">
                    该申请已投递，版本绑定已锁定；后续新建版本不会回写本次提交。历史演示记录保持原样展示。
                  </div>
                )}
                <div className="small muted">
                  {version
                    ? `${version.name} · 冻结于 ${version.confirmedAt.slice(0, 10)} · ${version.contentSnapshot.length} 条快照事实${version.reviewedContent?.length ? ` · ${version.reviewedContent.length} 条审核表达` : ''}`
                    : detail.resumeVersionId ? '已绑定版本，但版本记录不存在，请重新绑定。' : '尚未绑定投递版本；正式投递前应锁定。'}
                </div>
                {version && version.jobId !== detail.jobId && (
                  <div className="notice warn small">当前绑定的是{version.jobId ? '其他岗位版本' : '主简历母版'}，不是该岗位定制版本。历史绑定原样保留；改绑时只能选择该岗位的定制版本。</div>
                )}
                {detail.submissionState === 'NOT_SUBMITTED' && (
                  <button className="btn primary sm" onClick={() => markSelfReported(detail.id)}>标记自报已投（无回执）</button>
                )}
                <div className="row" style={{ marginTop: 10 }}>
                  <a className="btn sm" href={`#/interview/${teammateContext}`}>去模拟面试</a>
                  <a className="btn sm" href={`#/assessment/${teammateContext}`}>去网申测评</a>
                </div>
                {j?.jdOriginal && <><div className="section-title">关联岗位 JD</div><div className="evidence">{j.jdOriginal}</div></>}
              </div>
              <div>
                <div className="section-title">关联日程（{evs.length}）</div>
                {evs.length === 0 && <div className="small muted">暂无事件。可到「招聘通知解析」粘贴通知。</div>}
                {evs.map(e => (
                  <div key={e.id} className="fact-item" style={{ opacity: e.status === 'CANCELLED' ? 0.55 : 1 }}>
                    <div className="row spread">
                      <div className="row"><Badge tone={eventTone(e.type)}>{EVENT_TYPE_LABEL[e.type]}</Badge><span className="small">{e.title}</span>{e.status === 'CANCELLED' && <Badge tone="bad">已取消</Badge>}</div>
                      <a className="link small" href={`#/schedule/calendar/${e.id}`}>日历详情</a>
                    </div>
                    <div className="small muted">{fmtLocal(e.startUtc, e.timezone)} · {e.timezone}</div>
                  </div>
                ))}
                <div className="section-title">历史进展（{detail.history.length}）</div>
                {detail.history.length === 0 && <div className="small muted">暂无状态变更。</div>}
                {detail.history.map((h, i) => (
                  <div key={i} className="history-line">
                    {h.at.slice(0, 16).replace('T', ' ')} · {STAGE_LABEL[h.from]} → {STAGE_LABEL[h.to]} · <Badge tone="muted">{STAGE_SOURCE_LABEL[h.source]}</Badge>{h.note && ` ${h.note}`}
                  </div>
                ))}
              </div>
            </div>
          </Modal>
        )
      })()}
    </div>
  )
}