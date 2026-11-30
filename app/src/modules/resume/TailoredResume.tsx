// A2 定制简历：JD 对照（本地规则）→ 选择/排序 → provider 建议逐条审核（接受/拒绝/编辑）→ 冻结版本 → 预览/PDF 导出。
// 建议只依赖 ResumeSuggestionProvider 接口；本轮为规则实现（明确标注非模型），接真实模型无需重写本页。
import { useEffect, useMemo, useRef, useState } from 'react'
import { useStore } from '../../core/store'
import { addJob, createVersion, importVersion } from '../../core/actions'
import { jdGapAnalysis } from '../../core/mapping'
import { parseJsonInput, validateJobInput, validateVersionInput } from '../../core/contractImport'
import { ruleProvider } from '../../core/aiProvider'
import { makeModelProvider } from '../../core/modelProvider'
import { useAiStatus } from '../../core/aiStatusStore'
import { exportVersionPdf, downloadPdf } from '../../core/pdfExport'
import { ExportBlockedError, stringifySanitizedExport } from '../../core/exportPrivacy'
import { versionsForJob } from '../../core/jobScope'
import { buildVersionExport } from '../../core/versionExport'
import { Badge, DemoTag, Field, Empty, Modal } from '../../components/ui'
import { AiTrialGate } from '../../components/AiTrialGate'
import { useAiTrial } from '../../core/aiTrial'
import { FactBadge } from './MasterResume'
import { ResumePaper } from '../../components/ResumePaper'
import type { ResumeVersion, Suggestion, ReviewedEntry, ProfileFact } from '../../core/types'
import { duplicateFactReferences, factContentKey, hasClearExperienceDuplicate, isActiveFact, onePerClearExperience } from '../../core/dedup'

const GATEWAY = import.meta.env.VITE_AI_GATEWAY === 'functions'

interface ReviewState { decision: 'ACCEPTED' | 'REJECTED' | 'EDITED' | null; finalText: string }

