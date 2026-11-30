import type { ProfileFact, ResumeVersion } from './types'

export interface FactContent {
  type: ProfileFact['type']
  title: string
  org: string
  dateRange: string
  text: string
}

export function normalizeFactText(value: string): string {
  return value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase()
}

export function factContentKey(fact: FactContent): string {
  return JSON.stringify([
    fact.type,
    normalizeFactText(fact.title),
    normalizeFactText(fact.org),
    normalizeFactText(fact.dateRange),
    normalizeFactText(fact.text),
  ])
}

export function factSimilarityKey(fact: FactContent): string {
  return JSON.stringify([
    fact.type,
    normalizeFactText(fact.title),
    normalizeFactText(fact.org),
    normalizeFactText(fact.dateRange),
  ])
}

export function isPossibleSameExperience(a: FactContent, b: FactContent): boolean {
  return a.type === b.type
    && !!normalizeFactText(a.title)
    && normalizeFactText(a.title) === normalizeFactText(b.title)
    && normalizeFactText(a.org) === normalizeFactText(b.org)
}

export function isClearExperienceExtension(older: FactContent, newer: FactContent): boolean {
  const before = normalizeFactText(older.text)
  const after = normalizeFactText(newer.text)
  return factSimilarityKey(older) === factSimilarityKey(newer)
    && !!before
    && before !== after
    && after.includes(before)
}

export function findPossibleSameExperience(facts: ProfileFact[], candidate: FactContent, excludeId?: string): ProfileFact[] {
  return facts.filter(fact => fact.id !== excludeId
    && fact.confirmationStatus === 'CONFIRMED'
    && factContentKey(fact) !== factContentKey(candidate)
    && isPossibleSameExperience(fact, candidate))
    .sort((a, b) => Number(factSimilarityKey(b) === factSimilarityKey(candidate)) - Number(factSimilarityKey(a) === factSimilarityKey(candidate)))
}

export function hasClearExperienceDuplicate(facts: FactContent[]): boolean {
  return facts.some((fact, index) => facts.slice(index + 1).some(other => (
    isClearExperienceExtension(fact, other) || isClearExperienceExtension(other, fact)
  )))
}

export function onePerClearExperience<T extends FactContent>(facts: T[]): T[] {
  return facts.filter((fact, index) => !facts.some((other, otherIndex) => (
    otherIndex !== index && isClearExperienceExtension(fact, other)
  )))
}

export interface FactTextDiff {
  added: string[]
  removed: string[]
  modified: { before: string; after: string }[]
}

export function diffFactText(before: string, after: string): FactTextDiff {
  const chunks = (text: string) => (text.match(/[^。！？!?；;\n]+[。！？!?；;]?/g) ?? []).map(x => x.trim()).filter(Boolean)
  const oldChunks = chunks(before)
  const newChunks = chunks(after)
  const oldSet = new Set(oldChunks)
  const newSet = new Set(newChunks)
  const removed = oldChunks.filter(x => !newSet.has(x))
  const added = newChunks.filter(x => !oldSet.has(x))
  const modified = removed.slice(0, Math.min(removed.length, added.length)).map((line, index) => ({
    before: line,
    after: added[index],
  }))
  return {
    added: added.slice(modified.length),
    removed: removed.slice(modified.length),
    modified,
  }
}

export function isActiveFact(fact: ProfileFact): boolean {
  return !fact.archivedAt
}

export function findExactDuplicate(facts: ProfileFact[], fact: FactContent, excludeId?: string): ProfileFact | undefined {
  const key = factContentKey(fact)
  return facts.find(item => item.id !== excludeId && item.confirmationStatus !== 'REJECTED' && factContentKey(item) === key)
}

export function exactDuplicateGroups(facts: ProfileFact[]): ProfileFact[][] {
  const groups = new Map<string, ProfileFact[]>()
  for (const fact of facts.filter(isActiveFact)) {
    const key = factContentKey(fact)
    groups.set(key, [...(groups.get(key) ?? []), fact])
  }
  return [...groups.values()].filter(group => group.length > 1)
}

export function duplicateFactReferences(version: Pick<ResumeVersion, 'factRefs' | 'contentSnapshot' | 'reviewedContent'>): string[] {
  const ids = new Set<string>()
  const duplicates = new Set<string>()
  for (const ref of version.factRefs) {
    if (ids.has(ref.factId)) duplicates.add(ref.factId)
    ids.add(ref.factId)
  }
  const snapshotIds = new Set<string>()
  for (const fact of version.contentSnapshot) {
    if (snapshotIds.has(fact.factId)) duplicates.add(fact.factId)
    snapshotIds.add(fact.factId)
  }
  const reviewedIds = new Set<string>()
  for (const entry of version.reviewedContent ?? []) {
    if (reviewedIds.has(entry.factId)) duplicates.add(entry.factId)
    reviewedIds.add(entry.factId)
  }
  return [...duplicates]
}
