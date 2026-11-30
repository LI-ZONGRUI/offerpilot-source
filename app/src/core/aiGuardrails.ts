// 阶段03：模型输出程序护栏＋输入脱敏。服务端强制执行，前端复核。
// 注意：程序校验只能拦截结构性违规与明显无依据新增，不能证明自然语言内容完全真实；最终须用户审核。
import type { FactType, EventType } from './types'
import type { ModelFactInput, ModelSuggestion, NoticeExtraction, ParseAssistItem, InterviewEvaluation, InterviewNextQuestion } from './aiTypes'

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g
const PHONE_RE = /(?:\+?\d{1,3}[-\s]?)?(?:1[3-9]\d{9}|\d{3,4}[-\s]?\d{7,8})/g
const ID_RE = /\b\d{17}[\dXx]\b/g

// 最小必要脱敏：去掉邮箱/电话/证件号；只保留授权字段，不发送历史与证据。
export function sanitizeText(text: string): string {
  return text.replace(EMAIL_RE, '[邮箱已脱敏]').replace(ID_RE, '[证件号已脱敏]').replace(PHONE_RE, '[电话已脱敏]')
}

export function sanitizeFacts(facts: ModelFactInput[]): ModelFactInput[] {
  return facts.map(f => ({
    factId: f.factId, revision: f.revision, type: f.type,
    title: sanitizeText(f.title), org: sanitizeText(f.org), dateRange: f.dateRange,
    text: sanitizeText(f.text),
  }))
}

const NUM_RE = /\d+(?:\.\d+)?%?/g
const CN_QTY_RE = /[零一二三四五六七八九十百千万亿两]+(?:成|倍|万元|亿元|万|亿|个|次|人|份|项|家|条|年|月|天|小时|分钟|元|公里|米|岁)/g
// 提取完整机构名再比对，避免用「公司」等通用词做子串包含导致误放行。
const ORG_NAME_RE = /([\u4e00-\u9fa5A-Za-z]{2,24}(?:有限责任公司|有限公司|公司|集团|大学|学院|实验室|研究所)|[A-Z][A-Za-z&.\- ]{1,40}(?:Inc\.?|Ltd\.?|LLC|Corp\.?))/g
// 裸机构名语境：“在字节跳动…”“加入某机构…”等；仍需在授权事实中出现才放行。
const ORG_CONTEXT_RE = /(?:在|加入|任职于|供职于|曾于|就职于|入职)([\u4e00-\u9fa5A-Za-z][\u4e00-\u9fa5A-Za-z0-9·&.\-]{1,19}?)(?=将|负责|完成|参与|担任|实习|工作|期间|，|,|。|、|；|;|$|\s)/g
const ORG_STOP = new Set(['项目', '工作中', '实习中', '公司', '团队', '学校', '大学', '期间', '该', '此', '本'])

function normText(text: string): string {
  return text.normalize('NFKC').replace(/\s+/g, ' ')
}

function normOrg(text: string): string {
  return text.trim().replace(/\s+/g, ' ')
}

function unsupportedOrgs(suggestedText: string, corpus: string): string[] {
  const names = [...suggestedText.matchAll(ORG_NAME_RE)].map(m => m[0])
  for (const m of suggestedText.normalize('NFKC').matchAll(ORG_CONTEXT_RE)) {
    const candidate = m[1].trim()
    // “在一分半”“在三天内”等数量/时间表达不是机构名，避免把建议措辞误判为新增机构。
    if (/^[0-9零一二三四五六七八九十百千万亿两]/.test(candidate)) continue
    if (candidate.length >= 2 && !ORG_STOP.has(candidate)) names.push(candidate)
  }
  const hay = normOrg(corpus.normalize('NFKC'))
  return [...new Set(names.map(normOrg))].filter(n => n && !hay.includes(n))
}

