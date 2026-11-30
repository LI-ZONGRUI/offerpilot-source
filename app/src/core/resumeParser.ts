// 简历文本解析器 v3：章节（含混合章节）识别＋经历类型推断＋软换行合并＋个人信息线索。
// 本地规则，非模型。输出候选事实（PENDING）与未归类原文，绝不静默丢弃或把未知内容强行归为教育。
import type { FactType } from './types'

export interface ParsedCandidate {
  type: FactType
  title: string
  org: string
  dateRange: string
  text: string
  evidenceRef: string
}

export interface PersonHints {
  name: string
  email: string
  phone: string
  school: string
  degree: string
  expectedGraduation: string
  jobIntention: string
  languages: string[]
  links: string[]
}

export interface ParseOutput {
  candidates: ParsedCandidate[]
  unassigned: { text: string; reason: string }[]
  personHints: PersonHints
}

interface SectionInfo {
  types: FactType[]
  mixed: boolean
  label: string
}

const SECTION_RULES: { re: RegExp; type: FactType }[] = [
  { re: /教育|学历|education|academic/i, type: 'ACADEMIC' },
  { re: /实习|internship/i, type: 'INTERNSHIP' },
  { re: /工作|全职|employment|work\s*experience/i, type: 'EMPLOYMENT' },
  { re: /项目|projects?/i, type: 'PROJECT' },
  { re: /科研|研究|学术|research/i, type: 'RESEARCH' },
  { re: /竞赛|比赛|获奖|奖项|荣誉|awards?|honors?|competitions?/i, type: 'COMPETITION' },
  { re: /技能|证书|skills?|certificates?/i, type: 'SKILL' },
  { re: /个人信息|基本信息|personal\s*info/i, type: 'OTHER' },
]

const CATEGORY_ONLY = /^(课程项目|个人项目|团队项目|科研项目|毕业设计|本科毕业设计|硕士毕业设计|独立开发|全栈开发|course\s*project|personal\s*project)$/i
// 章节标题必须以章节词开头；“智能客服系统（个人项目）”“校园项目”等条目只是以“项目”结尾，不能当标题。
const HEADING_START = /^(教育|学历|实习|工作|项目|核心项目|主要项目|项目实践|实践项目|科研|研究|竞赛|比赛|获奖|奖项|荣誉|技能|证书|个人信息|基本信息|education|academic|internship|work|employment|projects?|research|awards?|honors?|skills?|certificates?|personal\s*info)/i
const DATE_RANGE = /(\d{4}[./年-]\d{1,2}月?|\d{4}|[A-Z][a-z]{2}\s+\d{4})\s*[–—~\-至到]\s*(\d{4}[./年-]\d{1,2}月?|\d{4}|至今|现在|今|Present|Now|[A-Z][a-z]{2}\s+\d{4})/
const SINGLE_DATE = /\d{4}[./年-]\d{1,2}月?/
const BULLET = /^[•·▪◦\-*–—]\s*/
const SENTENCE_END = /[。！？.!?]$/
const CONTINUATION_PREFIX = /^(技术栈|技术栈|核心课程|主修课程|课程|工具|方法|项目链接|链接|成果|职责|工作内容)\s*[:：]/i
const URL_RE = /https?:\/\/[^\s，。；;、）)】]+/gi
const ROLE_RE = /(实习|工程师|开发|算法|研究员|研究|助理|经理|设计师|分析师|科学家|顾问|主管|负责人|intern|engineer|developer|scientist|analyst|manager|designer)/i
const ORG_RE = /(公司|集团|银行|医院|学校|大学|学院|研究所|研究院|实验室|中心|事业部|团队|协会|委员会|university|college|institute|company|inc\.?|ltd\.?|corp\.?)/i
// 这些是条目内部的小标题或类别，不是新经历。
const SUBLABEL_RE = /^(核心课程|主修课程|专业课程|语言成绩|语言能力|技能证书|项目描述|项目职责|技术栈|毕业设计|毕业论文|科研项目|项目经历|全栈开发|独立开发)/i
const DEGREE_RE = /(本科|硕士|博士|学士|研究生|MBA|MSc|BSc|BA|MA|PhD|GPA|绩点|均分)/i

