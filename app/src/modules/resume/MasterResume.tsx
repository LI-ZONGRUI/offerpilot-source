// A1 主简历：个人事实库（唯一事实源）。文件/粘贴解析→候选→逐条确认；修改产生新修订。
import { useEffect, useRef, useState } from 'react'
import { useStore, switchStorageMode } from '../../core/store'
import { FACT_TYPE_LABEL, type FactType, type ProfileFact } from '../../core/types'
import { addFact, confirmFact, rejectFact, reviseFact, deleteFact, importParsedResume, addUnassignedAsFact, updatePerson, archiveDuplicateFacts, mergeFactCandidate } from '../../core/actions'
import { diffFactText, exactDuplicateGroups, factContentKey, factSimilarityKey, findPossibleSameExperience, isActiveFact } from '../../core/dedup'
import { parseResumeTextV2, type ParsedCandidate, type PersonHints } from '../../core/resumeParser'
import { extractFileText } from '../../core/fileImport'
import { requestParseAssist } from '../../core/aiClient'
import type { ParseAssistItem } from '../../core/aiTypes'
import { Badge, DemoTag, Field, HelpTip, Modal, MoreItem, MoreMenu, Empty } from '../../components/ui'

const TYPE_TONE: Record<FactType, 'ok' | 'warn' | 'bad' | 'info' | 'brand' | 'muted'> = {
  INTERNSHIP: 'info', EMPLOYMENT: 'brand', PROJECT: 'warn', ACADEMIC: 'ok',
  RESEARCH: 'info', COMPETITION: 'brand', SKILL: 'muted', OTHER: 'muted',
}

const CONFIRMED_GROUPS: { type: FactType; label: string }[] = [
  { type: 'ACADEMIC', label: '教育背景' },
  { type: 'INTERNSHIP', label: '实习经历' },
  { type: 'EMPLOYMENT', label: '工作经历' },
  { type: 'PROJECT', label: '项目经历' },
  { type: 'RESEARCH', label: '科研经历' },
  { type: 'COMPETITION', label: '竞赛获奖' },
  { type: 'SKILL', label: '技能证书' },
  { type: 'OTHER', label: '其他' },
]

export function FactBadge({ type }: { type: FactType }) {
  return <Badge tone={TYPE_TONE[type]}>{FACT_TYPE_LABEL[type]}</Badge>
}

const EMPTY_FORM = { type: 'PROJECT' as FactType, title: '', org: '', dateRange: '', text: '' }

function personHintItems(h: PersonHints): { label: string; value: string }[] {
  return [
    { label: '姓名', value: h.name },
    { label: '邮箱', value: h.email },
    { label: '电话', value: h.phone },
    { label: '学校', value: h.school },
    { label: '学历/专业', value: h.degree },
    { label: '预计毕业', value: h.expectedGraduation },
    { label: '求职意向', value: h.jobIntention },
  ].filter(x => x.value)
}
type ParseStage = 'idle' | 'reading' | 'extracting' | 'parsing'
const PARSE_STAGE_LABEL: Record<ParseStage, string> = {
  idle: '', reading: '正在读取文件…', extracting: '正在本地提取文字（PDF/DOCX）…', parsing: '正在按章节解析候选…',
}

function UploadIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 16V4M7 9l5-5 5 5" />
      <path d="M5 15v4h14v-4" />
    </svg>
  )
}

function PencilIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 20h4l10-10-4-4L4 16z" />
      <path d="m13.5 5.5 4 4" />
    </svg>
  )
}