// ---------- 面试专属事实核验 ----------
// 面试问题与评价会讨论技术、参数、假设和教学建议，这些不是用户个人经历。
// 这里只拦截“我/你 + 在某机构 + 实习/工作/负责…”这类个人经历断言；简历建议仍走上面的严格 unsupportedOrgs。
const INTERVIEW_EXPERIENCE_AFTER = '(?:实习|工作|任职|入职|加入|就职|供职|负责|参与|担任|完成|做过|从事|期间|时)'
const INTERVIEW_CLAIM_AFTER_RE = /^(?:实习|工作|任职|入职|加入|就职|供职|负责|参与|担任|完成|做过|从事|期间|时|的(?:实习|工作|项目|经历|岗位|团队|研究|任职))/
const INTERVIEW_TECHNICAL_RE = /(?:情况|时候|条件|场景|参数|指标|数据|方案|模式|系统|模型|流程|机制|边界|取舍|选择|问题|方法|策略|原则|标准|定义|概念|原理|架构|组件|工具|调用|评测|可视化|复用|部署|训练|推理|提示|上下文|记忆|规划|回滚|幂等|并发|性能|成本|时延|接口|函数|变量|算法|代码|测试|样本|特征|向量|缓存|数据库|服务|请求|响应)/
const INTERVIEW_NON_ORG_RE = /^(?:什么|哪|如何|怎么|是否|能否|为什么|何时|谁|多少|几|这|那|该|此|本|其|何)/
const INTERVIEW_GENERIC_ORG_RE = /^(?:公司|集团|大学|学院|实验室|研究所|团队|项目|学校|部门|单位|企业|机构|岗位|工作|实习|业务|产品|平台|行业|领域|市场|客户|用户)/
const INTERVIEW_PRONOMINAL_PREFIX_RE = /^(?:我|你|本人|我的|你的|在|于|加入|入职|任职于|供职于|就职于)+/

function isInterviewClaimName(name: string): boolean {
  const n = name.trim()
  if (n.length < 2 || ORG_STOP.has(n)) return false
  if (/^[0-9零一二三四五六七八九十百千万亿两]/.test(n)) return false
  return !INTERVIEW_NON_ORG_RE.test(n) && !INTERVIEW_TECHNICAL_RE.test(n) && !INTERVIEW_GENERIC_ORG_RE.test(n)
}

// 提取“个人经历断言”中的机构名；技术词、假设词与泛称由上面的分类规则排除，不靠短语白名单。
function interviewClaimsIn(text: string): string[] {
  const t = text.normalize('NFKC')
  const names: string[] = []
  for (const m of t.matchAll(ORG_NAME_RE)) {
    const raw = m[0]
    const idx = m.index ?? 0
    const before = t.slice(Math.max(0, idx - 16), idx)
    const after = t.slice(idx + raw.length, idx + raw.length + 16)
    const personal = /(?:我|你|本人|我的|你的)(?:曾|之前|过去|现在|目前)?[^。；\n]{0,10}$/.test(before)
      || /(?:实习|工作|任职|入职|加入|就职|供职)(?:于|在)?\s*$/.test(before)
    if (!personal) continue
    if (!INTERVIEW_CLAIM_AFTER_RE.test(after) && !/^(?:（[^）]{0,20}）|\([^)]{0,20}\))\s*(?:实习|工作|任职|入职|加入|就职|供职|负责|参与|担任|完成|做过|从事|期间|时)/.test(after)) continue
    const name = raw.replace(INTERVIEW_PRONOMINAL_PREFIX_RE, '').trim()
    if (isInterviewClaimName(name)) names.push(name)
  }
  const personalBare = new RegExp(
    `(?:我|你|本人|我的|你的)(?:曾|之前|过去|现在|目前)?(?:在|于|加入|入职|任职于|供职于|就职于)\\s*([\\u4e00-\\u9fa5A-Za-z][\\u4e00-\\u9fa5A-Za-z0-9·&.\\- ]{1,19}?)(?=${INTERVIEW_EXPERIENCE_AFTER}|的(?:实习|工作|项目|经历|岗位|团队|研究|任职)|[，,]\\s*(?:负责|参与|担任|完成|做过|从事|实习|工作|任职))`,
    'g',
  )
  for (const m of t.matchAll(personalBare)) {
    const candidate = m[1].trim()
    if (isInterviewClaimName(candidate)) names.push(candidate)
  }
  const omittedPronoun = new RegExp(
    `(?:^|[，。；、\\s])(?:在|于)\\s*([\\u4e00-\\u9fa5A-Za-z][\\u4e00-\\u9fa5A-Za-z0-9·&.\\- ]{1,19}?)(?=${INTERVIEW_EXPERIENCE_AFTER})`,
    'g',
  )
  for (const m of t.matchAll(omittedPronoun)) {
    const candidate = m[1].trim()
    if (isInterviewClaimName(candidate)) names.push(candidate)
  }
  return [...new Set(names)]
}