function detectSection(line: string): SectionInfo | null {
  const trimmed = line.trim().replace(BULLET, '').trim()
  if (!trimmed || /[|｜]/.test(trimmed) || DATE_RANGE.test(trimmed)) return null
  if (/[。！？，；,.!?;]/.test(trimmed)) return null
  const clean = trimmed.replace(/[【】[\]（）()：:、\s]/g, '')
  if (clean.length < 2 || clean.length > 18) return null
  if (CATEGORY_ONLY.test(clean) || CATEGORY_ONLY.test(clean.replace(/（[^）]*）|\([^)]*\)/g, ''))) return null
  if (!HEADING_START.test(clean)) return null
  const types = new Set<FactType>()
  for (const rule of SECTION_RULES) if (rule.re.test(clean)) types.add(rule.type)
  if (!types.size) return null
  const headingEnd = /(经历|经验|背景|项目|获奖|奖项|荣誉|技能|证书|信息|情况|education|experience|projects?|skills?|awards?|honors?|research|info)$/i
  if (!headingEnd.test(clean)) return null
  return { types: [...types], mixed: types.size > 1, label: trimmed }
}

function detectInlineSection(line: string): { section: SectionInfo; remainder: string } | null {
  const match = line.trim().match(/^([^：:]{2,24})[：:]\s*(.+)$/)
  if (!match) return null
  const section = detectSection(match[1])
  return section ? { section, remainder: match[2].trim() } : null
}

function inferType(section: SectionInfo, header: string, body: string, org: string): FactType {
  if (!section.mixed) {
    const base = section.types[0]
    if (base === 'PROJECT' && /(毕业设计|科研|研究|论文|thesis|research)/i.test(`${header} ${org}`)) return 'RESEARCH'
    return base
  }
  const headerText = `${header} ${org}`
  const signals: { type: FactType; re: RegExp }[] = [
    { type: 'INTERNSHIP', re: /(实习|intern)/i },
    { type: 'RESEARCH', re: /(科研|研究|论文|毕业设计|课题|实验室|research|thesis)/i },
    { type: 'PROJECT', re: /(项目|系统|平台|应用|agent|app|小程序|网站|project)/i },
    { type: 'COMPETITION', re: /(奖|竞赛|比赛|award|competition)/i },
    { type: 'EMPLOYMENT', re: /(公司|集团|有限公司|全职|employment)/i },
    { type: 'ACADEMIC', re: /(大学|学院|学校|本科|硕士|博士|学士|gpa|成绩|university|college|degree)/i },
  ]
  for (const s of signals) if (s.re.test(headerText)) return s.type
  for (const s of signals) if (section.types.includes(s.type) && s.re.test(body)) return s.type
  return 'OTHER'
}

function joinWrapped(prev: string, next: string): string {
  if (!prev) return next
  if (!next) return prev
  // URL 与相邻文本之间必须留白，不能粘成不可点击或不可读的一串。
  if (/^https?:\/\//i.test(next) || /https?:\/\/\S*$/i.test(prev)) return `${prev} ${next}`
  if (/[A-Za-z]-$/.test(prev) && /^[a-z]/.test(next)) return `${prev.slice(0, -1)}${next}`
  if (/[\u3400-\u9fff]$/.test(prev) || /^[\u3400-\u9fff]/.test(next)) return `${prev}${next}`
  if (/[A-Za-z0-9]$/.test(prev) && /^[A-Za-z0-9]/.test(next)) {
    // PDF 文本被列宽截断时可能只留下一个很短的英文尾片；其余情况按单词边界补空格。
    if (next.length <= 3 && /[A-Za-z]$/.test(prev)) return `${prev}${next}`
    return `${prev} ${next}`
  }
  if (/[，,；;：:]$/.test(prev)) return `${prev}${next}`
  return `${prev} ${next}`
}

function appendBodyLine(lines: string[], raw: string) {
  const clean = raw.replace(BULLET, '').trim()
  if (!clean) return
  if (!lines.length) { lines.push(clean); return }
  // 链接、技术栈是独立信息块，不能与上一句中文正文直接拼接。
  if (BULLET.test(raw) || /https?:\/\//i.test(clean) || /^(技术栈|项目链接|链接)\s*[:：]/i.test(clean)) {
    lines.push(clean)
    return
  }
  lines[lines.length - 1] = joinWrapped(lines[lines.length - 1], clean)
}

function isCategory(text: string): boolean {
  return CATEGORY_ONLY.test(text.replace(/（[^）]*）|\([^)]*\)/g, '').trim())
}