export function TailoredResume({ initialJobId }: { initialJobId?: string } = {}) {
  const s = useStore()
  const activeFacts = s.facts.filter(isActiveFact)
  const confirmed = activeFacts.filter(f => f.confirmationStatus === 'CONFIRMED')
  const [jobId, setJobId] = useState(initialJobId && s.jobs.some(j => j.id === initialJobId) ? initialJobId : s.jobs[0]?.id ?? '')
  const [showJobForm, setShowJobForm] = useState(false)
  const [jobForm, setJobForm] = useState({ company: '', title: '', region: '', jdOriginal: '' })
  const [selected, setSelected] = useState<string[]>(() => onePerClearExperience(confirmed).map(f => f.id))
  const [lang, setLang] = useState<'zh' | 'en'>('zh')
  const [name, setName] = useState('')
  const [msg, setMsg] = useState('')
  const [previewId, setPreviewId] = useState<string>('')
  const [previewMode, setPreviewMode] = useState<'frozen' | 'draft'>('frozen')
  const [suggestions, setSuggestions] = useState<Suggestion[]>([])
  const [sugLoading, setSugLoading] = useState(false)
  const [reviews, setReviews] = useState<Record<string, ReviewState>>({})
  const [editingSug, setEditingSug] = useState<string | null>(null)
  const [customEdits, setCustomEdits] = useState<Record<string, { finalText: string; reason: string }>>({})
  const [editingFact, setEditingFact] = useState<string | null>(null)
  const [pdfBusy, setPdfBusy] = useState(false)
  const [pdfMsg, setPdfMsg] = useState('')
  const [pdfPreviewUrl, setPdfPreviewUrl] = useState('')
  const [versionMsg, setVersionMsg] = useState('')
  const [aiMode, setAiMode] = useState<'rule' | 'ai'>('rule')
  const { status: aiStatus, loaded: aiStatusLoaded, refresh: refreshAiStatus } = useAiStatus()
  const trial = useAiTrial(GATEWAY)
  const [aiErr, setAiErr] = useState('')
  const [modelQuestions, setModelQuestions] = useState<string[]>([])
  const [guardRejected, setGuardRejected] = useState<{ suggestionId: string; reason: string }[]>([])
  const [jobImportText, setJobImportText] = useState('')
  const [showJobImport, setShowJobImport] = useState(false)
  const [jobImportErr, setJobImportErr] = useState('')
  const [versionImportText, setVersionImportText] = useState('')
  const [showVersionImport, setShowVersionImport] = useState(false)
  const [versionImportErr, setVersionImportErr] = useState('')
  const jobIdRef = useRef(jobId)
  useEffect(() => { jobIdRef.current = jobId }, [jobId])

  useEffect(() => { if (initialJobId && s.jobs.some(j => j.id === initialJobId)) setJobId(initialJobId) }, [initialJobId])
  // 07C：岗位切换后旧 JD 建议与审核上下文失效，避免把上一个岗位的建议存进新版本。
  // 预览同时收窄到当前岗位：没有该岗位版本时不借用任何其他岗位的版本。
  useEffect(() => {
    setSuggestions([])
    setReviews({})
    setCustomEdits({})
    setModelQuestions([])
    setGuardRejected([])
    setEditingSug(null)
    setEditingFact(null)
    setMsg('')
    setVersionMsg('')
    setPreviewId(s.versions.find(v => v.jobId === jobId)?.id ?? '')
    setPreviewMode(s.versions.some(v => v.jobId === jobId) ? 'frozen' : 'draft')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobId])
  useEffect(() => {
    const availableFacts = s.facts.filter(f => isActiveFact(f) && f.confirmationStatus === 'CONFIRMED')
    const available = new Set(availableFacts.map(f => f.id))
    setSelected(prev => onePerClearExperience([...new Set(prev.filter(id => available.has(id)))].map(id => availableFacts.find(f => f.id === id)!)).map(f => f.id))
  }, [s.facts])
  useEffect(() => () => { if (pdfPreviewUrl) URL.revokeObjectURL(pdfPreviewUrl) }, [pdfPreviewUrl])

  const job = s.jobs.find(j => j.id === jobId)
  // 只列/预览当前岗位的定制版本；母版和其他岗位版本都不能冒充本岗版本。
  const jobVersions = useMemo(() => versionsForJob(s.versions, jobId), [s.versions, jobId])
  const frozenPreview: ResumeVersion | undefined = jobVersions.find(v => v.id === previewId) ?? jobVersions[0]
  const analysis = useMemo(() => job ? jdGapAnalysis(job.jdOriginal, activeFacts) : null, [job, s.facts])
  const aiAvailable = !!aiStatus && aiStatus.mode !== 'unavailable'
  const provider = useMemo(() => (aiMode === 'ai' && aiStatus && aiStatus.mode !== 'unavailable' ? makeModelProvider(aiStatus) : ruleProvider), [aiMode, aiStatus])
  const selectedConfirmed = selected.filter(id => confirmed.some(fact => fact.id === id))
  const aiGateReason = !GATEWAY || aiMode !== 'ai'
    ? ''
    : !job?.jdOriginal.trim()
      ? '请先填写目标岗位 JD。'
      : !selectedConfirmed.length
        ? '请至少勾选一条已确认事实。'
        : !aiStatus
          ? aiStatusLoaded ? '智能改写暂不可用，可切换基础模式。' : '正在检测智能服务，请稍候。'
          : aiStatus.mode === 'unavailable'
            ? '智能改写当前不可用，可切换基础模式。'
            : !trial.quota?.claimed
              ? '请先领取一次性免费体验。'
              : aiStatus.mode === 'real' && !trial.quota.modelAuthorized
                ? '请先独立授权模型出站上下文。'
                : aiStatus.mode === 'real' && trial.quota.remaining <= 0
                  ? '四个 AI 模块共享的模型额度已用完，可继续使用基础模式。'
                  : ''

  const genSuggestions = async () => {
    if (aiMode === 'ai' && aiGateReason) { setAiErr(aiGateReason); return }
    setSugLoading(true); setMsg(''); setAiErr(''); setModelQuestions([]); setGuardRejected([])
    const targetJob = job?.id ?? ''
    try {
      const out = await provider.suggest({ jd: job?.jdOriginal ?? '', facts: activeFacts, selectedFactIds: selected, lang })
      if (jobIdRef.current !== targetJob) return
      setSuggestions(out)
      setReviews({})
      if (provider.meta) { setModelQuestions(provider.meta.questions); setGuardRejected(provider.meta.rejected) }
      if (!out.length) setMsg('当前未产生建议。可手动调整顺序或逐条修改表达。')
    } catch (e) {
      setAiErr(`建议生成失败：${(e as Error).message}。可切换「基础模式」继续。`)
    } finally {
      setSugLoading(false)
      if (aiMode === 'ai') { void refreshAiStatus(); void trial.refresh() }
    }
  }

  const factOf = (id: string) => s.facts.find(f => f.id === id)
  const evidenceFor = (token: string) => confirmed.find(f => `${f.title} ${f.text}`.toLowerCase().includes(token.toLowerCase()))

  const move = (id: string, dir: -1 | 1) => {
    setSelected(prev => {
      const i = prev.indexOf(id)
      const j = i + dir
      if (i === -1 || j < 0 || j >= prev.length) return prev
      const next = [...prev]
      ;[next[i], next[j]] = [next[j], next[i]]
      return next
    })
  }

  const acceptReorder = (sug: Suggestion) => {
    setSelected(prev => {
      const next = prev.filter(id => id !== sug.factId)
      const targetIndex = Math.max(0, Math.min(sug.targetIndex ?? 0, next.length))
      next.splice(targetIndex, 0, sug.factId)
      return next
    })
    setReviews(prev => ({ ...prev, [sug.id]: { decision: 'ACCEPTED', finalText: '' } }))
  }

  const buildReviewed = (): { reviewed: ReviewedEntry[]; staleCount: number } => {
    const out: ReviewedEntry[] = []
    let staleCount = 0
    for (const sug of suggestions) {
      if (sug.kind !== 'TEXT_EDIT') continue
      const r = reviews[sug.id]
      if (!r || r.decision === null || r.decision === 'REJECTED') continue
      const f = factOf(sug.factId)
      if (!f) continue
      if (sug.factRevision !== f.revision) { staleCount++; continue }
      const finalText = r.decision === 'EDITED' ? r.finalText : (sug.proposedText ?? f.text)
      if (finalText === f.text) continue
      out.push({ factId: f.id, revision: sug.factRevision, originalText: f.text, finalText, changeReason: sug.reason, decision: r.decision, suggestionId: sug.id })
    }
    for (const [factId, e] of Object.entries(customEdits)) {
      const f = factOf(factId)
      if (!f || !e.finalText.trim() || e.finalText === f.text) continue
      const i = out.findIndex(x => x.factId === factId)
      const entry: ReviewedEntry = { factId, revision: f.revision, originalText: f.text, finalText: e.finalText, changeReason: e.reason || '用户自行修改表达', decision: 'EDITED' }
      if (i === -1) out.push(entry); else out[i] = entry
    }
    return { reviewed: out, staleCount }
  }

  const { reviewed } = buildReviewed()
  const draftFacts = selected.map(factOf).filter((f): f is ProfileFact => !!f && isActiveFact(f) && f.confirmationStatus === 'CONFIRMED')
  const draftVersion: ResumeVersion = {
    id: 'DRAFT', name: '当前编辑预览（未冻结）', jobId: job?.id ?? null, lang, template: 'single-column',
    factRefs: draftFacts.map(f => ({ factId: f.id, revision: f.revision })),
    contentSnapshot: draftFacts.map(f => ({ factId: f.id, revision: f.revision, type: f.type, title: f.title, org: f.org, dateRange: f.dateRange, text: f.text })),
    reviewedContent: reviewed.filter(r => selected.includes(r.factId)),
    personSnapshot: { ...s.person },
    confirmedAt: '',
  }
  const preview = previewMode === 'draft' ? draftVersion : frozenPreview
  const frozenDuplicateIds = frozenPreview ? duplicateFactReferences(frozenPreview) : []
  const frozenHasDuplicateContent = !!frozenPreview && (hasClearExperienceDuplicate(frozenPreview.contentSnapshot) || new Set(frozenPreview.contentSnapshot.map(factContentKey)).size !== frozenPreview.contentSnapshot.length)
  const selectedHasDuplicateContent = new Set(draftFacts.map(factContentKey)).size !== draftFacts.length
  const selectedHasClearDuplicate = hasClearExperienceDuplicate(draftFacts)

  const loadCleanedFromFrozen = () => {
    if (!frozenPreview) return
    const seen = new Set<string>()
    const ids = frozenPreview.factRefs.map(ref => factOf(ref.factId)).filter((f): f is ProfileFact => {
      if (!f || !isActiveFact(f) || f.confirmationStatus !== 'CONFIRMED') return false
      const key = factContentKey(f)
      if (seen.has(key)) return false
      seen.add(key)
      return true
    }).map(f => f.id)
    setSelected(ids)
    setPreviewMode('draft')
    setMsg('已把该历史版本载入为当前编辑草稿并去除完全重复项；原冻结版本未修改。请核对后另存新版本。')
  }

  const save = () => {
    const { reviewed, staleCount } = buildReviewed()
    const v = createVersion({
      name: name.trim() || `${job?.title ?? '通用'}定制版`,
      jobId: job?.id ?? null, lang, factIds: selected, reviewed,
    })
    if ('error' in v) { setMsg(v.error); return }
    const staleNote = staleCount > 0 ? `；有 ${staleCount} 条建议对应事实已更新，未写入版本，请重新生成建议` : ''
    setMsg(`已冻结新版本（快照不可变，母版不动${reviewed.length ? `；含 ${reviewed.length} 条审核定稿表达` : ''}）${staleNote}。投递时锁定此版本。`)
    setPreviewId(v.id)
    setPreviewMode('frozen')
    setName('')
  }

  const doJobImport = () => {
    setJobImportErr('')
    const parsed = parseJsonInput(jobImportText)
    if (!parsed.ok) { setJobImportErr(parsed.error); return }
    const v = validateJobInput(parsed.value)
    if (!v.ok) { setJobImportErr(v.error); return }
    try {
      const j = addJob(v.value)
      setJobId(j.id)
      setShowJobImport(false)
      setJobImportText('')
      setMsg(`已导入岗位「${j.title}」（${j.company}）；${j.verified ? '来源方声明已核验，本应用未独立复核' : '来源方未声明核验，不标官方'}。`)
    } catch (e) {
      setJobImportErr((e as Error).message)
    }
  }

  const doVersionImport = () => {
    setVersionImportErr('')
    const parsed = parseJsonInput(versionImportText)
    if (!parsed.ok) { setVersionImportErr(parsed.error); return }
    const v = validateVersionInput(parsed.value)
    if (!v.ok) { setVersionImportErr(v.error); return }
    try {
      const imported = importVersion(v.value)
      setPreviewId(imported.id)
      setPreviewMode('frozen')
      setShowVersionImport(false)
      setVersionImportText('')
      setMsg(`已导入版本「${imported.name}」（冻结于 ${imported.confirmedAt.slice(0, 10)}）。`)
    } catch (e) {
      setVersionImportErr((e as Error).message)
    }
  }

  const exportVersionJson = () => {
    setVersionMsg('')
    if (previewMode !== 'frozen' || !frozenPreview || !job || frozenPreview.jobId !== job.id) {
      setVersionMsg('当前为编辑预览或本岗位暂无冻结版本。请先冻结新版本，母版、编辑草稿或其他岗位版本不能替代。')
      return
    }
    try {
      const payload = buildVersionExport(frozenPreview, { contactAuthorized: !!s.exportContactAuthorized, jobId: job.id })
      const text = stringifySanitizedExport(payload, { contactAuthorized: !!s.exportContactAuthorized })
      const blob = new Blob([text], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `resume-version-${frozenPreview.id}.json`
      a.click()
      URL.revokeObjectURL(url)
      setVersionMsg(`已导出版本数据（${frozenPreview.name}）。正文与证据中的联系方式已隐藏；仅授权的个人联系字段保留。`)
    } catch (e) {
      setVersionMsg(e instanceof ExportBlockedError ? e.message : `版本数据导出失败：${(e as Error).message}`)
    }
  }

  const closePdfPreview = () => setPdfPreviewUrl('')
  const openPdfPreview = async () => {
    if (previewMode !== 'frozen' || !frozenPreview || !job || frozenPreview.jobId !== job.id) {
      setPdfMsg('当前为编辑预览或本岗位暂无冻结版本。请先冻结新版本，母版、编辑草稿或其他岗位版本不能替代。')
      return
    }
    setPdfBusy(true); setPdfMsg('')
    try {
      const bytes = await exportVersionPdf(frozenPreview, s.person, undefined, undefined, {
        contactAuthorized: !!s.exportContactAuthorized,
        jobId: job.id,
      })
      setPdfPreviewUrl(URL.createObjectURL(new Blob([Uint8Array.from(bytes).buffer], { type: 'application/pdf' })))
      if (!frozenPreview.personSnapshot) setPdfMsg('注意：该历史版本未冻结个人信息，预览使用当前个人资料，不能作为当初投递文件的完整复现。')
    } catch (e) {
      setPdfMsg(e instanceof ExportBlockedError ? e.message : `PDF 预览生成失败：${(e as Error).message}。可改用浏览器打印。`)
    } finally { setPdfBusy(false) }
  }

  const doDownloadPdf = async () => {
    if (previewMode !== 'frozen' || !frozenPreview || !job || frozenPreview.jobId !== job.id) {
      setPdfMsg('当前为编辑预览或本岗位暂无冻结版本。请先冻结新版本，母版、编辑草稿或其他岗位版本不能替代。')
      return
    }
    setPdfBusy(true); setPdfMsg('')
    try {
      const contactAuthorized = !!s.exportContactAuthorized
      const bytes = await exportVersionPdf(frozenPreview, s.person, undefined, undefined, { contactAuthorized, jobId: job.id })
      downloadPdf(bytes, `resume-version-${frozenPreview.id}.pdf`)
      setPdfMsg(`${frozenPreview.personSnapshot ? '' : '注意：该历史版本未冻结个人信息，已回退当前资料，不能作为当初投递文件的完整复现。'}已生成并下载 PDF（${(bytes.length / 1024).toFixed(0)} KB，内嵌中文字体，文字可复制）${contactAuthorized ? '；已按你的授权仅在本页头部写入联系方式。' : '；未授权导出联系方式，PDF 中不包含邮箱和电话。'}`)
    } catch (e) {
      setPdfMsg(e instanceof ExportBlockedError ? e.message : `PDF 生成失败：${(e as Error).message}。可改用浏览器打印。`)
    } finally { setPdfBusy(false) }
  }

  return (
    <div>
      <div className="grid cols-2">
        <div>
          <div className="card">
            <div className="row spread">
              <h3>目标岗位 JD</h3>
              <button className="btn sm" onClick={() => setShowJobForm(v => !v)}>手动输入 JD</button>
            </div>
            {s.jobs.length === 0 && <Empty text="暂无岗位。手动输入 JD 即可开始定制简历。" />}
            {s.jobs.length > 0 && (
              <select value={jobId} onChange={e => setJobId(e.target.value)}>
                {s.jobs.map(j => <option key={j.id} value={j.id}>{j.title} · {j.company}{j.isDemo ? '（演示）' : ''}</option>)}
              </select>
            )}
            {showJobForm && (
              <div style={{ marginTop: 10 }}>
                <div className="form-grid">
                  <Field label="公司"><input value={jobForm.company} onChange={e => setJobForm({ ...jobForm, company: e.target.value })} /></Field>
                  <Field label="岗位"><input value={jobForm.title} onChange={e => setJobForm({ ...jobForm, title: e.target.value })} /></Field>
                </div>
                <Field label="JD 原文"><textarea rows={4} value={jobForm.jdOriginal} onChange={e => setJobForm({ ...jobForm, jdOriginal: e.target.value })} /></Field>
                <button className="btn primary sm" disabled={!jobForm.company.trim() || !jobForm.title.trim() || !jobForm.jdOriginal.trim()}
                  onClick={() => { const j = addJob({ ...jobForm, sourceUrl: '' }); setJobId(j.id); setShowJobForm(false) }}>
                  保存岗位
                </button>
              </div>
            )}
            {showJobImport && (
              <Modal title="导入岗位数据" onClose={() => setShowJobImport(false)}>
                <p className="small muted">粘贴岗位数据：company / title / jdOriginal 必填。仅在本机处理，不上传。</p>
                <textarea rows={8} value={jobImportText} onChange={e => setJobImportText(e.target.value)} placeholder='{"company":"…","title":"…","jdOriginal":"…","sourceUrl":"…","verified":false}' />
                {jobImportErr && <div className="notice bad small">{jobImportErr}</div>}
                <div className="row" style={{ marginTop: 8 }}>
                  <button className="btn primary sm" onClick={doJobImport} disabled={!jobImportText.trim()}>校验并导入</button>
                  <button className="btn sm ghost" onClick={() => setShowJobImport(false)}>取消</button>
                </div>
              </Modal>
            )}
            {showVersionImport && (
              <Modal title="导入简历版本" onClose={() => setShowVersionImport(false)}>
                <p className="small muted">粘贴已冻结的简历版本数据。同一版本重复导入不会新增记录，内容冲突则拒绝。仅在本机处理，不上传。</p>
                <textarea rows={8} value={versionImportText} onChange={e => setVersionImportText(e.target.value)} placeholder='{"id":"V-EXT-1","name":"…","jobId":"J-…","lang":"zh","template":"single-column","factRefs":[…],"contentSnapshot":[…],"confirmedAt":"…"}' />
                {versionImportErr && <div className="notice bad small">{versionImportErr}</div>}
                <div className="row" style={{ marginTop: 8 }}>
                  <button className="btn primary sm" onClick={doVersionImport} disabled={!versionImportText.trim()}>校验并导入</button>
                  <button className="btn sm ghost" onClick={() => setShowVersionImport(false)}>取消</button>
                </div>
              </Modal>
            )}
            {job && (
              <>
                <div className="small muted" style={{ marginTop: 8 }}>
                  {job.verified ? '来源方声明已核验，本应用未独立复核' : '来源方未声明核验，不标官方'}
                  {job.sourceUrl ? ` · ${job.sourceUrl}` : ' · 未提供来源链接'}
                </div>
                <div className="small muted" style={{ marginTop: 8 }}>JD 原文（保留原始语言）</div>
                <div className="evidence">{job.jdOriginal}</div>
                {analysis && (
                  <>
                    <div className="section-title">JD 对照 <span className="tag-note">基础对照 · 缺口只提示不编造</span></div>
                    <div className="small"><b>有事实支持：</b></div>
                    {analysis.supported.length ? analysis.supported.map(x => {
                      const evidence = evidenceFor(x)
                      return <div key={x} className="map-line"><Badge tone="ok">{x}</Badge>{evidence && <span className="small muted">证据：{evidence.title}</span>}</div>
                    }) : <div className="small muted">无命中</div>}
                    <div className="small" style={{ marginTop: 4 }}><b>缺口（不编造）：</b>{analysis.gaps.length ? analysis.gaps.map(x => <Badge key={x} tone="warn">{x}</Badge>) : <span className="muted">无</span>}</div>
                    <div className="small muted" style={{ marginTop: 6 }}>关键词命中只说明简历文本出现了对应词，不是能力评分，也不代表录用概率。</div>
                  </>
                )}
              </>
            )}
            <details className="parse-details">
              <summary>高级：导入已有岗位数据</summary>
              <div className="row" style={{ marginTop: 6 }}>
                <button className="btn sm" onClick={() => setShowJobImport(true)}>导入岗位数据</button>
                <span className="small muted">支持粘贴结构化岗位数据，仅本机处理。</span>
              </div>
            </details>
          </div>

          <div className="card">
            <div className="row spread">
              <h3>修改建议与逐条审核</h3>
              <div className="row">
                <button className={`btn sm${aiMode === 'rule' ? ' primary' : ''}`} onClick={() => { setAiMode('rule'); setSuggestions([]); setModelQuestions([]); setGuardRejected([]) }}>基础模式</button>
                <button className={`btn sm${aiMode === 'ai' ? ' primary' : ''}`} onClick={() => { setAiMode('ai'); setSuggestions([]); setModelQuestions([]); setGuardRejected([]); setAiErr('') }} disabled={!GATEWAY || !aiAvailable} title={!aiAvailable ? '智能服务暂不可用' : '使用统一模型网关改写'}>智能改写</button>
              </div>
            </div>
            {GATEWAY && aiMode === 'ai' && <AiTrialGate />}
            <div className="row" style={{ margin: '6px 0' }}>
              <Badge tone={provider.isModel ? 'info' : 'muted'}>{provider.name}</Badge>
              {aiMode === 'ai' && aiStatusLoaded && !aiAvailable && <Badge tone="bad">智能改写暂不可用</Badge>}
              {aiMode === 'ai' && aiStatus?.mode === 'mock' && <Badge tone="muted">Mock 链路演示 · 未调用真实模型</Badge>}
              {aiMode === 'ai' && aiGateReason && <Badge tone="warn">{aiGateReason}</Badge>}
            </div>
            <p className="small muted">智能改写仅发送目标 JD 和你本次勾选的已确认事实最小字段；四项 AI 能力共用一次体验资格、5 次请求及全站费用上限。建议可优化表达、重点和结构，须逐条接受 / 拒绝 / 继续编辑；审核后的表达只存入新版本，主简历事实与历史版本不被改写。程序护栏拦截无依据新增，但<b>不能证明自然语言内容完全真实</b>，须逐条人工审核。</p>
            <button className="btn primary sm" onClick={() => void genSuggestions()} disabled={sugLoading || (aiMode === 'ai' && !!aiGateReason)}>{sugLoading ? '生成中…' : '生成修改建议'}</button>
            {aiErr && <div className="notice bad small">{aiErr}</div>}
            {modelQuestions.length > 0 && (
              <div className="notice warn small">
                <b>模型追问（资料不足，不自行补全；可不回答，保留缺失状态）：</b>
                <ul style={{ margin: '4px 0 0 18px' }}>{modelQuestions.map((q, i) => <li key={i}>{q}</li>)}</ul>
              </div>
            )}
            {guardRejected.length > 0 && (
              <div className="notice bad small">
                <b>已拦截 {guardRejected.length} 条建议（不进入审核）：</b>
                <ul style={{ margin: '4px 0 0 18px' }}>{guardRejected.map((r, i) => <li key={i}>{r.reason}</li>)}</ul>
              </div>
            )}
            {suggestions.length === 0 && !sugLoading && <div className="small muted" style={{ marginTop: 6 }}>暂无建议。{aiMode === 'rule' ? '基础模式仅排序与标点规范化；如需改写表达可在服务可用时使用智能改写。' : ''}</div>}
            {suggestions.map(sug => {
              const f = factOf(sug.factId)
              if (!f) return null
              const stale = sug.kind === 'TEXT_EDIT' && sug.factRevision !== f.revision
              const r = reviews[sug.id]
              if (sug.kind === 'REORDER') {
                return (
                  <div key={sug.id} className="fact-item">
                    <div className="row spread">
                      <div>
                        <b className="small">{sug.targetIndex === undefined ? `将「${f.title}」前置` : `将「${f.title}」调整到第 ${sug.targetIndex + 1} 位`}{selected.includes(f.id) ? '' : '并选入'}</b>
                        <div className="small muted">{sug.reason}</div>
                      </div>
                      <div className="row">
                        {r?.decision === 'ACCEPTED' ? <Badge tone="ok">已接受</Badge> : r?.decision === 'REJECTED' ? <Badge tone="muted">已拒绝</Badge> : (
                          <>
                            <button className="btn primary sm" onClick={() => acceptReorder(sug)}>接受</button>
                            <button className="btn sm" onClick={() => setReviews(prev => ({ ...prev, [sug.id]: { decision: 'REJECTED', finalText: '' } }))}>拒绝</button>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                )
              }
              const proposed = sug.proposedText ?? ''
              const shownFinal = r?.decision === 'EDITED' ? r.finalText : proposed
              return (
                <div key={sug.id} className="fact-item">
                  <div className="row spread">
                    <b className="small">表达修改 · {f.title} <span className="muted">（修订 {sug.factRevision}）</span></b>
                    {stale && <Badge tone="bad">建议已过期：事实已更新，不会写入版本</Badge>}
                    <div className="row">
                      {r?.decision === 'ACCEPTED' && <Badge tone="ok">已接受</Badge>}
                      {r?.decision === 'EDITED' && <Badge tone="info">已编辑</Badge>}
                      {r?.decision === 'REJECTED' && <Badge tone="muted">已拒绝</Badge>}
                      <button className="btn primary sm" disabled={stale} onClick={() => setReviews(prev => ({ ...prev, [sug.id]: { decision: 'ACCEPTED', finalText: proposed } }))}>接受</button>
                      <button className="btn sm" disabled={stale} onClick={() => { setEditingSug(editingSug === sug.id ? null : sug.id); setReviews(prev => ({ ...prev, [sug.id]: { decision: 'EDITED', finalText: prev[sug.id]?.finalText || proposed } })) }}>编辑</button>
                      <button className="btn sm" onClick={() => { setReviews(prev => ({ ...prev, [sug.id]: { decision: 'REJECTED', finalText: '' } })); setEditingSug(null) }}>拒绝</button>
                    </div>
                  </div>
                  <div className="small muted">{sug.reason}</div>
                  {sug.jdRequirement && <div className="small"><Badge tone="info">对应 JD：{sug.jdRequirement}</Badge></div>}
                  {sug.riskNote && <div className="small" style={{ color: 'var(--warn)' }}>风险提示：{sug.riskNote}</div>}
                  <div className="diff-block">
                    <div className="diff-before"><span className="diff-tag">修改前（事实原文）</span>{f.text}</div>
                  <div className={`diff-after${r?.decision === 'REJECTED' ? ' rejected' : ''}`}>
                    <span className="diff-tag">{r?.decision === 'REJECTED' ? '修改后（已拒绝，不进入版本）' : r?.decision === 'ACCEPTED' ? '修改后（已接受）' : r?.decision === 'EDITED' ? '修改后（已编辑）' : '修改后（待审核）'}</span>{shownFinal}
                  </div>
                  </div>
                  {editingSug === sug.id && (
                    <textarea rows={3} value={r?.finalText ?? proposed}
                      onChange={e => setReviews(prev => ({ ...prev, [sug.id]: { decision: 'EDITED', finalText: e.target.value } }))} />
                  )}
                </div>
              )
            })}
          </div>

          <div className="card">
            <h3>选择与排序（只列已确认事实）</h3>
            <p className="small muted">勾选进入本版本；顺序即简历内章节内排序。未确认事实不出现在此列表。也可不改建议、直接自行修改某条表达。</p>
            {confirmed.map(f => {
              const idx = selected.indexOf(f.id)
              const ce = customEdits[f.id]
              return (
                <div key={f.id}>
                  <div className="map-line">
                    <input type="checkbox" style={{ width: 'auto' }} checked={idx !== -1}
                      onChange={e => setSelected(prev => e.target.checked ? (prev.includes(f.id) ? prev : [...prev, f.id]) : prev.filter(x => x !== f.id))} />
                    <FactBadge type={f.type} />
                    <span>{f.title}</span>
                    {f.isDemo && <DemoTag />}
                    <span className="small muted">修订 {f.revision}</span>
                    {ce && <Badge tone="info">自定义表达</Badge>}
                    {idx !== -1 && (
                      <span className="row" style={{ marginLeft: 'auto' }}>
                        <button className="btn sm ghost" onClick={() => { setEditingFact(editingFact === f.id ? null : f.id); if (!ce) setCustomEdits(prev => ({ ...prev, [f.id]: { finalText: f.text, reason: '' } })) }}>改表达</button>
                        <span className="small muted">#{idx + 1}</span>
                        <button className="btn sm ghost" onClick={() => move(f.id, -1)} disabled={idx === 0}>↑</button>
                        <button className="btn sm ghost" onClick={() => move(f.id, 1)} disabled={idx === selected.length - 1}>↓</button>
                      </span>
                    )}
                  </div>
                  {editingFact === f.id && (
                    <div className="fact-item pending">
                      <div className="small muted">原文：{f.text}</div>
                      <textarea rows={3} value={ce?.finalText ?? f.text}
                        onChange={e => setCustomEdits(prev => ({ ...prev, [f.id]: { finalText: e.target.value, reason: prev[f.id]?.reason ?? '' } }))} />
                      <Field label="修改原因（随版本保存，可追溯）">
                        <input value={ce?.reason ?? ''} onChange={e => setCustomEdits(prev => ({ ...prev, [f.id]: { finalText: prev[f.id]?.finalText ?? f.text, reason: e.target.value } }))} placeholder="如：突出独立负责部分" />
                      </Field>
                      <div className="row">
                        <button className="btn primary sm" onClick={() => setEditingFact(null)}>完成</button>
                        <button className="btn sm ghost" onClick={() => { setCustomEdits(prev => { const n = { ...prev }; delete n[f.id]; return n }); setEditingFact(null) }}>放弃自定义</button>
                      </div>
                    </div>
                  )}
                </div>
              )
            })}
            <div className="form-grid" style={{ marginTop: 10 }}>
              <Field label="版本名称"><input value={name} onChange={e => setName(e.target.value)} placeholder={`${job?.title ?? '通用'}定制版`} /></Field>
              <Field label="语言（章节标题语言；内容保留原文）">
                <select value={lang} onChange={e => setLang(e.target.value as 'zh' | 'en')}>
                  <option value="zh">中文</option><option value="en">English</option>
                </select>
              </Field>
            </div>
            {selectedHasClearDuplicate && <div className="notice warn small">当前选择同时包含同一经历的旧版与扩充版（名称、机构、时间一致且正文被完整保留）。请取消旧版，只保留新增成果完整的条目后再冻结。</div>}
            <button className="btn primary" onClick={save} disabled={!selected.length || selectedHasDuplicateContent || selectedHasClearDuplicate}>确认另存新版本（冻结快照＋审核表达）</button>
            {msg && <div className="notice info small">{msg}</div>}
          </div>
        </div>

        <div>
          <div className="card">
            <div className="row spread">
              <h3>版本与实时预览</h3>
              <div className="row">
                <button className={`btn sm${previewMode === 'draft' ? ' primary' : ''}`} onClick={() => setPreviewMode('draft')}>当前编辑</button>
                <button className={`btn sm${previewMode === 'frozen' ? ' primary' : ''}`} onClick={() => setPreviewMode('frozen')} disabled={!jobVersions.length}>冻结版本</button>
                <select
                  style={{ width: 200 }}
                  value={frozenPreview?.id ?? ''}
                  onChange={e => { setPreviewId(e.target.value); setPreviewMode('frozen') }}
                  disabled={!jobVersions.length}
                  aria-label="当前岗位的定制版本"
                >
                  {jobVersions.length
                    ? jobVersions.map(v => <option key={v.id} value={v.id}>{v.name}{v.isDemo ? ' · 示例' : ''}</option>)
                    : <option value="">本岗位暂无定制版本</option>}
                </select>
                <button className="btn primary sm" onClick={() => void doDownloadPdf()} disabled={previewMode !== 'frozen' || !frozenPreview || pdfBusy}>{pdfBusy ? '生成中…' : '下载 PDF'}</button>
                <button className="btn sm" onClick={() => void openPdfPreview()} disabled={previewMode !== 'frozen' || !frozenPreview || pdfBusy}>预览 PDF</button>
                <button className="btn sm" onClick={() => window.print()} disabled={previewMode !== 'frozen' || !frozenPreview}>浏览器打印</button>
              </div>
            </div>
            <p className="small muted">
              当前岗位：<b>{job ? `${job.company} · ${job.title}` : '未选择'}</b>。当前编辑预览只反映左侧勾选与表达修改，不写入历史版本；冻结版本仅展示本岗位快照，不借用母版或其他岗位版本。
              {previewMode === 'frozen' && preview ? <> 快照冻结于 {preview.confirmedAt.slice(0, 16).replace('T', ' ')}，此后主简历修改不影响本版本。{preview.reviewedContent?.length ? `本版本含 ${preview.reviewedContent.length} 条审核定稿表达。` : ''}</> : ''}
            </p>
            {previewMode === 'draft' && <div className="notice info small">正在预览当前编辑结果（未冻结）。PDF、打印与 JSON 导出只接受冻结版本，避免把草稿误当作投递附件。</div>}
            {previewMode === 'frozen' && frozenPreview && (frozenDuplicateIds.length > 0 || frozenHasDuplicateContent) && (
              <div className="notice warn small">
                该历史冻结版本含重复事实或重复内容。为保留历史真实性，系统不会改写它；可载入当前编辑状态，整理后另存新版本。
                <button className="btn sm" style={{ marginLeft: 8 }} onClick={loadCleanedFromFrozen}>载入并整理新版本</button>
              </div>
            )}
            <details className="parse-details">
              <summary>高级：版本数据（JSON）</summary>
              <div className="row" style={{ marginTop: 6 }}>
                <button className="btn sm" onClick={exportVersionJson} disabled={previewMode !== 'frozen' || !frozenPreview}>导出版本数据</button>
                <button className="btn sm" onClick={() => setShowVersionImport(true)}>导入版本数据</button>
              </div>
              {versionMsg && <div className={`notice ${versionMsg.startsWith('已导出') ? 'info' : 'bad'} small`}>{versionMsg}</div>}
            </details>
            {!s.exportContactAuthorized && (
              <div className="notice warn small">
                PDF 默认不写入邮箱和电话。若招聘方需要联系方式，请先在<a href="#/resume/fields">网申字段页</a>明确授权；授权只影响你主动导出的文件。
              </div>
            )}
            {preview && !preview.personSnapshot && (
              <div className="notice warn small">
                该历史版本创建于个人信息冻结功能之前，未保存当时的个人信息。预览 / PDF 会使用<b>当前</b>姓名、学校等资料，无法完整还原当初投递文件；PDF 内已加注说明。
              </div>
            )}
            {pdfMsg && <div className="notice info small">{pdfMsg}</div>}
            {preview ? (
              <div className="print-area">
                <ResumePaper snapshot={preview.contentSnapshot} person={preview.personSnapshot ?? s.person} lang={preview.lang} reviewed={preview.reviewedContent} />
              </div>
            ) : (
              <div className="notice warn small">
                <b>该岗位还没有定制版本。</b>
                <div>请先在左侧勾选已确认事实并「确认另存新版本」冻结首版；冻结后才能预览、下载本岗 PDF 与版本 JSON。</div>
                <div className="row" style={{ marginTop: 6 }}>
                  <a className="btn sm" href="#/resume/master">查看主简历（非本岗定制版）</a>
                  <a className="btn sm" href={`#/match/${jobId}`}>查看岗位匹配</a>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
      {pdfPreviewUrl && (
        <Modal title="PDF 预览（与下载文件同一版本）" onClose={closePdfPreview} wide>
          <iframe title="简历 PDF 预览" src={pdfPreviewUrl} style={{ width: '100%', height: '70vh', border: '1px solid var(--line)', borderRadius: 8 }} />
          <div className="row" style={{ marginTop: 8 }}>
            <button className="btn primary sm" onClick={() => void doDownloadPdf()} disabled={pdfBusy}>下载此版本 PDF</button>
            <button className="btn sm" onClick={closePdfPreview}>关闭预览</button>
          </div>
        </Modal>
      )}
    </div>
  )
}