function interviewClaimSupported(name: string, corpus: string): boolean {
  const hay = normOrg(corpus.normalize('NFKC'))
  if (!hay) return false
  const variants = [name, name.replace(/(?:有限责任公司|有限公司|公司|集团|大学|学院|实验室|研究所)$/, '')]
  return variants.some(v => v.length >= 2 && hay.includes(v))
}

function unsupportedInterviewClaims(text: string, corpus: string): string[] {
  return interviewClaimsIn(text).filter(n => !interviewClaimSupported(n, corpus))
}

function numbersIn(text: string): Set<string> {
  return new Set(normText(text).match(NUM_RE) ?? [])
}

function cnQuantitiesIn(text: string): Set<string> {
  return new Set(normText(text).match(CN_QTY_RE) ?? [])
}

export interface GuardrailResult {
  accepted: ModelSuggestion[]
  rejected: { suggestionId: string; reason: string }[]
}

// 校验模型改写建议：事实引用/修订匹配/受保护字段/无依据新增数字与机构/长度。
// 07E：JD 只用于模型提示与 changeReason/jdRequirement，不得作为个人事实依据（含机构名）。
export function guardSuggestions(raw: unknown, authorized: ModelFactInput[], _jd: string): GuardrailResult {
  const accepted: ModelSuggestion[] = []
  const rejected: { suggestionId: string; reason: string }[] = []
  if (!Array.isArray(raw)) return { accepted, rejected: [{ suggestionId: '(root)', reason: '输出不是数组' }] }
  const byId = new Map(authorized.map(f => [f.factId, f]))
  raw.forEach((item, i) => {
    const sid = typeof item?.suggestionId === 'string' ? item.suggestionId : `idx-${i}`
    const fail = (reason: string) => rejected.push({ suggestionId: sid, reason })
    if (!item || typeof item !== 'object') return fail('条目不是对象')
    const f = byId.get(item.factId)
    if (!f) return fail('引用了未授权或不存在的 factId')
    if (item.revision !== f.revision) return fail(`修订不匹配（模型 ${item.revision} ≠ 当前 ${f.revision}）`)
    if (typeof item.suggestedText !== 'string' || !item.suggestedText.trim()) return fail('suggestedText 缺失或为空')
    if (item.suggestedText.length > 2000) return fail('suggestedText 超长（>2000 字符）')
    if (typeof item.originalText === 'string' && item.originalText !== f.text) return fail('originalText 与授权事实原文不一致')
    const origNums = numbersIn(f.text + ' ' + f.title + ' ' + f.dateRange)
    // 07C：JD 中的数字（如“提升 30%”的目标）不能作为用户成果的证据；只认事实原文已有数字。
    const newNums = [...numbersIn(item.suggestedText)].filter(n => !origNums.has(n))
    if (newNums.length) return fail(`出现无依据新增数字：${newNums.join('、')}（原文无；JD 数字不能作为个人成果依据）`)
    const origQty = cnQuantitiesIn(f.text + ' ' + f.title + ' ' + f.dateRange)
    const newQty = [...cnQuantitiesIn(item.suggestedText)].filter(q => !origQty.has(q) && !normText(f.text).includes(q))
    if (newQty.length) return fail(`出现无依据新增数量表达：${newQty.join('、')}（原文无；不能由 JD 或推测补充）`)
    const newOrgs = unsupportedOrgs(item.suggestedText, `${f.text} ${f.org} ${f.title}`)
    if (newOrgs.length) return fail(`出现无依据新增机构名：${newOrgs.join('、')}`)
    if (item.type !== undefined && item.type !== f.type) return fail('试图改变事实类型（受保护字段）')
    accepted.push({
      suggestionId: sid, factId: f.factId, revision: f.revision,
      originalText: f.text, suggestedText: item.suggestedText,
      changeReason: typeof item.changeReason === 'string' ? item.changeReason.slice(0, 300) : '（模型未说明原因）',
      jdRequirement: typeof item.jdRequirement === 'string' ? item.jdRequirement.slice(0, 300) : '',
      riskNote: typeof item.riskNote === 'string' ? item.riskNote.slice(0, 300) : '',
    })
  })
  return { accepted, rejected }
}