function splitHeader(line: string, section: SectionInfo): {
  title: string
  org: string
  dateRange: string
  bodyLines: string[]
  urls: string[]
} {
  const urls = [...new Set(line.match(URL_RE) ?? [])]
  const dateM = line.match(DATE_RANGE)
  const dateRange = dateM ? dateM[0] : (line.match(SINGLE_DATE)?.[0] ?? '')
  let rest = line.replace(BULLET, '').trim()
  if (dateRange) rest = rest.replace(dateRange, ' ').trim()
  rest = rest.replace(URL_RE, ' ').replace(/\s+/g, ' ').trim()

  const bodyLines: string[] = []
  let title = ''
  let org = ''

  if (section.types.length === 1 && section.types[0] === 'COMPETITION') {
    const first = rest.split(/\s*[·•]\s*/)[0] ?? rest
    title = first.trim()
    const remainder = rest.slice(first.length).replace(/^\s*[·•]\s*/, '').trim()
    if (remainder) bodyLines.push(remainder)
    if (urls.length) bodyLines.push(`项目链接：${urls.join(' ')}`)
    return { title: title || '获奖与荣誉', org: '', dateRange, bodyLines, urls }
  }

  const parts = rest.split(/[|｜·•\t]+/).map(x => x.trim()).filter(Boolean)
  const compactParts = !parts || parts.length < 2
    ? rest.split(/[，,]/).map(x => x.trim()).filter(Boolean)
    : []

  if (compactParts.length >= 2 && compactParts.length <= 4 && !/[。！？.!?；;]/.test(rest)) {
    title = compactParts[0]
    const academicOrg = section.types.length === 1 && section.types[0] === 'ACADEMIC'
      && ORG_RE.test(title) && DEGREE_RE.test(compactParts[1] ?? '')
    const orgPart = academicOrg ? title : compactParts.slice(1).find(p => ORG_RE.test(p) || isCategory(p))
    if (academicOrg) title = compactParts[1]
    if (orgPart) org = orgPart
    const leftover = compactParts.filter(p => p !== title && p !== org)
    if (leftover.length) bodyLines.push(leftover.join('，'))
  } else if (parts.length >= 2) {
    const orgPart = parts.find(p => ORG_RE.test(p) && !/^(独立开发|全栈开发|课程项目|个人项目|团队项目)$/.test(p))
    const rolePart = parts.find(p => ROLE_RE.test(p) && p !== orgPart)
    if (orgPart && rolePart) {
      org = orgPart
      title = rolePart
    } else if (orgPart) {
      org = orgPart
      const restParts = parts.filter(p => p !== orgPart)
      if (restParts.length >= 2 && isCategory(restParts[0])) title = restParts[1]
      else title = restParts[0] ?? orgPart
    } else if (rolePart && parts.some(isCategory)) {
      title = parts.find(p => p !== rolePart && !isCategory(p)) ?? rolePart
      org = rolePart
    } else if (isCategory(parts[0]) && parts[1]) {
      org = parts[0]
      title = parts[1]
    } else {
      title = parts[0]
      if (parts[1] && isCategory(parts[1])) org = parts[1]
    }
    const leftover = parts.filter(p => p !== title && p !== org)
    if (leftover.length) bodyLines.push(leftover.join(' · '))
  } else {
    const orgM = rest.match(/(\S*(?:公司|集团|银行|医院|大学|学院|学校|研究所|研究院|实验室|中心|事业部|社团|协会|university|college|institute|company|inc\.?|ltd\.?)\S*)/i)
    if (orgM && orgM[1] !== rest) {
      org = orgM[1]
      title = rest.replace(orgM[1], ' ').trim()
    } else {
      title = rest
    }
  }

  const scoreRe = /(?:平均成绩|均分|GPA|绩点)\s*[:：]?\s*[\d.]+(?:\s*\/\s*\d+)?/i
  const score = title.match(scoreRe)?.[0]
  if (score) {
    bodyLines.unshift(score.trim())
    title = title.replace(scoreRe, ' ').trim()
  }

  title = title.replace(/^[|｜·•\s]+|[|｜·•\s]+$/g, '').trim()
  if (title.length > 100) title = title.slice(0, 100)
  if (urls.length) bodyLines.push(`项目链接：${urls.join(' ')}`)

  return {
    title: title || rest.slice(0, 60) || '未命名经历',
    org: org.replace(/^[|｜·•\s]+|[|｜·•\s]+$/g, '').trim(),
    dateRange,
    bodyLines,
    urls,
  }
}

