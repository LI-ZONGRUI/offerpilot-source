// 岗位匹配：只读取 Job 与已冻结 ResumeVersion，按当前版本快照动态计算支持度。
// 本地确定性规则，不调用模型；证据必须回到 factId@revision。
import type { Job, ResumeVersion, FactType } from './types'

export type MatchLevel = 'SUPPORTED' | 'PARTIAL' | 'MISSING'
export type RequirementKind = 'RESPONSIBILITY' | 'REQUIREMENT'

export interface MatchEvidence {
  factId: string
  revision: number
  type: FactType
  title: string
  org: string
  dateRange: string
  text: string
  matchedTerms: string[]
}

export interface JobRequirement {
  id: string
  kind: RequirementKind
  text: string
  terms: string[]
  matchedTerms: string[]
  level: MatchLevel
  coverage: number
  evidence: MatchEvidence[]
  reason: string
}

export interface JobMatchResult {
  jobId: string
  resumeVersionId: string
  company: string
  jobTitle: string
  region: string
  requirements: JobRequirement[]
  supported: JobRequirement[]
  partial: JobRequirement[]
  missing: JobRequirement[]
  isDemo: boolean
  ruleLabel: '本地规则匹配 · 非模型'
  notes: string[]
}

export interface VersionFact {
  factId: string
  revision: number
  type: FactType
  title: string
  org: string
  dateRange: string
  text: string
  reviewed: boolean
}

const HEADER_RE = /^(岗位职责|工作职责|职位描述|任职要求|岗位要求|职位要求|任职资格|加分项|优先条件)\s*[:：]?$/
const RESPONSIBILITY_HEADER_RE = /岗位职责|工作职责|职位描述/
const GENERIC_TERMS = new Set([
  '岗位职责', '工作职责', '职位描述', '任职要求', '岗位要求', '职位要求', '任职资格',
  '负责', '要求', '优先', '工作', '岗位', '职位', '职责', '任职', '能力', '经验',
  '相关', '以上', '及以上', '良好', '优秀', '较强', '团队', '沟通', '学习', '应用',
  '方向', '基础', '熟悉', '掌握', '具备', '了解', '能够', '可以', '使用', '完成',
  '推动', '支持', '参与', '拥有', '具有', '工作内容', '岗位描述', '优先条件', '项目',
  '框架', '技术栈', '工具', '平台', '系统', '引擎', '场景', '业务', '产品',
  '搭建', '实现', '构建', '设计', '编写', '维护', '优化', '流程', '环节',
  '开发', '熟练', '精通', '应用开发',
])

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n))
}

// 已审核表达优先于冻结原文；只接受同一 factId@revision 的审核结果。
export function resolveVersionFacts(version: ResumeVersion): VersionFact[] {
  const reviewed = new Map(
    (version.reviewedContent ?? [])
      .filter(r => r.decision !== 'REJECTED')
      .map(r => [`${r.factId}@${r.revision}`, r]),
  )
  return version.contentSnapshot.map(f => {
    const key = `${f.factId}@${f.revision}`
    const r = reviewed.get(key)
    return {
      factId: f.factId,
      revision: f.revision,
      type: f.type,
      title: f.title,
      org: f.org,
      dateRange: f.dateRange,
      text: r?.finalText ?? f.text,
      reviewed: !!r && r.finalText !== f.text,
    }
  })
}

function cleanClause(text: string): string {
  return text
    .replace(/^\s*[-•·*]\s*/, '')
    .replace(/^\s*\d+\s*[.、)）]\s*/, '')
    .replace(/\s+/g, ' ')
    .trim()
}