export function cleanQuestions(raw: unknown, max = 5): string[] {
  if (!Array.isArray(raw)) return []
  return raw.filter((q): q is string => typeof q === 'string' && q.trim().length > 0).slice(0, max).map(q => q.slice(0, 300))
}

const EVENT_TYPES: EventType[] = ['INTERVIEW', 'WRITTEN_TEST', 'ASSESSMENT', 'MATERIAL', 'DEADLINE', 'OTHER']

// 真实日历校验：拒绝 2026-02-31 这类格式正确但不存在的日期。
export function isValidDateStr(text: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false
  const [y, m, d] = text.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
}

// 24 小时制 HH:MM，范围 00:00–23:59。
export function isValidTimeStr(text: string): boolean {
  const m = text.match(/^(\d{2}):(\d{2})$/)
  if (!m) return false
  const h = Number(m[1])
  const min = Number(m[2])
  return h >= 0 && h <= 23 && min >= 0 && min <= 59
}

// 校验模型通知提取结果：结构/日期/时间/意图。不确定项进 questions，不猜。
export function validateNoticeExtraction(raw: unknown): { extraction: NoticeExtraction | null; questions: string[]; error?: string } {
  if (!raw || typeof raw !== 'object') return { extraction: null, questions: [], error: '模型输出不是对象' }
  const r = raw as Record<string, unknown>
  const questions = cleanQuestions(r.questions)
  if (!EVENT_TYPES.includes(r.type as EventType)) return { extraction: null, questions, error: `事件类型无效：${String(r.type)}` }
  if (typeof r.date !== 'string' || !isValidDateStr(r.date)) return { extraction: null, questions, error: `日期缺失或不合法（需真实存在的 YYYY-MM-DD）：${String(r.date)}` }
  let startTime: string | null = null
  if (r.startTime !== undefined && r.startTime !== null && r.startTime !== '') {
    if (typeof r.startTime !== 'string' || !isValidTimeStr(r.startTime)) return { extraction: null, questions, error: `开始时间格式非法：${String(r.startTime)}` }
    startTime = r.startTime
  }
  let endTime: string | null = null
  if (r.endTime !== undefined && r.endTime !== null && r.endTime !== '') {
    if (typeof r.endTime !== 'string' || !isValidTimeStr(r.endTime)) return { extraction: null, questions, error: `结束时间格式非法：${String(r.endTime)}` }
    endTime = r.endTime
  }
  let deadlineDate: string | null = null
  if (r.deadlineDate !== undefined && r.deadlineDate !== null && r.deadlineDate !== '') {
    if (typeof r.deadlineDate !== 'string' || !isValidDateStr(r.deadlineDate)) return { extraction: null, questions, error: `截止日期不合法：${String(r.deadlineDate)}` }
    deadlineDate = r.deadlineDate
  }
  const type = r.type as EventType
  if (!startTime && type !== 'DEADLINE' && type !== 'MATERIAL') {
    questions.push('模型未提取到明确开始时间，请人工补充后再确认。')
  }
  const intent = r.intent === 'RESCHEDULE' || r.intent === 'CANCEL' ? r.intent : 'CREATE'
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 500) : null)
  const link = str(r.link)
  if (link && !/^https?:\/\//.test(link)) return { extraction: null, questions, error: '链接格式无效' }
  return {
    extraction: {
      company: str(r.company), jobTitle: str(r.jobTitle), type, date: r.date,
      startTime, endTime, deadlineDate,
      timezoneText: str(r.timezoneText), link, intent,
      evidence: typeof r.evidence === 'string' ? r.evidence.slice(0, 500) : '',
      questions,
    },
    questions,
  }
}

const FACT_TYPES: FactType[] = ['INTERNSHIP', 'EMPLOYMENT', 'PROJECT', 'ACADEMIC', 'RESEARCH', 'COMPETITION', 'SKILL', 'OTHER']

