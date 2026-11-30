// 简历诊断：输入必须是 OfferPilot 已冻结 ResumeVersion，只读分析，不回写任何主档事实。
import type { FactType, Job, ResumeVersion } from './types'
import { analyzeJobMatch, resolveVersionFacts, type VersionFact } from './jobMatch'

export type AuditDimensionKey = 'quantify' | 'structure' | 'evidence' | 'relevance' | 'clarity'
export type AuditEvidenceLevel = 'STRONG' | 'QUANTIFY' | 'CAUTION' | 'UNSUPPORTED'

export interface AuditDimension {
  key: AuditDimensionKey
  label: string
  score: number
  weight: number
  note: string
}

export interface AuditEvidence {
  factId: string
  revision: number
  title: string
  org: string
  dateRange: string
  text: string
  reviewed: boolean
  level: AuditEvidenceLevel
  finding: string
  suggestions: string[]
}

export interface AuditStarPrompt {
  label: 'S' | 'T' | 'A' | 'R' | 'FAB'
  text: string
}

export interface ResumeAuditResult {
  resumeVersionId: string
  versionName: string
  jobId: string | null
  jobTitle: string | null
  company: string | null
  personName: string
  personSchool: string
  overall: number
  verdict: string
  dimensions: AuditDimension[]
  evidence: AuditEvidence[]
  counts: Record<AuditEvidenceLevel, number>
  starPrompts: AuditStarPrompt[]
  isDemo: boolean
  ruleLabel: '本地规则诊断 · 非模型'
  notes: string[]
}

const ACTION_RE = /(负责|主导|推动|设计|搭建|分析|优化|完成|协调|撰写|实现|验证|拆解|复盘|落地|清洗|建模|实验)/
const RESULT_RE = /(提升|增长|降低|节省|缩短|转化|覆盖|准确|效率|结果|产出|上线|落地|通过|达成|基线|样本)/
const CREDENTIAL_RE = /(证书|认证|熟练|精通|掌握|了解|雅思|托福|CET|GPA|成绩|分数|排名|一等奖|二等奖|三等奖|金奖|银奖|铜奖|优秀奖|冠军|亚军|季军)/i

function isExperienceType(type: FactType): boolean {
  return type === 'INTERNSHIP' || type === 'EMPLOYMENT' || type === 'PROJECT'
    || type === 'RESEARCH' || type === 'OTHER'
}

// 只把结果指标当作量化证据；年份、日期与语言分数不是项目量化成果。
function hasMeaningfulMetric(text: string): boolean {
  const stripped = text
    .replace(/20\d{2}\s*[.\-/年]\s*\d{1,2}\s*[月]?(?:\s*[–\-~至]\s*(?:20\d{2}\s*[.\-/年]\s*)?\d{1,2}\s*[月]?)?/g, ' ')
    .replace(/(?:19|20)\d{2}/g, ' ')
    .replace(/\b(?:19|20)\d{2}\b/g, ' ')
  return /\d/.test(stripped)
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n))
}

function pct(n: number): number {
  return Math.round(clamp(n, 0, 100))
}

function levelFromFact(f: VersionFact): AuditEvidenceLevel {
  const text = f.text.trim()
  if (f.type === 'ACADEMIC') {
    if (text.length >= 16 && (f.org || f.dateRange)) return 'STRONG'
    if (text.length >= 12) return 'CAUTION'
    return 'UNSUPPORTED'
  }
  if (f.type === 'SKILL') {
    if (text.length >= 8 && CREDENTIAL_RE.test(text)) return 'STRONG'
    return 'CAUTION'
  }
  if (f.type === 'COMPETITION') {
    if (text.length >= 10 && CREDENTIAL_RE.test(text)) return 'STRONG'
    return 'CAUTION'
  }
  const hasNumber = hasMeaningfulMetric(text)
  const hasAction = ACTION_RE.test(text)
  const hasResult = RESULT_RE.test(text)
  if (text.length < 12) return 'UNSUPPORTED'
  if (hasNumber && (hasAction || hasResult)) return 'STRONG'
  if (hasResult || (hasAction && text.length >= 28)) return 'QUANTIFY'
  return 'CAUTION'
}

