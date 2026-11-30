// Mock 模式明确标注；服务不可用时抛错，由 UI 提供规则备选（不冒充）。
import type { Suggestion } from './types'
import type { AiStatus, ModelFactInput } from './aiTypes'
import type { ResumeSuggestionProvider, SuggestionInput } from './aiProvider'
import { requestResumeSuggestions } from './aiClient'
import { consumeQuota, trialMeta } from './aiTrial'

export function makeModelProvider(status: AiStatus): ResumeSuggestionProvider {
  const isReal = status.mode === 'real'
  const provider: ResumeSuggestionProvider = {
    name: isReal ? `真实模型 · ${status.model}` : 'Mock 模型（链路演示，非真实 AI）',
    isModel: isReal,
    meta: { mode: isReal ? 'real' : 'mock', questions: [], rejected: [] },
    async suggest(input: SuggestionInput): Promise<Suggestion[]> {
      const selected = new Set(input.selectedFactIds)
      const facts = new Map(input.facts
        .filter(f => f.confirmationStatus === 'CONFIRMED')
        .map(f => [f.id, f]))
      const authorized: ModelFactInput[] = input.selectedFactIds.flatMap(id => {
        const fact = facts.get(id)
        return fact ? [{ factId: fact.id, revision: fact.revision, type: fact.type, title: fact.title, org: fact.org, dateRange: fact.dateRange, text: fact.text }] : []
      })
      const meta = trialMeta('resume')
      const r = await requestResumeSuggestions({
        jd: input.jd,
        facts: authorized,
        selectedFactIds: input.selectedFactIds.filter(id => authorized.some(fact => fact.factId === id)),
        lang: input.lang,
      }, meta, `resume-${crypto.randomUUID()}`)
      if (!r.ok) throw new Error(r.error)
      consumeQuota(r.data.quota)
      const order = r.data.order.filter(id => selected.has(id))
      const currentIndex = new Map(input.selectedFactIds.map((id, index) => [id, index]))
      const reorderSuggestions: Suggestion[] = order.flatMap((factId, targetIndex) => {
        if (currentIndex.get(factId) === targetIndex) return []
        const fact = facts.get(factId)
        if (!fact) return []
        return [{
          id: `reorder-model-${factId}`,
          kind: 'REORDER' as const,
          factId,
          factRevision: fact.revision,
          reason: `结合目标 JD，将「${fact.title}」调整到第 ${targetIndex + 1} 位，突出相关经历。`,
          source: isReal ? 'MODEL' as const : 'RULE' as const,
          targetIndex,
        }]
      })
      provider.meta = {
        mode: r.data.mode === 'real' ? 'real' : 'mock',
        questions: r.data.questions,
        rejected: r.data.rejected,
      }
      return [
        ...reorderSuggestions,
        ...r.data.suggestions.map(s => ({
          id: s.suggestionId, kind: 'TEXT_EDIT' as const, factId: s.factId, factRevision: s.revision,
          proposedText: s.suggestedText,
          reason: `${s.changeReason}${s.jdRequirement ? `｜对应 JD：${s.jdRequirement}` : ''}`,
          source: isReal ? 'MODEL' as const : 'RULE' as const,
          jdRequirement: s.jdRequirement, riskNote: s.riskNote,
        })),
      ]
    },
  }
  return provider
}