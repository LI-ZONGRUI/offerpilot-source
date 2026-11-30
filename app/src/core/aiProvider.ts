// AI provider 接口：审核页面与业务逻辑只依赖此接口。
// 本轮注册规则实现（明确标注非模型）；下一阶段接入真实大模型时实现同一接口并替换注册，无需重写页面。
import type { ProfileFact, Suggestion } from './types'

export interface SuggestionInput {
  jd: string
  facts: ProfileFact[]
  selectedFactIds: string[]
  lang: 'zh' | 'en'
}

export interface ProviderMeta {
  mode: 'rule' | 'real' | 'mock'
  questions: string[]
  rejected: { suggestionId: string; reason: string }[]
}

export interface ResumeSuggestionProvider {
  readonly name: string
  readonly isModel: boolean
  suggest(input: SuggestionInput): Promise<Suggestion[]>
  // v0.3：最近一次 suggest 的附加信息（追问/护栏拦截/模式），UI 据此如实标注
  meta?: ProviderMeta
}

// 规则实现：只做可证明忠实于事实的建议——
// 1) REORDER：JD 命中事实前置；2) TEXT_EDIT：确定性文本规范化（标点/空白），不改语义、不加数字。
export const ruleProvider: ResumeSuggestionProvider = {
  name: '基础建议',
  isModel: false,
  async suggest({ jd, facts, selectedFactIds }) {
    const confirmed = facts.filter(f => f.confirmationStatus === 'CONFIRMED')
    const corpusHits = (f: ProfileFact) => {
      const tokens = jd.match(/[A-Za-z][A-Za-z+#./]{1,}|[一-龥]{2,6}/g) ?? []
      const text = `${f.title} ${f.org} ${f.text}`.toLowerCase()
      return tokens.filter(t => text.includes(t.toLowerCase()))
    }
    const out: Suggestion[] = []
    for (const f of confirmed) {
      const hits = corpusHits(f)
      const idx = selectedFactIds.indexOf(f.id)
      if (hits.length && (idx > 0 || idx === -1)) {
        out.push({
          id: `reorder-${f.id}`, kind: 'REORDER', factId: f.id, factRevision: f.revision,
          reason: `内容命中 JD 关键词（${hits.slice(0, 3).join('、')}），建议前置${idx === -1 ? '并选入' : ''}。事实来源：${f.id} rev ${f.revision}`,
          source: 'RULE',
        })
      }
      const normalized = normalizeText(f.text)
      if (normalized !== f.text) {
        out.push({
          id: `text-${f.id}`, kind: 'TEXT_EDIT', factId: f.id, factRevision: f.revision,
          proposedText: normalized,
          reason: `规则文本规范化（模拟修改，非 AI 改写）：统一标点与空白，不改变语义、不新增内容。事实来源：${f.id} rev ${f.revision}`,
          source: 'RULE',
        })
      }
    }
    return out.slice(0, 8)
  },
}

function normalizeText(text: string): string {
  return text
    .replace(/[ \t]+/g, ' ')
    .replace(/，，+/g, '，')
    .replace(/。。+/g, '。')
    // 只统一中文语境的分隔逗号；40,000 / 1,200 这类数字千分位必须保留。
    .replace(/(?<!\d),\s*/g, '，')
    .replace(/;\s*/g, '；')
    .trim()
}

let active: ResumeSuggestionProvider = ruleProvider

export function getProvider(): ResumeSuggestionProvider { return active }

// 下一阶段接入真实模型时调用（需另行授权与密钥管理，本轮不调用）。
export function registerProvider(p: ResumeSuggestionProvider) { active = p }