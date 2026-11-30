import type { FrozenFact, PersonBasic, FactType, ReviewedEntry } from '../core/types'

const SECTION_ORDER: { type: FactType; zh: string; en: string }[] = [
  { type: 'ACADEMIC', zh: '教育背景', en: 'Education' },
  { type: 'INTERNSHIP', zh: '实习经历', en: 'Internship Experience' },
  { type: 'EMPLOYMENT', zh: '工作经历', en: 'Work Experience' },
  { type: 'PROJECT', zh: '项目经历', en: 'Projects' },
  { type: 'RESEARCH', zh: '科研经历', en: 'Research' },
  { type: 'COMPETITION', zh: '竞赛获奖', en: 'Awards' },
  { type: 'SKILL', zh: '技能证书', en: 'Skills' },
  { type: 'OTHER', zh: '其他', en: 'Other' },
]

// 单栏模板：渲染冻结快照＋审核后的表达（若有），不读取事实库最新值（快照不可变）。
export function ResumePaper({ snapshot, person, lang, reviewed }: { snapshot: FrozenFact[]; person: PersonBasic; lang: 'zh' | 'en'; reviewed?: ReviewedEntry[] }) {
  const textOf = (f: FrozenFact) => {
    const r = reviewed?.find(x => x.factId === f.factId && x.decision !== 'REJECTED')
    return r ? r.finalText : f.text
  }
  return (
    <div className="resume-paper">
      <h2>{person.name || '（姓名）'}</h2>
      <div className="muted small">
        {[person.school, person.degree, person.email, person.phone].filter(Boolean).join(' · ')}
        {person.expectedGraduation && ` · ${lang === 'zh' ? '预计毕业' : 'Expected graduation'} ${person.expectedGraduation}`}
      </div>
      {SECTION_ORDER.map(sec => {
        const items = snapshot.filter(f => f.type === sec.type)
        if (!items.length) return null
        return (
          <div className="rp-sec" key={sec.type}>
            <h4>{lang === 'zh' ? sec.zh : sec.en}</h4>
            {items.map(f => (
              <div className="rp-item" key={`${f.factId}-${f.revision}`}>
                <div className="rp-head">
                  <b>{f.title}</b>
                  <span className="muted">{f.dateRange}</span>
                </div>
                {f.org && <div className="rp-org small">{f.org}</div>}
                <div style={{ whiteSpace: 'pre-wrap' }}>{textOf(f)}</div>
              </div>
            ))}
          </div>
        )
      })}
      {lang === 'en' && <div className="small muted" style={{ marginTop: 10 }}>Note: section headings are in English; entry content keeps the original confirmed language (no machine translation).</div>}
    </div>
  )
}