export function validateParseAssist(raw: unknown, inputTexts: string[]): ParseAssistItem[] {
  if (!Array.isArray(raw)) return []
  const allowed = new Set(inputTexts)
  const out: ParseAssistItem[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const r = item as Record<string, unknown>
    if (typeof r.text !== 'string' || !allowed.has(r.text)) continue
    out.push({
      text: r.text,
      suggestedType: FACT_TYPES.includes(r.suggestedType as FactType) ? (r.suggestedType as FactType) : null,
      reason: typeof r.reason === 'string' ? r.reason.slice(0, 300) : '',
      followUpQuestions: cleanQuestions(r.followUpQuestions, 3),
    })
  }
  return out
}

// ---------- Stage 08B：面试回合护栏 ----------

function cleanList(raw: unknown, max: number, maxLen = 240): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const text = item.trim().slice(0, maxLen)
    if (!text || seen.has(text)) continue
    seen.add(text)
    out.push(text)
    if (out.length >= max) break
  }
  return out
}

export interface InterviewGuardResult {
  evaluation: InterviewEvaluation | null
  nextQuestion: InterviewNextQuestion | null
  shouldEnd: boolean
  error?: string
}

// 校验面试模型输出：分数/数组边界、factId 必须属于本轮授权事实、追问不得凭空新增机构名。
export function validateInterviewTurn(
  raw: unknown,
  input: { facts: ModelFactInput[]; corpus: string; claimCorpus?: string; turn: number; maxTurns: number },
): InterviewGuardResult {
  const fail = (error: string): InterviewGuardResult => ({ evaluation: null, nextQuestion: null, shouldEnd: false, error })
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return fail('模型输出不是对象')
  const r = raw as Record<string, unknown>
  const ev = r.evaluation
  if (!ev || typeof ev !== 'object' || Array.isArray(ev)) return fail('模型输出缺少 evaluation')
  const e = ev as Record<string, unknown>
  const scoreRaw = typeof e.score === 'number' && Number.isFinite(e.score) ? e.score : null
  if (scoreRaw === null) return fail('evaluation.score 必须是数字')
  if (typeof e.summary !== 'string' || !e.summary.trim()) return fail('evaluation.summary 缺失')
  const evaluation: InterviewEvaluation = {
    score: Math.round(Math.min(100, Math.max(0, scoreRaw))),
    summary: e.summary.trim().slice(0, 600),
    strengths: cleanList(e.strengths, 4),
    issues: cleanList(e.issues, 6),
    knowledgeGaps: cleanList(e.knowledgeGaps, 6, 120),
    suggestions: cleanList(e.suggestions, 6),
  }
  const byId = new Map(input.facts.map(f => [f.factId, f]))
  let nextQuestion: InterviewNextQuestion | null = null
  if (r.nextQuestion !== null && r.nextQuestion !== undefined) {
    if (typeof r.nextQuestion !== 'object' || Array.isArray(r.nextQuestion)) return fail('nextQuestion 必须是对象或 null')
    const q = r.nextQuestion as Record<string, unknown>
    if (typeof q.text !== 'string' || !q.text.trim()) return fail('nextQuestion.text 缺失')
    let factId: string | null = null
    let factRevision: number | null = null
    if (typeof q.factId === 'string' && q.factId) {
      const fact = byId.get(q.factId)
      if (fact && q.factRevision === fact.revision) {
        factId = fact.factId
        factRevision = fact.revision
      }
    }
    nextQuestion = {
      text: q.text.trim().slice(0, 600),
      focus: typeof q.focus === 'string' ? q.focus.trim().slice(0, 120) : '针对性追问',
      factId,
      factRevision,
    }
  }
  const shouldEnd = r.shouldEnd === true || input.turn >= input.maxTurns
  if (!nextQuestion && !shouldEnd) return fail('模型未返回下一题，也未建议结束面试')
  const unsupported = unsupportedInterviewClaims(
    [nextQuestion?.text ?? '', evaluation.summary, ...evaluation.strengths, ...evaluation.issues, ...evaluation.suggestions].join('\n'),
    input.claimCorpus ?? input.corpus,
  )
  if (unsupported.length) {
    return fail(`模型输出出现未授权的机构名或个人经历：${unsupported.slice(0, 3).join('、')}，已拒绝采用本轮结果`)
  }
  return { evaluation, nextQuestion, shouldEnd }
}