export function MasterResume() {
  const s = useStore()
  const [paste, setPaste] = useState('')
  const [parseMsg, setParseMsg] = useState('')
  const [fileErr, setFileErr] = useState('')
  const [parseStage, setParseStage] = useState<ParseStage>('idle')
  const [extractedText, setExtractedText] = useState('')
  const [lastParse, setLastParse] = useState<{ sourceLabel: string; candidates: ParsedCandidate[]; personHints: PersonHints } | null>(null)
  const [unassigned, setUnassigned] = useState<{ text: string; reason: string }[]>([])
  const [assist, setAssist] = useState<Record<string, ParseAssistItem>>({})
  const [assistBusy, setAssistBusy] = useState(false)
  const [assistMsg, setAssistMsg] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)
  const [showAdd, setShowAdd] = useState(false)
  const [form, setForm] = useState(EMPTY_FORM)
  const [editing, setEditing] = useState<ProfileFact | null>(null)
  const [editForm, setEditForm] = useState(EMPTY_FORM)
  const [historyOf, setHistoryOf] = useState<ProfileFact | null>(null)
  const [person, setPerson] = useState(s.person)
  const [editPersonOpen, setEditPersonOpen] = useState(false)
  const [pasteOpen, setPasteOpen] = useState(false)
  const [duplicatesOpen, setDuplicatesOpen] = useState(false)
  const [retainedByGroup, setRetainedByGroup] = useState<Record<number, string>>({})
  const [mergeCandidateId, setMergeCandidateId] = useState('')
  const [mergeTargetId, setMergeTargetId] = useState('')
  const [mergeErr, setMergeErr] = useState('')

  // 保存 / 重置 / 恢复演示会替换 person 引用；同步到表单，不影响正在输入的内容。
  useEffect(() => { setPerson(s.person) }, [s.person])

  const activeFacts = s.facts.filter(isActiveFact)
  const pending = activeFacts.filter(f => f.confirmationStatus === 'PENDING')
  const confirmed = activeFacts.filter(f => f.confirmationStatus === 'CONFIRMED')
  const rejected = activeFacts.filter(f => f.confirmationStatus === 'REJECTED')
  const duplicateGroups = exactDuplicateGroups(activeFacts)
  const isBlankProfile = activeFacts.length === 0 && !s.person.name.trim()

  const profileMeta = [
    s.person.school,
    s.person.degree,
    s.person.expectedGraduation ? `预计 ${s.person.expectedGraduation.replace('-', '.')} 毕业` : '',
    s.person.jobIntention ? `意向 ${s.person.jobIntention}` : '',
  ].filter(Boolean).join(' · ')
  const contact = [s.person.email, s.person.phone].filter(Boolean).join(' · ')

  const closePersonEdit = () => { setPerson(s.person); setEditPersonOpen(false) }
  const savePerson = () => { updatePerson(person); setEditPersonOpen(false) }
  const jumpToPending = () => document.getElementById('pending-review')?.scrollIntoView({ behavior: 'smooth', block: 'start' })

  const runParse = (text: string, sourceLabel: string) => {
    const out = parseResumeTextV2(text)
    const result = importParsedResume(out)
    setLastParse({ sourceLabel, candidates: out.candidates, personHints: out.personHints })
    setUnassigned(out.unassigned)
    const hints = Object.entries(out.personHints).filter(([k, v]) => k !== 'links' && k !== 'languages' && typeof v === 'string' && v).length
    setParseMsg(`${sourceLabel}：识别 ${result.parsed} 条，新增待确认 ${result.added} 条，重复跳过 ${result.exactDuplicatesSkipped} 条，相似内容待审核 ${result.similarForReview} 条${hints ? `，另有 ${hints} 项个人信息待确认` : ''}${out.unassigned.length ? `，${out.unassigned.length} 段未归类原文已保留` : ''}。`)
    return result
  }

  const applyPersonHints = () => {
    if (!lastParse) return
    const h = lastParse.personHints
    const merged = {
      ...person,
      name: h.name || person.name,
      email: h.email || person.email,
      phone: h.phone || person.phone,
      school: h.school || person.school,
      degree: h.degree || person.degree,
      expectedGraduation: h.expectedGraduation || person.expectedGraduation,
      jobIntention: h.jobIntention || person.jobIntention,
    }
    setPerson(merged)
    updatePerson(merged)
    setParseMsg('已采用识别到的个人信息并保存；仍可通过个人资料卡的编辑按钮修改。')
  }

  const doParse = async () => {
    if (!paste.trim()) return
    setFileErr(''); setParseStage('parsing')
    await new Promise<void>(resolve => setTimeout(resolve, 0))
    const result = runParse(paste, '粘贴文本')
    if (result.parsed) { setExtractedText(paste); setPaste('') }
    setParseStage('idle')
  }

  const handleFile = async (file: File) => {
    setFileErr(''); setParseMsg(''); setParseStage('reading')
    try {
      const buf = await file.arrayBuffer()
      setParseStage('extracting')
      const r = await extractFileText(file.name, buf)
      if (!r.ok) {
        setFileErr(`${r.error} ${r.suggestion}`)
        return
      }
      setExtractedText(r.text)
      setParseStage('parsing')
      await new Promise<void>(resolve => setTimeout(resolve, 0))
      runParse(r.text, `文件 ${file.name}${r.kind === 'pdf' && r.pages ? `（${r.pages} 页）` : ''}`)
    } catch (e) {
      setFileErr(`读取文件失败：${(e as Error).message}。可改用粘贴文本或手动新增。`)
    } finally {
      setParseStage('idle')
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  // AI 辅助归类：用户主动点击＝授权仅发送未归类片段（服务端脱敏）。结果只是建议，不自动确认任何事实。
  const runAssist = async () => {
    setAssistBusy(true); setAssistMsg('')
    const r = await requestParseAssist(unassigned.map(u => u.text))
    setAssistBusy(false)
    if (!r.ok) { setAssistMsg(`整理失败：${r.error}。仍可人工指定类型保存。`); return }
    const map: Record<string, ParseAssistItem> = {}
    for (const it of r.data.items) map[it.text] = it
    setAssist(map)
    setAssistMsg(r.data.mode === 'real' ? '建议已返回（仅供参考，须人工确认）。' : '基础建议已返回（仅供参考，须人工确认）。')
  }

  const submitAdd = () => {
    if (!form.title.trim() || !form.text.trim()) return
    addFact({ ...form, evidenceRef: '用户手填', autoConfirm: true })
    setForm(EMPTY_FORM)
    setShowAdd(false)
  }

  const submitEdit = () => {
    if (!editing) return
    reviseFact(editing.id, editForm, '用户编辑')
    setEditing(null)
  }

  const mergeCandidate = activeFacts.find(f => f.id === mergeCandidateId)
  const mergeMatches = mergeCandidate ? findPossibleSameExperience(activeFacts, mergeCandidate) : []
  const mergeTarget = mergeMatches.find(f => f.id === mergeTargetId) ?? mergeMatches.find(f => f.confirmationStatus === 'CONFIRMED')
  const mergeDiff = mergeCandidate && mergeTarget ? diffFactText(mergeTarget.text, mergeCandidate.text) : null

  const confirmPending = (id: string) => {
    const candidate = activeFacts.find(f => f.id === id)
    if (!candidate) return
    const matches = candidate.history.length ? [] : findPossibleSameExperience(activeFacts, candidate)
    if (matches.length) {
      setMergeCandidateId(id)
      setMergeTargetId(matches[0]?.id ?? '')
      setMergeErr('')
      return
    }
    const result = confirmFact(id)
    if (result === 'EXACT_DUPLICATE') setParseMsg('该候选与已有内容完全一致，已跳过重复确认并归档该候选。')
    else if (result === 'ALREADY_CONFIRMED') setParseMsg('该候选已经确认，未重复写入。')
    else if (result === 'CONFIRMED') setParseMsg('已确认 1 条事实。')
  }

  const mergePending = () => {
    try {
      const merged = mergeFactCandidate(mergeCandidateId, mergeTargetId)
      setMergeCandidateId('')
      setMergeTargetId('')
      setParseMsg(`已将新增内容更新到「${merged.title}」修订 ${merged.revision}；旧修订与已冻结简历保持不变。`)
    } catch (e) {
      setMergeErr((e as Error).message)
    }
  }

  const keepAsNew = () => {
    const result = confirmFact(mergeCandidateId)
    if (result === 'CONFIRMED' || result === 'EXACT_DUPLICATE' || result === 'ALREADY_CONFIRMED') {
      setMergeCandidateId('')
      setMergeTargetId('')
      setParseMsg('已按你的选择作为新经历确认；如内容属于同一经历，可稍后在定制简历中只选更新后的条目。')
    } else setMergeErr('候选状态已变化，请关闭后重新确认。')
  }

  const openDuplicates = () => {
    setRetainedByGroup(Object.fromEntries(duplicateGroups.map((group, index) => [index, group[0].id])))
    setDuplicatesOpen(true)
  }

  const cleanDuplicates = () => {
    const count = archiveDuplicateFacts(duplicateGroups.map((group, index) => ({
      keepId: retainedByGroup[index] ?? group[0].id,
      duplicateIds: group.map(f => f.id),
    })))
    setDuplicatesOpen(false)
    setParseMsg(`已归档 ${count} 条完全重复的事实；历史版本与引用保持不变。`)
  }

  return (
    <div>
      <div className="card profile-card">
        <div className="profile-main">
          <div className="profile-avatar" aria-hidden="true">{(s.person.name || '简').slice(0, 1)}</div>
          <div className="profile-info">
            <div className="profile-name-row">
              <b>{s.person.name || '未填写姓名'}</b>
              {s.person.isDemo && <DemoTag />}
            </div>
            <div className="profile-meta">{profileMeta || '完善基本信息后可生成正式简历'}</div>
            <div className="profile-contact small muted">
              {contact || '邮箱 / 电话未填写'}
              <HelpTip label="联系方式说明" align="left">联系方式仅在导出或网申字段授权后写入，默认不出现在简历文件中。</HelpTip>
            </div>
          </div>
        </div>
        <div className="profile-actions">
          {pending.length > 0 && (
            <button className="btn sm primary" onClick={jumpToPending}>审核待确认 {pending.length}</button>
          )}
          <button className="btn sm ghost icon-btn" onClick={() => setEditPersonOpen(true)} aria-label="编辑基本信息" title="编辑基本信息">
            <PencilIcon />
          </button>
        </div>
      </div>

      <div className="card import-card">
        <div className="row spread">
          <h3>{isBlankProfile ? '上传我的简历' : '导入简历'}</h3>
          <HelpTip label="导入说明" align="left">
            <b>支持 PDF / DOCX</b>，浏览器本地提取文字；旧版 .doc 请先另存为 .docx，扫描版 PDF 暂不做 OCR。按中英文章节标题识别，同一经历的多行描述会合并为一条候选。解析结果进入待确认区，不会直接成为正式资料。
          </HelpTip>
        </div>
        {isBlankProfile && (
          <p className="small muted" style={{ marginTop: -4 }}>
            首次使用从这里开始：上传简历后逐条确认，即可生成你的求职资料。也可以手动填写，或先看看示例。
          </p>
        )}
        <div className="import-drop">
          <span className="import-drop-icon"><UploadIcon /></span>
          <div className="import-drop-text">
            <b>上传简历文件</b>
            <span className="small muted">支持 PDF / DOCX</span>
          </div>
          <input ref={fileRef} type="file" accept=".pdf,.docx" style={{ display: 'none' }}
            onChange={e => { const f = e.target.files?.[0]; if (f) void handleFile(f) }} />
          <button className="btn primary sm" disabled={parseStage !== 'idle'} onClick={() => fileRef.current?.click()}>
            {parseStage === 'idle' ? '选择文件' : PARSE_STAGE_LABEL[parseStage]}
          </button>
        </div>
        <div className="import-privacy small muted">浏览器本地解析，不上传外部服务。</div>
        {parseStage !== 'idle' && (
          <div className="small muted import-msg" role="status">{PARSE_STAGE_LABEL[parseStage]} 文件不会上传到外部服务。</div>
        )}
        {fileErr && <div className="notice bad small">{fileErr}</div>}
        {parseMsg && <div className="small muted import-msg">{parseMsg}</div>}
        <div className="import-secondary">
          <button className="link-btn" onClick={() => setPasteOpen(v => !v)} aria-expanded={pasteOpen}>
            {pasteOpen ? '收起粘贴框' : '粘贴文本解析'}
            <span className={`caret${pasteOpen ? ' open' : ''}`} aria-hidden="true">▾</span>
          </button>
          <span className="link-sep" aria-hidden="true" />
          <button className="link-btn" onClick={() => setShowAdd(true)}>手动新增一条</button>
          {isBlankProfile && (
            <>
              <span className="link-sep" aria-hidden="true" />
              <button className="link-btn" onClick={() => switchStorageMode('demo')}>先看看示例（虚构数据）</button>
            </>
          )}
        </div>
        {pasteOpen && (
          <div className="paste-box">
            <textarea rows={4} value={paste} onChange={e => setPaste(e.target.value)} placeholder={'项目经历\nAgent 求职助手 | 个人项目 | 2026.05–至今\n负责简历解析原型与字段映射实验。\n搭建字段映射规则引擎。'} />
            <div className="row" style={{ marginTop: 8 }}>
              <button className="btn primary sm" onClick={() => void doParse()} disabled={!paste.trim() || parseStage !== 'idle'}>解析粘贴文本</button>
            </div>
          </div>
        )}
        {lastParse && personHintItems(lastParse.personHints).length > 0 && (
          <div className="notice info small">
            <div className="row spread">
              <b>识别到的个人信息（确认后写入）</b>
              <button className="btn sm primary" onClick={applyPersonHints}>采用并保存</button>
            </div>
            <div>{personHintItems(lastParse.personHints).map(x => `${x.label}：${x.value}`).join(' · ')}</div>
            {lastParse.personHints.languages.length > 0 && <div className="muted">语言成绩：{lastParse.personHints.languages.join('；')}（已生成技能候选）</div>}
            {lastParse.personHints.links.length > 0 && <div className="muted">项目链接：已保留在对应项目候选的正文中。</div>}
          </div>
        )}
        {lastParse && (
          <details className="parse-details">
            <summary>查看解析对照 · 原文 / 候选 {lastParse.candidates.length} 条</summary>
            <div className="parse-compare">
              <div>
                <div className="small muted"><b>提取原文</b> · {lastParse.sourceLabel}</div>
                <pre className="evidence parse-raw">{extractedText || '（未保留原文）'}</pre>
              </div>
              <div>
                <div className="small muted"><b>结构化候选（{lastParse.candidates.length}）</b> · 导入时为待确认</div>
                {lastParse.candidates.length === 0 && <div className="small muted">未识别出章节候选，请手动新增或检查原文。</div>}
                {lastParse.candidates.map((c, i) => (
                  <div key={i} className="fact-item pending parse-candidate">
                    <div className="row"><FactBadge type={c.type} /><b>{c.title}</b><Badge tone="warn">待确认</Badge></div>
                    <div className="fact-meta">{c.org} {c.dateRange && `· ${c.dateRange}`}</div>
                    <div className="small">{c.text}</div>
                    <div className="evidence">依据：{c.evidenceRef}</div>
                  </div>
                ))}
              </div>
            </div>
          </details>
        )}
      </div>

      {unassigned.length > 0 && (
        <div className="card">
          <div className="row spread">
            <h3>未归类原文（{unassigned.length}）</h3>
            <Badge tone="warn">已保留 · 不静默丢弃</Badge>
          </div>
          <p className="small muted">以下内容未能自动归入章节（如姓名/联系方式/摘要）。可指定类型保存为事实，或忽略（原文仍保留在此展示）。辅助整理仅发送这些片段（脱敏后），不发送完整简历；不回答追问可保留缺失状态。</p>
          <div className="row" style={{ marginBottom: 8 }}>
            <button className="btn sm" onClick={() => void runAssist()} disabled={assistBusy}>{assistBusy ? '整理中…' : '辅助归类＋经历追问'}</button>
            {assistMsg && <span className="small muted">{assistMsg}</span>}
          </div>
          {unassigned.map((u, i) => (
            <UnassignedRow key={i} item={u} assist={assist[u.text]} onKeep={type => { addUnassignedAsFact(u.text, type); setUnassigned(list => list.filter((_, j) => j !== i)) }} onDismiss={() => setUnassigned(list => list.filter((_, j) => j !== i))} />
          ))}
        </div>
      )}

      {pending.length > 0 && (
        <div className="card" id="pending-review">
          <div className="row spread">
            <h3>待确认候选（{pending.length}）</h3>
            <Badge tone="warn">未确认 · 不进简历与网申</Badge>
          </div>
          {pending.map(f => (
            <div key={f.id} className="fact-item pending">
              <div className="row spread">
                <div className="row"><FactBadge type={f.type} /><b>{f.title}</b>{f.isDemo && <DemoTag />}</div>
                <div className="row">
                  <select value={f.type} style={{ width: 90 }} onChange={e => reviseFact(f.id, { type: e.target.value as FactType }, '确认前修正类型')}>
                    {Object.entries(FACT_TYPE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </select>
                  <button className="btn sm" onClick={() => { setEditing(f); setEditForm({ type: f.type, title: f.title, org: f.org, dateRange: f.dateRange, text: f.text }) }}>编辑</button>
                  <button className="btn primary sm" onClick={() => confirmPending(f.id)}>确认</button>
                  <button className="btn sm danger" onClick={() => rejectFact(f.id)}>拒绝</button>
                </div>
              </div>
              <div className="fact-meta">{f.org} {f.dateRange && `· ${f.dateRange}`}</div>
              <div className="small">{f.text}</div>
              <div className="small faint" style={{ marginTop: 2 }}>来源：{f.evidenceRef}</div>
            </div>
          ))}
        </div>
      )}

      {duplicateGroups.length > 0 && (
        <div className="card">
          <div className="row spread">
            <div>
              <h3>重复经历（{duplicateGroups.length} 组）</h3>
              <div className="small muted">仅标记类型、名称、机构、时间和正文完全一致的条目；相似但内容不同的条目不会自动处理。</div>
            </div>
            <button className="btn sm" onClick={openDuplicates}>检查重复项</button>
          </div>
        </div>
      )}

      <div className="card">
        <div className="row spread">
          <h3>已确认事实（{confirmed.length}）</h3>
          <HelpTip label="事实库说明">
            唯一事实源。修改会生成新修订；已被简历版本引用的旧修订不会被改写，删除被引用的事实时会被阻止。
          </HelpTip>
        </div>
        {confirmed.length === 0 && <Empty text="暂无已确认事实。导入简历或手动新增后逐条确认。" />}
        {CONFIRMED_GROUPS.map(g => {
          const items = confirmed.filter(f => f.type === g.type)
          if (!items.length) return null
          return (
            <details className="fact-group" key={g.type}>
              <summary><span>{g.label}</span><span className="fact-group-count">{items.length}</span></summary>
              <div className="fact-group-body">
                {items.map(f => (
                  <div key={f.id} className="fact-row">
                    <div className="fact-row-head">
                      <div className="row">
                        <b>{f.title}</b>
                        {f.isDemo && <span className="demo-mark">演示</span>}
                      </div>
                      <div className="row fact-row-actions">
                        <button className="btn sm ghost" onClick={() => { setEditing(f); setEditForm({ type: f.type, title: f.title, org: f.org, dateRange: f.dateRange, text: f.text }) }}>修改</button>
                        <MoreMenu label="更多操作" compact>
                          {f.history.length > 0 && <MoreItem onClick={() => setHistoryOf(f)}>修订历史（{f.history.length}）</MoreItem>}
                          <MoreItem danger onClick={() => { if (!deleteFact(f.id)) alert('该事实已被简历版本引用，不可删除（版本快照需可追溯）。') }}>删除</MoreItem>
                        </MoreMenu>
                      </div>
                    </div>
                    <div className="small muted">{f.org}{f.dateRange ? ` · ${f.dateRange}` : ''} · 修订 {f.revision}</div>
                    <div className="small fact-row-text">{f.text}</div>
                    <div className="small faint">来源：{f.evidenceRef}</div>
                  </div>
                ))}
              </div>
            </details>
          )
        })}
        {rejected.length > 0 && (
          <details className="rejected-details">
            <summary className="small muted">已拒绝（{rejected.length}）· 不进入简历与网申</summary>
            {rejected.map(f => (
              <div key={f.id} className="fact-item rejected">
                <div className="row"><FactBadge type={f.type} /><b>{f.title}</b><Badge tone="bad">已拒绝</Badge></div>
                <div className="fact-meta">{f.org} {f.dateRange && `· ${f.dateRange}`}</div>
                <div className="small">{f.text}</div>
                <div className="small faint" style={{ marginTop: 2 }}>来源：{f.evidenceRef}</div>
              </div>
            ))}
          </details>
        )}
      </div>

      {mergeCandidate && (
        <Modal title="确认是更新既有经历，还是新增经历？" onClose={() => { setMergeCandidateId(''); setMergeTargetId('') }}>
          <div className="notice info small">找到类型、名称和机构相同或相近的既有事实。系统不会自动合并；请核对差异后选择。</div>
          <div className="fact-item pending">
            <div className="row"><FactBadge type={mergeCandidate.type} /><b>待确认：{mergeCandidate.title}</b></div>
            <div className="small muted">{mergeCandidate.org} {mergeCandidate.dateRange && `· ${mergeCandidate.dateRange}`}</div>
            <div className="small" style={{ whiteSpace: 'pre-wrap' }}>{mergeCandidate.text}</div>
          </div>
          {mergeMatches.length > 0 && <Field label="要更新的既有事实">
            <select value={mergeTarget?.id ?? ''} onChange={e => setMergeTargetId(e.target.value)}>
              {mergeMatches.map(f => (
                <option key={f.id} value={f.id}>
                  {f.title} · {f.dateRange || '无时间'} · 修订 {f.revision}{factSimilarityKey(f) === factSimilarityKey(mergeCandidate) ? ' · 名称/机构/时间一致（推荐）' : ' · 仅名称/机构一致（请核对）'}
                </option>
              ))}
            </select>
          </Field>}
          {mergeTarget && <div className="fact-item">
            <div className="small muted">既有事实：{mergeTarget.dateRange || '无时间'} · 修订 {mergeTarget.revision}</div>
            <div style={{ whiteSpace: 'pre-wrap' }}>{mergeTarget.text}</div>
          </div>}
          {mergeDiff && <FactTextDiffView diff={mergeDiff} />}
          {mergeTarget && factSimilarityKey(mergeTarget) !== factSimilarityKey(mergeCandidate) && (
            <div className="notice warn small">两条经历的时间不同，不属于明确扩充。仅在你确认它们是同一经历时才更新。</div>
          )}
          {mergeErr && <div className="notice bad small">{mergeErr}</div>}
          <div className="row" style={{ marginTop: 12 }}>
            <button className="btn primary" disabled={!mergeTarget || mergeTarget.confirmationStatus !== 'CONFIRMED'} onClick={mergePending}>更新既有并确认</button>
            <button className="btn" onClick={keepAsNew}>作为新经历确认</button>
            <button className="btn ghost" onClick={() => { setMergeCandidateId(''); setMergeTargetId('') }}>取消</button>
          </div>
        </Modal>
      )}

      {duplicatesOpen && (
        <Modal title="检查并整理完全重复的经历" onClose={() => setDuplicatesOpen(false)}>
          <div className="notice info small">每组请选择保留项，其余重复项将归档而非删除；已冻结版本、申请关联和事实引用不会被改写。</div>
          {duplicateGroups.map((group, groupIndex) => (
            <div className="duplicate-group" key={factContentKey(group[0])}>
              <h4>第 {groupIndex + 1} 组 · {group[0].title}</h4>
              {group.map(fact => (
                <label className="duplicate-option" key={fact.id}>
                  <input type="radio" name={`duplicate-${groupIndex}`} checked={(retainedByGroup[groupIndex] ?? group[0].id) === fact.id}
                    onChange={() => setRetainedByGroup(current => ({ ...current, [groupIndex]: fact.id }))} />
                  <div>
                    <div className="row"><FactBadge type={fact.type} /><b>{fact.title}</b><Badge tone={fact.confirmationStatus === 'CONFIRMED' ? 'ok' : 'warn'}>{fact.confirmationStatus === 'CONFIRMED' ? '已确认' : '待确认'}</Badge></div>
                    <div className="small muted">{fact.org} {fact.dateRange && `· ${fact.dateRange}`} · {fact.id}</div>
                    <div className="small">{fact.text}</div>
                  </div>
                </label>
              ))}
            </div>
          ))}
          <div className="row" style={{ marginTop: 12 }}>
            <button className="btn primary" onClick={cleanDuplicates}>归档所选重复项</button>
            <button className="btn ghost" onClick={() => setDuplicatesOpen(false)}>取消</button>
          </div>
        </Modal>
      )}

      {editPersonOpen && (
        <Modal title="编辑基本信息" onClose={closePersonEdit}>
          <div className="form-grid">
            <Field label="姓名"><input value={person.name} onChange={e => setPerson({ ...person, name: e.target.value })} /></Field>
            <Field label="邮箱"><input value={person.email} onChange={e => setPerson({ ...person, email: e.target.value })} /></Field>
            <Field label="电话（导出授权后才写入）"><input type="tel" value={person.phone} onChange={e => setPerson({ ...person, phone: e.target.value })} /></Field>
            <Field label="学校"><input value={person.school} onChange={e => setPerson({ ...person, school: e.target.value })} /></Field>
            <Field label="学历/专业"><input value={person.degree} onChange={e => setPerson({ ...person, degree: e.target.value })} /></Field>
            <Field label="预计毕业时间"><input type="month" value={person.expectedGraduation} onChange={e => setPerson({ ...person, expectedGraduation: e.target.value })} /></Field>
            <Field label="求职意向"><input value={person.jobIntention} onChange={e => setPerson({ ...person, jobIntention: e.target.value })} /></Field>
          </div>
          <div className="row" style={{ marginTop: 4 }}>
            <button className="btn primary" onClick={savePerson}>保存</button>
            <button className="btn ghost" onClick={closePersonEdit}>取消</button>
          </div>
        </Modal>
      )}
      {showAdd && (
        <Modal title="手动新增事实（直接确认入库）" onClose={() => setShowAdd(false)}>
          <FactForm form={form} setForm={setForm} />
          <button className="btn primary" onClick={submitAdd} disabled={!form.title.trim() || !form.text.trim()}>保存并确认</button>
        </Modal>
      )}
      {editing && (
        <Modal title={`修改事实（修订 ${editing.revision} → ${editing.revision + 1}）`} onClose={() => setEditing(null)}>
          <div className="notice warn small">修改将产生新修订并回到「待确认」状态；已引用旧修订的简历版本不受影响。</div>
          <FactForm form={editForm} setForm={setEditForm} />
          <button className="btn primary" onClick={submitEdit}>保存新修订</button>
        </Modal>
      )}
      {historyOf && (
        <Modal title={`修订历史 · ${historyOf.title}`} onClose={() => setHistoryOf(null)}>
          {historyOf.history.map(h => (
            <div key={h.revision} className="history-line">
              rev {h.revision} · {h.changedAt.slice(0, 16).replace('T', ' ')} · {FACT_TYPE_LABEL[h.type]} · {h.title} · {h.org} · {h.dateRange}
              <div>{h.text}</div>
            </div>
          ))}
          <div className="history-line"><b>当前修订 {historyOf.revision}</b> · {historyOf.text}</div>
        </Modal>
      )}
    </div>
  )
}

function FactTextDiffView({ diff }: { diff: ReturnType<typeof diffFactText> }) {
  return (
    <div className="diff-block">
      {diff.added.map((text, i) => <div className="diff-after" key={`add-${i}`}><span className="diff-tag">新增</span>{text}</div>)}
      {diff.modified.map((item, i) => <div key={`mod-${i}`}>
        <div className="diff-before"><span className="diff-tag">修改前</span>{item.before}</div>
        <div className="diff-after"><span className="diff-tag">修改后</span>{item.after}</div>
      </div>)}
      {diff.removed.map((text, i) => <div className="diff-before" key={`del-${i}`}><span className="diff-tag">删除</span>{text}</div>)}
      {!diff.added.length && !diff.modified.length && !diff.removed.length && <div className="small muted">正文没有识别到句子级变化，请直接核对上方原文。</div>}
    </div>
  )
}

function UnassignedRow({ item, assist, onKeep, onDismiss }: { item: { text: string; reason: string }; assist?: ParseAssistItem; onKeep: (t: FactType) => void; onDismiss: () => void }) {
  const [type, setType] = useState<FactType>('OTHER')
  return (
    <div className="fact-item pending">
      <div className="row spread">
        <div className="small">{item.text}</div>
        <div className="row">
          <select value={type} style={{ width: 90 }} onChange={e => setType(e.target.value as FactType)}>
            {Object.entries(FACT_TYPE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <button className="btn primary sm" onClick={() => onKeep(type)}>保存为事实</button>
          <button className="btn sm ghost" onClick={onDismiss}>忽略</button>
        </div>
      </div>
      <div className="evidence">未归类原因：{item.reason}</div>
      {assist && (
        <div className="notice info small">
          <b>归类建议（仅建议，不自动入库）：</b>
          {assist.suggestedType ? <Badge tone="info">{FACT_TYPE_LABEL[assist.suggestedType]}</Badge> : <Badge tone="muted">无法判断</Badge>}
          {assist.reason && <span className="muted"> {assist.reason}</span>}
          {assist.suggestedType && <button className="btn sm" style={{ marginLeft: 8 }} onClick={() => setType(assist.suggestedType!)}>采用建议类型</button>}
          {assist.followUpQuestions.length > 0 && (
            <div style={{ marginTop: 4 }}>
              <b>经历追问（可不回答，保留缺失）：</b>
              <ul style={{ margin: '2px 0 0 18px' }}>{assist.followUpQuestions.map((q, i) => <li key={i}>{q}</li>)}</ul>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function FactForm({ form, setForm }: { form: typeof EMPTY_FORM; setForm: (f: typeof EMPTY_FORM) => void }) {
  return (
    <div>
      <div className="form-grid">
        <Field label="类型（不因目标字段改变）">
          <select value={form.type} onChange={e => setForm({ ...form, type: e.target.value as FactType })}>
            {Object.entries(FACT_TYPE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </Field>
        <Field label="标题"><input value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} /></Field>
        <Field label="机构/公司"><input value={form.org} onChange={e => setForm({ ...form, org: e.target.value })} /></Field>
        <Field label="时间范围"><input value={form.dateRange} onChange={e => setForm({ ...form, dateRange: e.target.value })} placeholder="2025.07–2025.09" /></Field>
      </div>
      <Field label="内容（只写真实发生的事，不编造数字与成果）">
        <textarea rows={3} value={form.text} onChange={e => setForm({ ...form, text: e.target.value })} />
      </Field>
    </div>
  )
}