function findingFor(level: AuditEvidenceLevel, type: FactType): string {
  if (type === 'ACADEMIC') {
    return level === 'STRONG'
      ? '学校、学位/课程与时间信息可核对；建议补充与目标岗位相关的课程或成绩口径。'
      : '教育条目信息偏少；补充学校、学位、就读时间与核心课程即可，不需要项目贡献或团队名。'
  }
  if (type === 'SKILL') {
    return level === 'STRONG'
      ? '技能/语言成绩已作为独立凭证记录；不需要补项目贡献、团队名或量化结果。'
      : '技能条目偏简略；补充熟练程度、证书或成绩即可。'
  }
  if (type === 'COMPETITION') {
    return level === 'STRONG'
      ? '奖项信息可核对；建议注明级别、年份与颁发机构。'
      : '奖项信息偏少；补充级别、年份与颁发机构，不需要项目贡献描述。'
  }
  if (level === 'STRONG') return '有行动或结果描述，并带有可核对数字；仍建议准备口径与样本来源。'
  if (level === 'QUANTIFY') return '有行动/结果语义，但缺少数字、基线或样本口径，说服力不足。'
  if (level === 'CAUTION') return '职责动词较多，个人贡献边界偏模糊；需要说明你独立做了什么。'
  return '信息量过低，难以支撑能力判断；建议补充或删除。'
}

function suggestionsFor(f: VersionFact, level: AuditEvidenceLevel, type: FactType): string[] {
  const out: string[] = []
  if (type === 'ACADEMIC') {
    if (!f.org) out.push('补充学校名称。')
    if (!f.dateRange) out.push('补充就读时间。')
    out.push(level === 'STRONG' ? '保留这条教育证据；可补充与目标岗位相关的核心课程或成绩。' : '补充学位、核心课程或成绩口径，不需要写项目贡献或团队名。')
    return out
  }
  if (type === 'SKILL') {
    out.push(level === 'STRONG' ? '保留这条技能/语言证据；面试前准备好可验证的证书或成绩。' : '补充熟练程度、证书或成绩，不需要项目贡献或团队名。')
    return out
  }
  if (type === 'COMPETITION') {
    out.push('补充奖项级别、年份与颁发机构；不需要写项目贡献或个人职责。')
    return out
  }
  if (level === 'STRONG') out.push('保留这条证据；面试前把数字口径、样本和验证方式写进备注。')
  if (level === 'QUANTIFY') out.push('补充基线、样本、周期和结果；没有数据时写 [待补充] 并说明获取方式。')
  if (level === 'CAUTION') out.push('把“参与/协助”改成可验证的独立动作与决策，避免夸大。')
  if (level === 'UNSUPPORTED') out.push('压缩或删除低信息量条目；如保留，补一条可验证结果。')
  if (!f.org) out.push(type === 'PROJECT' ? '补充项目归属（个人/课程/团队项目），便于面试官核对背景。' : '补充机构/团队名称，避免面试官无法核对背景。')
  if (!f.dateRange) out.push('补充时间范围，方便判断经历的时效性。')
  return out
}

function dimensionNote(key: AuditDimensionKey, score: number, hasJob: boolean): string {
  if (key === 'quantify') return score >= 60 ? '数字证据达到可追问水平。' : '数字/口径偏少，优先补结果指标。'
  if (key === 'structure') return score >= 70 ? '基本信息与时间线较完整。' : '机构、时间或正文有缺项。'
  if (key === 'evidence') return score >= 60 ? '正文信息密度可用。' : '单条经历偏短，动作与结果不充分。'
  if (key === 'relevance') return hasJob ? (score >= 50 ? '与当前岗位有可核对交集。' : '与岗位关键词交集不足。') : '母版未绑定岗位，相关性未评估。'
  return score >= 60 ? '表达包含行动与结果线索。' : '表达偏罗列，STAR 结构不明显。'
}

