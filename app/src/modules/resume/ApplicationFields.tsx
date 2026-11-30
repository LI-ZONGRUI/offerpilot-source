// A3 网申填写字段：独立于 PDF 排版的结构化资料库 + 字段语义映射演示 + 对队友的 JSON 导出接口 v0.2。
import { useMemo, useState } from 'react'
import { useStore, useStorageMode } from '../../core/store'
import { FACT_TYPE_LABEL, type FormSpec } from '../../core/types'
import { mapFactsToForm } from '../../core/mapping'
import { buildFieldsExport } from '../../core/exportFields'
import { ExportBlockedError, stringifySanitizedExport } from '../../core/exportPrivacy'
import { declareNone, undeclareNone, setContactExportAuth } from '../../core/actions'
import { Badge, DemoTag, Field, Empty } from '../../components/ui'
import { FactBadge } from './MasterResume'
import { isActiveFact } from '../../core/dedup'

const FORM_PRESETS: { key: string; label: string; note: string; form: FormSpec }[] = [
  {
    key: 'standard', label: '标准表单（实习区＋项目区＋教育区）', note: '类型一一对应，多段经历不会串公司或日期',
    form: { sections: [
      { id: 'edu', label: '教育背景', accepts: ['ACADEMIC'] },
      { id: 'intern', label: '实习经历', accepts: ['INTERNSHIP'] },
      { id: 'proj', label: '项目经历', accepts: ['PROJECT'] },
    ] },
  },
  {
    key: 'work-with-type', label: '仅工作经历区（条目带类型下拉）', note: '实习可入，但类型下拉必须选「实习」',
    form: { sections: [
      { id: 'work', label: '工作经历', accepts: ['EMPLOYMENT'], hasEmploymentTypeOption: true },
      { id: 'edu', label: '教育背景', accepts: ['ACADEMIC'] },
    ] },
  },
  {
    key: 'intern-only', label: '仅实习区（核心陷阱）', note: '项目不会冒充实习，需你确认去向',
    form: { sections: [{ id: 'intern', label: '实习经历', accepts: ['INTERNSHIP'] }] },
  },
  {
    key: 'with-other', label: '实习＋工作＋其他经历区（无项目区）', note: '项目进入其他区，并保留类型标签',
    form: { sections: [
      { id: 'intern', label: '实习经历', accepts: ['INTERNSHIP'] },
      { id: 'work', label: '工作经历', accepts: ['EMPLOYMENT'] },
      { id: 'other', label: '其他经历', accepts: ['PROJECT', 'RESEARCH', 'COMPETITION', 'OTHER'] },
    ] },
  },
  {
    key: 'attachment', label: '仅简历附件上传', note: '必须使用该岗已确认的简历版本，不能用母版或草稿',
    form: { sections: [], attachmentOnly: true },
  },
  {
    key: 'required-work', label: '工作经历必填（用户无全职）', note: '不编造全职经历凑必填，会暂停询问你',
    form: { sections: [
      { id: 'work', label: '工作经历（必填）', accepts: ['EMPLOYMENT'], required: true },
      { id: 'intern', label: '实习经历', accepts: ['INTERNSHIP'] },
    ] },
  },
  {
    key: 'ambiguous', label: '模糊「相关经历」区', note: '含义有歧义时会暂停询问，未确认不写入',
    form: { sections: [{ id: 'related', label: '相关经历', accepts: [], ambiguous: true }] },
  },
]