export function splitJdClauses(jd: string): { text: string; kind: RequirementKind }[] {
  const clauses: { text: string; kind: RequirementKind }[] = []
  const seen = new Set<string>()
  let kind: RequirementKind = 'REQUIREMENT'

  const push = (raw: string, forcedKind?: RequirementKind) => {
    const text = cleanClause(raw)
    if (text.length < 4) return
    const header = text.replace(/[：:]\s*$/, '').trim()
    if (HEADER_RE.test(header)) {
      kind = RESPONSIBILITY_HEADER_RE.test(header) ? 'RESPONSIBILITY' : 'REQUIREMENT'
      return
    }
    if (text.length > 220) return
    const key = text.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    clauses.push({ text, kind: forcedKind ?? kind })
  }

  for (const rawLine of jd.replace(/\r/g, '').split(/\n+/)) {
    const line = rawLine.trim()
    if (!line) continue
    const inlineHeader = line.match(/^(岗位职责|工作职责|职位描述|任职要求|岗位要求|职位要求|任职资格)\s*[:：]\s*(.*)$/)
    if (inlineHeader) {
      kind = RESPONSIBILITY_HEADER_RE.test(inlineHeader[1]) ? 'RESPONSIBILITY' : 'REQUIREMENT'
      if (inlineHeader[2].trim()) push(inlineHeader[2], kind)
      continue
    }
    if (HEADER_RE.test(line.replace(/[：:]\s*$/, '').trim())) {
      push(line)
      continue
    }
    for (const part of line.split(/[；;]/)) {
      if (!part.trim()) continue
      for (const sentence of part.split(/[。]/)) push(sentence)
    }
  }

  if (!clauses.length) {
    for (const part of jd.replace(/\r/g, '').split(/[。；;\n]/)) push(part)
  }
  return clauses.slice(0, 14)
}

interface Concept {
  key: string
  label: string
  aliases: string[]
  framework?: boolean
}

// 只做“概念归一化”，不把相关技能自动视为掌握：每个概念仍必须在版本快照中找到明确文字证据。
const CONCEPTS: Concept[] = [
  { key: 'function_calling', label: 'Function Calling / 工具调用', aliases: ['function calling', 'function call', 'tool calling', 'tool call', '工具调用', '函数调用', 'tool use', '工具使用'] },
  { key: 'tool_schema', label: 'Tool Schema', aliases: ['tool schema', 'tool schemas', '工具 schema', '工具schema', '工具参数', '工具定义', '函数定义'] },
  { key: 'registry_executor', label: 'Registry / Executor', aliases: ['registry / executor', 'registry', 'executor', '工具注册', '注册器', '调度器', '工具调度', '工具执行器'] },
  { key: 'tool_message', label: 'ToolMessage', aliases: ['toolmessage', 'tool message', '工具消息'] },
  { key: 'agent_tool_loop', label: 'Agent Tool Loop', aliases: ['agent tool loop', 'tool loop', '工具循环', '工具调用循环', 'agent 循环', '智能体循环'] },
  { key: 'human_in_loop', label: 'Human-in-the-loop', aliases: ['human-in-the-loop', 'human in the loop', 'human-in-loop', '人在回路', '人工确认', '人工介入'] },
  { key: 'langgraph', label: 'LangGraph', aliases: ['langgraph'], framework: true },
  { key: 'langchain', label: 'LangChain', aliases: ['langchain'], framework: true },
  { key: 'llama_index', label: 'LlamaIndex', aliases: ['llamaindex', 'llama index'], framework: true },
  { key: 'crewai', label: 'CrewAI', aliases: ['crewai'], framework: true },
  { key: 'autogen', label: 'AutoGen', aliases: ['autogen'], framework: true },
  { key: 'semantic_kernel', label: 'Semantic Kernel', aliases: ['semantic kernel'], framework: true },
  { key: 'rag', label: 'RAG', aliases: ['rag', 'retrieval augmented generation', '检索增强生成', '检索增强'] },
  { key: 'embedding', label: 'Embedding', aliases: ['embedding', 'embeddings', '向量化', '嵌入'] },
  { key: 'vector_db', label: '向量数据库', aliases: ['vector database', 'vector db', '向量数据库', 'faiss', 'milvus', 'chroma', 'pinecone'] },
  { key: 'qlora', label: 'QLoRA', aliases: ['qlora', 'q-lora'] },
  { key: 'lora', label: 'LoRA', aliases: ['lora'] },
  { key: 'fine_tuning', label: '微调 / Fine-tuning', aliases: ['fine-tuning', 'fine tuning', 'finetune', '微调'] },
  { key: 'prompt_engineering', label: '提示工程', aliases: ['prompt engineering', 'prompt', '提示工程', '提示词工程', '提示词'] },
  { key: 'python', label: 'Python', aliases: ['python'] },
  { key: 'pytorch', label: 'PyTorch', aliases: ['pytorch', 'torch'] },
  { key: 'tensorflow', label: 'TensorFlow', aliases: ['tensorflow'] },
  { key: 'sql', label: 'SQL', aliases: ['sql'] },
  { key: 'typescript', label: 'TypeScript', aliases: ['typescript'] },
  { key: 'javascript', label: 'JavaScript', aliases: ['javascript'] },
  { key: 'vue', label: 'Vue', aliases: ['vue', 'vue3', 'vue.js'] },
  { key: 'react', label: 'React', aliases: ['react', 'react.js'] },
  { key: 'fastapi', label: 'FastAPI', aliases: ['fastapi'] },
  { key: 'nodejs', label: 'Node.js', aliases: ['node.js', 'nodejs'] },
  { key: 'mysql', label: 'MySQL', aliases: ['mysql'] },
  { key: 'linux', label: 'Linux', aliases: ['linux'] },
  { key: 'docker', label: 'Docker', aliases: ['docker'] },
  { key: 'kubernetes', label: 'Kubernetes', aliases: ['kubernetes', 'k8s'] },
  { key: 'git', label: 'Git', aliases: ['git'] },
  { key: 'ollama', label: 'Ollama', aliases: ['ollama'] },
  { key: 'gguf', label: 'GGUF', aliases: ['gguf'] },
  { key: 'llamafactory', label: 'LLaMA-Factory', aliases: ['llama-factory', 'llamafactory'] },
  { key: 'yolo', label: 'YOLO', aliases: ['yolo'] },
  { key: 'agent', label: 'Agent', aliases: ['agent', 'agentic', '智能体'] },
  { key: 'llm', label: 'LLM', aliases: ['llm', 'large language model', '大语言模型', '大模型'] },
  { key: 'data_structures', label: '数据结构', aliases: ['data structure', 'data structures', '数据结构'] },
  { key: 'data_analysis', label: '数据分析', aliases: ['data analysis', '数据分析', '数据清洗', '漏斗分析', '看板'] },
]