export function auditResume(version: ResumeVersion, job?: Job | null): ResumeAuditResult {
  const facts = resolveVersionFacts(version)
  const hasJob = !!job
  const experienceFacts = facts.filter(f => isExperienceType(f.type))
  const quantified = experienceFacts.filter(f => hasMeaningfulMetric(f.text)).length
  const structurePoints = facts.reduce((sum, f) => {
    return sum + (f.title ? 1 : 0) + (f.org ? 1 : 0) + (f.dateRange ? 1 : 0) + (f.text.length >= 16 ? 1 : 0)
  }, 0)
  const structured = facts.filter(f => ACTION_RE.test(f.text) || RESULT_RE.test(f.text)).length
  const avgLength = facts.length ? facts.reduce((sum, f) => sum + f.text.length, 0) / facts.length : 0

  let relevanceScore = 55
  let relevanceNote = '母版未绑定岗位，相关性未评估。'
  if (job) {
    const match = analyzeJobMatch(job, version)
    const total = match.requirements.length
    if (total) {
      relevanceScore = pct(((match.supported.length + match.partial.length * 0.5) / total) * 100)
      relevanceNote = dimensionNote('relevance', relevanceScore, true)
    } else {
      relevanceScore = 45
      relevanceNote = 'JD 规则解析不足，相关性只能交人工判断。'
    }
  }

  const dimensions: AuditDimension[] = [
    {
      key: 'quantify',
      label: '量化成果',
      score: experienceFacts.length ? pct(20 + (quantified / experienceFacts.length) * 80) : 0,
      weight: 0.3,
      note: '',
    },
    {
      key: 'structure',
      label: '结构完整',
      score: facts.length ? pct((structurePoints / (facts.length * 4)) * 100) : 0,
      weight: 0.15,
      note: '',
    },
    {
      key: 'evidence',
      label: '证据密度',
      score: facts.length ? pct((avgLength / 60) * 100) : 0,
      weight: 0.2,
      note: '',
    },
    { key: 'relevance', label: '岗位相关', score: relevanceScore, weight: 0.2, note: relevanceNote },
    {
      key: 'clarity',
      label: '表达清晰',
      score: facts.length ? pct(20 + (structured / facts.length) * 80) : 0,
      weight: 0.15,
      note: '',
    },
  ]
  for (const d of dimensions) {
    if (!d.note) d.note = dimensionNote(d.key, d.score, hasJob)
  }

  const overall = facts.length
    ? pct(dimensions.reduce((sum, d) => sum + d.score * d.weight, 0))
    : 0
  const weakest = [...dimensions].sort((a, b) => a.score - b.score)[0]
  const verdict = facts.length
    ? `当前最薄弱的是「${weakest.label}」（${weakest.score} 分）。它通常比继续堆更多形容词更值得先改。`
    : '这个版本没有可诊断的事实快照，无法给出有效结论。'

  const evidence: AuditEvidence[] = facts.map(f => {
    const level = levelFromFact(f)
    return {
      factId: f.factId,
      revision: f.revision,
      title: f.title,
      org: f.org,
      dateRange: f.dateRange,
      text: f.text,
      reviewed: f.reviewed,
      level,
      finding: findingFor(level, f.type),
      suggestions: suggestionsFor(f, level, f.type),
    }
  })
  const severity: Record<AuditEvidenceLevel, number> = { UNSUPPORTED: 0, CAUTION: 1, QUANTIFY: 2, STRONG: 3 }
  evidence.sort((a, b) => severity[a.level] - severity[b.level] || a.title.localeCompare(b.title))

  const counts: Record<AuditEvidenceLevel, number> = { STRONG: 0, QUANTIFY: 0, CAUTION: 0, UNSUPPORTED: 0 }
  for (const e of evidence) counts[e.level] += 1
  const primary = facts[0]
  const relation = job ? job.title : '目标岗位'
  const starPrompts: AuditStarPrompt[] = [
    { label: 'S', text: primary ? `「${primary.title}」发生在什么业务/课程/团队背景下？` : '这段经历发生的背景是什么？' },
    { label: 'T', text: '你个人要对什么结果负责？哪些是团队目标、哪些是你的目标？' },
    { label: 'A', text: '你独立做了哪些分析、决策、协调或实现？请按时间顺序说。' },
    { label: 'R', text: '基线、样本、口径、结果分别是什么？没有数据请标 [待补充]。' },
    { label: 'FAB', text: `这项能力如何对应「${relation}」的要求？请把特征翻译成岗位价值。` },
  ]

  const notes = [
    '诊断只读，不会修改 ProfileFact、ResumeVersion 或 Application。',
    '评分是本地规则估读，不是真实 AI 结论，也不等同企业筛选结果。',
  ]
  if (!version.personSnapshot) notes.push('该版本缺少 personSnapshot，头部信息只能取自当前主档或留空。')
  if (!hasJob) notes.push('要评估岗位相关性，请从岗位匹配或定制简历入口选择已绑定岗位的版本。')

  return {
    resumeVersionId: version.id,
    versionName: version.name,
    jobId: version.jobId,
    jobTitle: job?.title ?? null,
    company: job?.company ?? null,
    personName: version.personSnapshot?.name ?? '',
    personSchool: version.personSnapshot?.school ?? '',
    overall: facts.length ? overall : 0,
    verdict,
    dimensions,
    evidence,
    counts,
    starPrompts,
    isDemo: version.isDemo === true,
    ruleLabel: '本地规则诊断 · 非模型',
    notes,
  }
}

export function auditLevelLabel(level: AuditEvidenceLevel): string {
  if (level === 'STRONG') return '强证据'
  if (level === 'QUANTIFY') return '待量化'
  if (level === 'CAUTION') return '贡献模糊'
  return '信息不足'
}