export function ApplicationFields() {
  const s = useStore()
  const storageMode = useStorageMode()
  const [presetKey, setPresetKey] = useState('standard')
  const [demoExportAck, setDemoExportAck] = useState(false)
  const [dlMsg, setDlMsg] = useState('')
  const preset = FORM_PRESETS.find(p => p.key === presetKey)!
  const activeFacts = s.facts.filter(isActiveFact)
  const confirmed = activeFacts.filter(f => f.confirmationStatus === 'CONFIRMED')
  const result = useMemo(() => mapFactsToForm(activeFacts, preset.form), [s.facts, preset])

  // 个人模式排除演示项；演示模式保留虚构数据但必须显式确认，避免静默进入正式网申资料。
  const exportPayload = useMemo(() => buildFieldsExport(s, { excludeDemo: storageMode !== 'demo' }), [s, storageMode])
  const demoBlocked = storageMode === 'demo' && exportPayload.containsDemoData && !demoExportAck

  const download = () => {
    setDlMsg('')
    try {
      // 下载时再按当前授权做一次统一脱敏，避免撤销授权后仍导出旧 memo 中的联系方式。
      const text = stringifySanitizedExport(exportPayload, { contactAuthorized: !!s.exportContactAuthorized })
      const blob = new Blob([text], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = 'application-fields.json'
      a.click()
      URL.revokeObjectURL(url)
      setDlMsg(s.exportContactAuthorized
        ? '已导出。联系方式仅保留在个人联系字段；正文、来源摘要与证据中的联系方式已隐藏。'
        : '已导出。未授权联系方式，文件中不包含邮箱和电话。')
    } catch (e) {
      setDlMsg(e instanceof ExportBlockedError ? e.message : `导出失败：${(e as Error).message}`)
    }
  }

  const groups: { label: string; types: string[] }[] = [
    { label: '教育经历', types: ['ACADEMIC'] },
    { label: '工作及实习经历', types: ['EMPLOYMENT', 'INTERNSHIP'] },
    { label: '项目经历', types: ['PROJECT'] },
    { label: '科研与竞赛', types: ['RESEARCH', 'COMPETITION'] },
    { label: '技能及证书', types: ['SKILL'] },
    { label: '其他', types: ['OTHER'] },
  ]

  return (
    <div>
      <div className="notice info">
        结构化网申资料库<b>独立于 PDF 排版</b>：这里管理「填进哪个格子」的字段值与约束；简历快照管理「投的是哪份内容」（见定制简历）。
      </div>
      {exportPayload.containsDemoData && (
        <div className="notice warn small">
          <b>当前含虚构示例内容。</b>{storageMode === 'demo' ? '导出仅为体验，导出前须确认，虚构内容不得用于真实网申。' : '个人空间已自动排除示例内容。'}
        </div>
      )}
      <div className="grid cols-2">
        <div className="card">
          <div className="row spread">
            <h3>结构化字段库（仅已确认）</h3>
            <button className="btn primary sm" onClick={download} disabled={!confirmed.length || demoBlocked}>导出 JSON（网申资料）</button>
          </div>
          {dlMsg && <div className={`notice ${dlMsg.startsWith('已导出') ? 'info' : 'bad'} small`}>{dlMsg}</div>}
          {storageMode === 'demo' && exportPayload.containsDemoData && (
            <label className="small row" style={{ marginTop: 6, gap: 6 }}>
              <input type="checkbox" style={{ width: 'auto' }} checked={demoExportAck} onChange={e => setDemoExportAck(e.target.checked)} />
              我确认这些是虚构示例内容，仅用于体验，不用于真实网申
            </label>
          )}
          <div className="fact-item">
            <b className="small">基本个人信息</b>
            <div className="small muted">
              {s.person.name || '—'} · {s.person.email || '—'} · {s.person.school || '—'} · {s.person.degree || '—'}
              {s.person.isDemo && <> <DemoTag /></>}
            </div>
            <div className="small">预计毕业：{s.person.expectedGraduation || '—'} · 求职意向：{s.person.jobIntention || '—'}</div>
            <label className="small row" style={{ marginTop: 6, gap: 6 }}>
              <input type="checkbox" style={{ width: 'auto' }} checked={!!s.exportContactAuthorized} onChange={e => setContactExportAuth(e.target.checked)} />
              授权在导出中包含联系方式（邮箱/电话）。默认不导出；仅在目标表单确需时勾选。
            </label>
          </div>
          {groups.map(g => {
            const items = confirmed.filter(f => g.types.includes(f.type))
            if (!items.length) return null
            return (
              <div key={g.label} style={{ marginTop: 10 }}>
                <div className="small muted"><b>{g.label}</b></div>
                {items.map(f => (
                  <div key={f.id} className="map-line">
                    <FactBadge type={f.type} />
                    <span>{f.title}</span>
                    <span className="small muted">{f.org} · {f.dateRange || '时间未提供'} · 修订 {f.revision}</span>
                    <Badge tone="ok">已确认</Badge>
                    <span className="small muted" style={{ flexBasis: '100%' }}>来源：{f.evidenceRef}{f.confirmedAt ? ` · 确认于 ${f.confirmedAt.slice(0, 10)}` : ''}</span>
                  </div>
                ))}
              </div>
            )
          })}
          {!confirmed.length && <Empty text="暂无已确认事实，请先在主简历页确认。" />}
          <div className="small muted" style={{ marginTop: 8 }}>导出仅包含已确认资料；每项附带事实来源与确认状态。</div>
        </div>

        <div className="card">
          <div className="row spread">
            <h3>字段语义映射演示</h3>
            <Badge tone="muted">基础规则</Badge>
          </div>
          <Field label="模拟网申表单（合成场景，非真实网站）">
            <select value={presetKey} onChange={e => setPresetKey(e.target.value)}>
              {FORM_PRESETS.map(p => <option key={p.key} value={p.key}>{p.label}</option>)}
            </select>
          </Field>
          <div className="small muted">{preset.note}</div>

          <div className="section-title">映射结果</div>
          {result.mappings.length === 0 && <div className="small muted">无自动映射。</div>}
          {result.mappings.map(m => {
            const f = s.facts.find(x => x.id === m.sourceFactId)!
            const sec = preset.form.sections.find(x => x.id === m.targetSectionId)
            return (
              <div key={m.sourceFactId} className="map-line">
                <FactBadge type={m.sourceFactType} />
                <span>{f.title}</span>
                <span className="arrow">→</span>
                <span>{sec ? sec.label : '（不落任何区块）'}</span>
                {m.employmentType === 'INTERN' && <Badge tone="info">类型下拉=实习</Badge>}
                {m.decision === 'AUTO' && <Badge tone="ok">类型一致</Badge>}
                {m.decision === 'PENDING_USER' && <Badge tone="warn">需用户确认</Badge>}
                {m.decision === 'BLOCKED' && <Badge tone="bad">拦截</Badge>}
              </div>
            )
          })}

          {result.issues.length > 0 && (
            <>
              <div className="section-title">需用户决策（不冒充、不编造）</div>
              {result.issues.map((iss, i) => (
                <div key={i} className="notice warn small">
                  ⛔ {iss.message}
                  <div className="row" style={{ marginTop: 4 }}>
                    {iss.options.map(o => <button key={o} className="btn sm" onClick={() => alert(`已记录你的选择：「${o}」`)}>{o}</button>)}
                  </div>
                </div>
              ))}
            </>
          )}
          <div className="small muted" style={{ marginTop: 8 }}>这里只做本地映射预演，不会自动填写真实网站；实际填写需你本人操作。</div>
        </div>
      </div>

      <div className="card">
        <div className="row spread">
          <h3>字段供给状态（随导出提供）</h3>
          <Badge tone="muted">区分「尚未提供」与「明确没有」</Badge>
        </div>
        <p className="small muted">导出时可据此选择：跳过该字段、留空，或按你的声明填「无」。未提供 ≠ 没有，不替你编造。</p>
        {exportPayload.fieldStates.map(fs => (
          <div key={fs.category} className="map-line">
            <span>{fs.category}</span>
            {fs.availability === 'AVAILABLE' && <Badge tone="ok">可用</Badge>}
            {fs.availability === 'NOT_PROVIDED' && <Badge tone="warn">尚未提供</Badge>}
            {fs.availability === 'NONE_DECLARED' && <Badge tone="info">用户声明：无</Badge>}
            {fs.availability === 'FIELD_ABSENT' && <Badge tone="muted">表单无此字段</Badge>}
            {fs.availability !== 'AVAILABLE' && fs.types.map(t => (
              <button key={t} className="btn sm ghost" onClick={() => (s.noneDeclarations ?? []).includes(t) ? undeclareNone(t) : declareNone(t)}>
                {(s.noneDeclarations ?? []).includes(t) ? `撤销「无${FACT_TYPE_LABEL[t]}」声明` : `声明无${FACT_TYPE_LABEL[t]}经历`}
              </button>
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}