const FRAMEWORK_KEYS = new Set(CONCEPTS.filter(c => c.framework).map(c => c.key))
const ALIAS_SPECIAL = /[.*+?^${}()|[\]\\]/g

function normalizeForMatch(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()
}

function compactForMatch(text: string): string {
  return normalizeForMatch(text).replace(/[\s\-_/·•,，。；;：:、（）()【】[\]「」“”"'’]+/g, '')
}

function escapeRegExp(text: string): string {
  return text.replace(ALIAS_SPECIAL, '\\$&')
}

function aliasRegex(alias: string, flags = 'gi'): RegExp {
  // 单词间分隔符统一放宽，但不能再扫描刚生成的字符类（否则会把里面的 - 再替换一次）。
  const pattern = escapeRegExp(alias).replace(/(?:\\?\s+|-)/g, '[\\s\\-_/]*')
  return new RegExp(pattern, flags)
}

function aliasPresent(text: string, alias: string): boolean {
  const a = normalizeForMatch(alias)
  if (!a) return false
  const pattern = escapeRegExp(a).split(/[\s-]+/).join('[\\s\\-_/]*')
  const re = new RegExp(`(^|[^a-z0-9])${pattern}([^a-z0-9]|$)`, 'i')
  return re.test(normalizeForMatch(text))
}

function collectConcepts(text: string): Concept[] {
  const matched = CONCEPTS.filter(c => c.aliases.some(a => aliasPresent(text, a)))
  const keys = new Set(matched.map(c => c.key))
  if (keys.has('agent_tool_loop') || keys.has('agent_framework')) keys.delete('agent')
  return matched.filter(c => keys.has(c.key))
}

function residualTerms(text: string, matched: Concept[]): string[] {
  // 括号中的短缩写（如 Semantic Kernel（SK））只是别名提示，不能单独变成硬性要求。
  let residual = text.replace(/[（(]\s*[A-Za-z][A-Za-z0-9+#.-]{0,5}\s*[)）]/g, ' ')
  for (const c of matched) {
    for (const alias of c.aliases) residual = residual.replace(aliasRegex(alias), ' ')
  }
  const terms: string[] = []
  for (const e of residual.match(/[A-Za-z][A-Za-z0-9+#.-]{1,}/g) ?? []) {
    if (/^(and|or|the|with|for|to|of|in|on|is|are|a|an)$/i.test(e)) continue
    if (e.length >= 2) terms.push(e)
  }
  const segments = residual.split(
    /[，,、；;。/\s]+|(?:以及|并且|同时|能够|可以|熟悉|掌握|具备|参与|负责|推动|支持|优先|要求|拥有|具有|使用|完成|良好的?|较强的?|优秀的?|与|及|或)/,
  )
  for (const segment of segments) {
    let s = cleanSegment(segment)
    if (!s) continue
    s = s.replace(/^(?:有|能|会|可|需|须|要求|负责|参与)+/, '').trim()
    if (s.length < 2 || s.length > 16) continue
    if (/^\d+$/.test(s) || /^\d{4}届/.test(s)) continue
    if (GENERIC_TERMS.has(s)) continue
    if (/^[\d\s./%+≥≤<>-]+$/.test(s)) continue
    terms.push(s)
  }
  return terms
}

interface RequirementUnit {
  key: string
  label: string
  aliases: string[]
  members?: { label: string; aliases: string[] }[]
}

function buildUnits(text: string): RequirementUnit[] {
  const matched = collectConcepts(text)
  const units: RequirementUnit[] = matched.map(c => ({ key: c.key, label: c.label, aliases: c.aliases }))
  const frameworks = matched.filter(c => FRAMEWORK_KEYS.has(c.key))
  const hasFrameworkWord = /(框架|framework|技术栈)/i.test(text)
  const hasAgentContext = /(agent|智能体|llm|大模型)/i.test(text)
  if (frameworks.length >= 2 || (frameworks.length >= 1 && hasFrameworkWord)) {
    const members = frameworks.map(c => ({ label: c.label, aliases: c.aliases }))
    units.splice(0, units.length, ...units.filter(u => !FRAMEWORK_KEYS.has(u.key)))
    units.push({
      key: 'agent_framework',
      label: 'Agent 框架',
      aliases: members.flatMap(m => m.aliases),
      members,
    })
  } else if (hasFrameworkWord && hasAgentContext && /(框架|framework)/i.test(text)) {
    const members = CONCEPTS.filter(c => c.framework).map(c => ({ label: c.label, aliases: c.aliases }))
    units.push({ key: 'agent_framework', label: 'Agent 框架', aliases: members.flatMap(m => m.aliases), members })
  }
  // “Agent 开发框架”里的 Agent 只是限定语，不能拆成第二条硬性要求。
  if (frameworks.length && !/(?:agent|智能体)/i.test(text.replace(/(?:agent|智能体)\s*(?:开发|应用)?\s*(?:框架|framework)/gi, ' '))) {
    const idx = units.findIndex(u => u.key === 'agent')
    if (idx >= 0) units.splice(idx, 1)
  }

  for (const term of residualTerms(text, matched)) {
    const norm = compactForMatch(term)
    if (!norm) continue
    if (units.some(u => compactForMatch(u.label) === norm || u.aliases.some(a => compactForMatch(a) === norm))) continue
    if (FRAMEWORK_KEYS.has(term.toLowerCase())) continue
    units.push({ key: `term:${norm}`, label: term, aliases: [term] })
  }
  return units.slice(0, 16)
}

function cleanSegment(raw: string): string {
  return raw
    .replace(/^[和与及或并等、,，]+/, '')
    .replace(/[：:（）()【】[\]「」]/g, '')
    .replace(/(?:等)?(?:相关)?(?:经验|能力|者优先|优先|框架|技术栈|等)$/g, '')
    .replace(/^(?:年以上|及以上|以上)/, '')
    .trim()
}

export function extractRequirementTerms(text: string): string[] {
  return buildUnits(text).map(u => u.label)
}

function levelLabel(level: MatchLevel): string {
  return level === 'SUPPORTED' ? '已支持' : level === 'PARTIAL' ? '部分支持' : '缺失'
}

function unitMatchesForFact(unit: RequirementUnit, fact: VersionFact): string[] {
  const corpus = `${fact.title} ${fact.org} ${fact.dateRange} ${fact.text}`
  if (unit.members?.length) {
    return unit.members.filter(m => m.aliases.some(a => aliasPresent(corpus, a))).map(m => m.label)
  }
  return unit.aliases.some(a => aliasPresent(corpus, a)) ? [unit.label] : []
}

export function analyzeJobMatch(job: Job, version: ResumeVersion): JobMatchResult {
  const facts = resolveVersionFacts(version)
  const clauses = splitJdClauses(job.jdOriginal)
  const requirements: JobRequirement[] = clauses.map((clause, index) => {
    const units = buildUnits(clause.text)
    const terms = units.map(u => u.label)
    const evidence: MatchEvidence[] = []
    const matchedUnitKeys = new Set<string>()
    for (const f of facts) {
      const matched: string[] = []
      for (const unit of units) {
        const labels = unitMatchesForFact(unit, f)
        if (labels.length) {
          matched.push(...labels)
          matchedUnitKeys.add(unit.key)
        }
      }
      if (matched.length) evidence.push({ ...f, matchedTerms: [...new Set(matched)] })
    }
    evidence.sort((a, b) => b.matchedTerms.length - a.matchedTerms.length)
    const matchedTerms = [...new Set(evidence.flatMap(e => e.matchedTerms))]
    const coverage = units.length ? matchedUnitKeys.size / units.length : 0
    const level: MatchLevel = units.length && coverage >= 0.6
      ? 'SUPPORTED'
      : matchedUnitKeys.size
        ? 'PARTIAL'
        : 'MISSING'
    const matchedTitles = [...new Set(evidence.map(e => e.title))].slice(0, 3)
    const gaps = units.filter(u => !matchedUnitKeys.has(u.key)).map(u => u.label)

    let reason: string
    if (!units.length) {
      reason = '规则未从这条 JD 中提取到可核对关键词，交人工判断；不据此判定为已支持。'
    } else if (level === 'SUPPORTED') {
      reason = `在${matchedTitles.map(t => `《${t}》`).join('、')}中找到明确证据：${matchedTerms.join('、')}。`
    } else if (level === 'PARTIAL') {
      reason = `已找到：${matchedTerms.join('、')}（来源${matchedTitles.map(t => `《${t}》`).join('、')}）；仍需核对：${gaps.slice(0, 6).join('、')}。`
    } else {
      reason = `版本快照中没有找到「${terms.slice(0, 4).join('、')}」的明确证据；如实际具备，请先补充事实并重新冻结版本。`
    }

    return {
      id: `req-${index + 1}`,
      kind: clause.kind,
      text: clause.text,
      terms,
      matchedTerms,
      level,
      coverage: Math.round(coverage * 100),
      evidence: evidence.slice(0, 4),
      reason,
    }
  })

  const notes: string[] = [
    '匹配基于当前冻结版本的 contentSnapshot 与 reviewedContent，不读取主档最新修订。',
    '“已支持/部分支持/缺失”是本地规则估读，不代表真实录用结论。',
    '同义技术词会归一化（如 Function Calling / 工具调用）；示例性框架按同类框架合并，不把示例当作额外缺口。',
  ]
  if (version.jobId === null) notes.push('当前为母版/通用版本；建议先创建该岗位的定制版本再投递。')
  if (version.jobId !== null && version.jobId !== job.id) notes.push(`当前版本绑定岗位 ${version.jobId}，与所选岗位 ${job.id} 不同，请核对。`)

  return {
    jobId: job.id,
    resumeVersionId: version.id,
    company: job.company,
    jobTitle: job.title,
    region: job.region,
    requirements,
    supported: requirements.filter(r => r.level === 'SUPPORTED'),
    partial: requirements.filter(r => r.level === 'PARTIAL'),
    missing: requirements.filter(r => r.level === 'MISSING'),
    isDemo: job.isDemo === true && version.isDemo === true,
    ruleLabel: '本地规则匹配 · 非模型',
    notes,
  }
}

export function matchSummary(result: JobMatchResult): string {
  return `${levelLabel('SUPPORTED')} ${result.supported.length} 条 · 部分支持 ${result.partial.length} 条 · 缺失 ${result.missing.length} 条`
}

export function requirementLevelLabel(level: MatchLevel): string {
  return levelLabel(level)
}

export function clampMatchScore(n: number): number {
  return clamp(n, 0, 100)
}