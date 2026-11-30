import { beforeEach, describe, expect, it } from 'vitest'
import { addFact, addJob, archiveDuplicateFacts, confirmFact, createApplication, createVersion, importParsedResume, importVersion } from '../src/core/actions'
import { duplicateFactReferences, exactDuplicateGroups } from '../src/core/dedup'
import type { ParseOutput, ParsedCandidate } from '../src/core/resumeParser'
import { emptyState } from '../src/core/seed'
import { getState, setState } from '../src/core/store'

const candidate = (patch: Partial<ParsedCandidate> = {}): ParsedCandidate => ({
  type: 'PROJECT', title: '求职助手', org: '个人项目', dateRange: '2026.05–至今',
  text: '负责简历解析与字段映射。', evidenceRef: '测试原文', ...patch,
})

function parseOutput(candidates: ParsedCandidate[]): ParseOutput {
  return {
    candidates,
    unassigned: [],
    personHints: { name: '', email: '', phone: '', school: '', degree: '', expectedGraduation: '', jobIntention: '', languages: [], links: [] },
  }
}

beforeEach(() => setState(() => emptyState()))

describe('简历导入去重', () => {
  it('同一简历重复导入不会新增 identical facts', () => {
    const output = parseOutput([candidate(), candidate({ type: 'ACADEMIC', title: '某大学', org: '', dateRange: '2022.09–2026.06', text: '统计学本科。' })])
    expect(importParsedResume(output)).toMatchObject({ parsed: 2, added: 2, exactDuplicatesSkipped: 0, similarForReview: 0 })
    expect(importParsedResume(output)).toMatchObject({ parsed: 2, added: 0, exactDuplicatesSkipped: 2, similarForReview: 0 })
    expect(getState().facts).toHaveLength(2)
  })

  it('批内精确重复会跳过，相似但新内容保留待审核', () => {
    const result = importParsedResume(parseOutput([
      candidate(),
      candidate({ title: ' 求职助手 ', text: '负责简历解析与字段映射。 ' }),
      candidate({ text: '负责简历解析、字段映射与投递追踪。' }),
    ]))
    expect(result).toMatchObject({ parsed: 3, added: 2, exactDuplicatesSkipped: 1, similarForReview: 1 })
    expect(getState().facts).toHaveLength(2)
    expect(getState().facts.every(f => f.confirmationStatus === 'PENDING')).toBe(true)
  })

  it('候选重复确认只确认一次，重复候选被归档且不改原确认时间', () => {
    const first = addFact({ type: 'PROJECT', title: '求职助手', org: '个人项目', dateRange: '2026.05–至今', text: '负责简历解析与字段映射。', evidenceRef: '测试' })
    const duplicate = addFact({ type: 'PROJECT', title: '求职助手', org: '个人项目', dateRange: '2026.05–至今', text: '负责简历解析与字段映射。', evidenceRef: '测试' })
    expect(confirmFact(first.id)).toBe('CONFIRMED')
    const confirmedAt = getState().facts.find(f => f.id === first.id)!.confirmedAt
    expect(confirmFact(first.id)).toBe('ALREADY_CONFIRMED')
    expect(getState().facts.find(f => f.id === first.id)!.confirmedAt).toBe(confirmedAt)
    expect(confirmFact(duplicate.id)).toBe('EXACT_DUPLICATE')
    expect(getState().facts.find(f => f.id === duplicate.id)).toMatchObject({ archivedAt: expect.any(String), archiveReason: 'DUPLICATE', duplicateOfFactId: first.id })
    expect(getState().facts).toHaveLength(2)
  })
})

describe('已有重复项整理与冻结保护', () => {
  it('仅完全重复可批量归档，历史版本和申请关联保持不变', () => {
    const keep = addFact({ type: 'PROJECT', title: '求职助手', org: '个人项目', dateRange: '2026.05–至今', text: '负责简历解析与字段映射。', evidenceRef: '测试', autoConfirm: true })
    const duplicate = addFact({ type: 'PROJECT', title: '求职助手', org: '个人项目', dateRange: '2026.05–至今', text: '负责简历解析与字段映射。', evidenceRef: '测试', autoConfirm: true })
    addJob({ id: 'J1', company: '测试公司', title: '测试岗位', region: '上海', jdOriginal: 'JD', sourceUrl: '', verified: false })
    const version = createVersion({ name: '历史版本', jobId: 'J1', lang: 'zh', factIds: [keep.id] })
    if ('error' in version) throw new Error(version.error)
    const application = createApplication('J1', version.id)
    const before = JSON.stringify(getState().versions)
    expect(exactDuplicateGroups(getState().facts)).toHaveLength(1)
    expect(archiveDuplicateFacts([{ keepId: keep.id, duplicateIds: [duplicate.id] }])).toBe(1)
    expect(getState().facts.find(f => f.id === duplicate.id)?.archivedAt).toBeTruthy()
    expect(JSON.stringify(getState().versions)).toBe(before)
    expect(getState().applications.find(a => a.id === application.id)?.resumeVersionId).toBe(version.id)
  })

  it('冻结时拒绝重复 ID 与内容一致的不同事实', () => {
    const first = addFact({ type: 'PROJECT', title: '求职助手', org: '个人项目', dateRange: '2026', text: '内容', evidenceRef: '测试', autoConfirm: true })
    const second = addFact({ type: 'PROJECT', title: '求职助手', org: '个人项目', dateRange: '2026', text: '内容', evidenceRef: '测试', autoConfirm: true })
    expect(createVersion({ name: 'x', jobId: null, lang: 'zh', factIds: [first.id, first.id] })).toHaveProperty('error')
    expect(createVersion({ name: 'x', jobId: null, lang: 'zh', factIds: [first.id, second.id] })).toHaveProperty('error')
  })

  it('诊断旧冻结版本重复引用，并拒绝导入新的重复版本', () => {
    const fact = addFact({ type: 'PROJECT', title: '求职助手', org: '', dateRange: '', text: '内容', evidenceRef: '测试', autoConfirm: true })
    const version = createVersion({ name: '旧版', jobId: null, lang: 'zh', factIds: [fact.id] })
    if ('error' in version) throw new Error(version.error)
    const malformed = { ...version, id: 'V-MALFORMED', factRefs: [...version.factRefs, ...version.factRefs], contentSnapshot: [...version.contentSnapshot, ...version.contentSnapshot] }
    expect(duplicateFactReferences(malformed)).toEqual([fact.id])
    expect(() => importVersion(malformed)).toThrow('重复事实引用')
  })
})