function looksLikeEntryStart(line: string, hasCurrent: boolean, currentBodyLen: number, currentTitle: string, repeatedShort: boolean): boolean {
  if (!hasCurrent) return true
  if (repeatedShort) return false
  if (CONTINUATION_PREFIX.test(line)) return false
  if (/^[一二三四五六七八九十\d]+[、.．]\s*/.test(line.replace(BULLET, ''))) return false
  if (BULLET.test(line)) return false
  if (/[|｜]/.test(line)) return true
  if (DATE_RANGE.test(line)) return true
  const stripped = line.replace(BULLET, '').trim()
  // 单独一行的项目链接属于当前条目正文，不能当成新经历标题。
  if (/^https?:\/\//i.test(stripped)) return false
  // 刚识别到标题/单位、还没有正文时，学位、职位、方向等短行是同一个条目的头部，不能另起一条。
  if (currentBodyLen === 0) {
    if (ORG_RE.test(stripped) && ROLE_RE.test(stripped) && stripped.length > 12) return true
    return false
  }
  if (stripped === currentTitle) return false
  if (SUBLABEL_RE.test(stripped) && stripped.length <= 20) return false
  if (DEGREE_RE.test(stripped) && stripped.length <= 24 && !/\d{4}/.test(stripped)) return false
  if (stripped.length <= 12 && !(ORG_RE.test(stripped) && stripped.length >= 6)) return false
  if (stripped.length <= 40 && !SENTENCE_END.test(stripped) && !/[,，;；、]/.test(stripped)) return true
  return false
}

function extractLinks(text: string): string[] {
  return [...new Set(text.match(URL_RE) ?? [])]
}

function extractLanguages(text: string): string[] {
  const found = text.match(/(?:雅思|IELTS)\s*[:：]?\s*[\d.]+(?:\s*分)?|(?:托福|TOEFL)\s*[:：]?\s*\d+(?:\s*分)?|(?:英语)?(?:四|六)级\s*[:：]?\s*\d*|CET[-\s]?[46]\s*[:：]?\s*\d*/gi) ?? []
  return [...new Set(found.map(s => s.replace(/\s+/g, ' ').trim()).filter(Boolean))]
}

function extractJobIntention(text: string): string {
  const explicit = text.match(/(?:求职意向|目标岗位|意向岗位)\s*[:：]\s*([^\n·|｜]+)/)
  if (explicit?.[1]) return explicit[1].trim().slice(0, 60)
  for (const raw of text.split(/\r?\n/)) {
    if (raw.includes('@') || /https?:\/\//i.test(raw) || /1[3-9]\d{9}/.test(raw)) {
      for (const part of raw.split(/[·•|｜]/)) {
        const s = part.trim()
        if (!s || /@|https?:\/\/|1[3-9]\d{9}/.test(s)) continue
        if (/(现居|所在地|居住|电话|邮箱)/.test(s)) continue
        if (/雅思|托福|IELTS|TOEFL|CET|四六级/i.test(s)) continue
        if (s.length >= 2 && s.length <= 30 && /(应用|算法|开发|产品|运营|分析|设计|工程师|研究|数据|AI|Agent|金融|咨询|市场|人力|方向)/i.test(s)) return s
      }
    }
  }
  return ''
}

function extractName(text: string): string {
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    if (detectSection(line)) break
    const plain = line.replace(/[（(](?:虚构|示例|测试)[）)]/g, '').trim()
    if (/^[\u3400-\u9fff·]{2,8}$/.test(plain) && !/简历|个人|求职|教育|经历/.test(plain)) return plain
    if (/^[A-Za-z][A-Za-z .'-]{2,40}$/.test(plain) && plain.split(/\s+/).length <= 4) return plain
    break
  }
  return ''
}

function expectedGraduationOf(candidates: ParsedCandidate[]): string {
  const endings: string[] = []
  for (const c of candidates) {
    if (c.type !== 'ACADEMIC' || !c.dateRange) continue
    const m = c.dateRange.match(/(\d{4})[./年-](\d{1,2})/)
    const range = c.dateRange.split(/[–—~\-至到]/).map(x => x.trim())
    const end = range[range.length - 1] ?? ''
    const em = end.match(/(\d{4})[./年-](\d{1,2})/)
    if (em) endings.push(`${em[1]}-${em[2].padStart(2, '0')}`)
    else if (m) endings.push(`${m[1]}-${m[2].padStart(2, '0')}`)
  }
  return endings.sort().at(-1) ?? ''
}

export function parseResumeTextV2(text: string): ParseOutput {
  const candidates: ParsedCandidate[] = []
  const unassigned: { text: string; reason: string }[] = []
  let section: SectionInfo | null = null
  let current: {
    section: SectionInfo
    type: FactType
    title: string
    org: string
    dateRange: string
    header: string
    lines: string[]
    evidence: string[]
  } | null = null

  const flush = () => {
    if (!current) return
    const body = current.lines.join('\n').trim()
    const type = current.section.mixed && current.type === 'OTHER'
      ? inferType(current.section, current.header, body, current.org)
      : current.type
    candidates.push({
      type,
      title: current.title,
      org: current.org,
      dateRange: current.dateRange,
      text: body || current.title,
      evidenceRef: `解析原文：「${current.evidence.join(' ⏎ ')}」`,
    })
    current = null
  }

  const lineFreq = new Map<string, number>()
  for (const raw of text.split(/\r?\n/)) {
    const t = raw.trim()
    if (t) lineFreq.set(t, (lineFreq.get(t) ?? 0) + 1)
  }
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    const detected = detectSection(line)
    const inline = detectInlineSection(line)
    if (detected || inline) {
      flush()
      section = inline?.section ?? detected!
      if (inline) {
        const h = splitHeader(inline.remainder, section)
        current = {
          section,
          type: inferType(section, `${h.title} ${h.org} ${inline.remainder}`, '', h.org),
          title: h.title,
          org: h.org,
          dateRange: h.dateRange,
          header: `${h.title} ${h.org} ${inline.remainder}`,
          lines: [...h.bodyLines],
          evidence: [line],
        }
      }
      continue
    }
    if (!section) {
      unassigned.push({ text: line, reason: '位于任何章节标题之前，请人工归类或采用个人信息建议' })
      continue
    }
    const researchStart = section.types.length === 1 && section.types[0] === 'ACADEMIC'
      && !!current
      && /(毕业设计|毕业论文|论文)/.test(line) && line.length <= 20 && !DATE_RANGE.test(line)
    const repeatedShort = (lineFreq.get(line) ?? 0) > 1 && line.length <= 24
    const dateOnly = line.replace(BULLET, '').trim().match(new RegExp(`^(?:${DATE_RANGE.source})$`))?.[0]
    if (dateOnly && current && current.lines.length === 0 && !current.dateRange) {
      current.dateRange = dateOnly
      current.evidence.push(line)
      continue
    }
    if (researchStart) {
      const priorOrg: string = current?.org ?? ''
      flush()
      const h = splitHeader(line, section)
      const headerText = `${h.title} ${h.org} ${line}`
      current = { section, type: 'RESEARCH', title: h.title, org: h.org || priorOrg, dateRange: h.dateRange, header: headerText, lines: [...h.bodyLines], evidence: [line] }
      continue
    }
    if (!current || looksLikeEntryStart(line, !!current, current.lines.length, current.title, repeatedShort)) {
      flush()
      const h = splitHeader(line, section)
      const headerText = `${h.title} ${h.org} ${line}`
      current = {
        section,
        type: inferType(section, headerText, '', h.org),
        title: h.title,
        org: h.org,
        dateRange: h.dateRange,
        header: headerText,
        lines: [...h.bodyLines],
        evidence: [line],
      }
    } else {
      // PDF 常把条目标题再重复一行；标题已在 title 字段，不能塞回正文造成重复。
      if (line.replace(BULLET, '').trim() === current.title.trim()) {
        current.evidence.push(line)
        continue
      }
      appendBodyLine(current.lines, line)
      current.evidence.push(line)
      if (!current.dateRange) {
        const d = line.match(DATE_RANGE)
        if (d) current.dateRange = d[0]
      }
    }
  }
  flush()

  const languages = extractLanguages(text)
  if (languages.length && !candidates.some(c => c.type === 'SKILL' && languages.every(l => c.text.includes(l)))) {
    const headerLine = text.split(/\r?\n/).find(l => languages.some(x => l.includes(x))) ?? languages.join('；')
    candidates.push({
      type: 'SKILL',
      title: '语言成绩',
      org: '',
      dateRange: '',
      text: languages.join('；'),
      evidenceRef: `解析原文：「${headerLine.trim()}」`,
    })
  }

  const academic = candidates.filter(c => c.type === 'ACADEMIC')
  const school = academic.find(c => c.org)?.org ?? ''
  const degree = academic.find(c => c.title)?.title ?? ''
  const personHints: PersonHints = {
    name: extractName(text),
    email: text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0] ?? '',
    phone: text.match(/(?:\+?86[-\s]?)?1[3-9]\d{9}/)?.[0] ?? '',
    school,
    degree,
    expectedGraduation: expectedGraduationOf(candidates),
    jobIntention: extractJobIntention(text),
    languages,
    links: extractLinks(text),
  }

  return { candidates, unassigned, personHints }
}
