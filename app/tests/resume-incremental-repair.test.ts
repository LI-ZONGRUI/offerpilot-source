import { beforeEach, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  confirmFact, createVersion, importParsedResume, mergeFactCandidate,
} from '../src/core/actions'
import { diffFactText, findPossibleSameExperience, hasClearExperienceDuplicate } from '../src/core/dedup'
import { exportVersionPdf } from '../src/core/pdfExport'
import { extractFileText } from '../src/core/fileImport'
import { parseResumeTextV2, type ParseOutput, type ParsedCandidate } from '../src/core/resumeParser'
import { emptyState } from '../src/core/seed'
import { getState, setState } from '../src/core/store'
import type { ResumeVersion } from '../src/core/types'

const OLD_TEXT = '负责校园二手交易小程序的后端开发与数据清洗。'
const NEW_ACHIEVEMENT = '独立完成商品检索性能优化，将平均响应时间从 800ms 降至 240ms。'
const NEW_TEXT = `${OLD_TEXT}\n${NEW_ACHIEVEMENT}`
const HEADER = { type: 'PROJECT' as const, title: '校园二手交易小程序', org: '课程项目', dateRange: '2025.03–2025.06' }

function parseOutput(candidates: ParsedCandidate[]): ParseOutput {
  return {
    candidates, unassigned: [],
    personHints: { name: '', email: '', phone: '', school: '', degree: '', expectedGraduation: '', jobIntention: '', languages: [], links: [] },
  }
}

function requireVersion(value: ResumeVersion | { error: string }): ResumeVersion {
  if ('error' in value) throw new Error(value.error)
  return value
}

const fontBytes = () => {
  const buf = readFileSync(resolve(__dirname, '../public/fonts/NotoSansSC.ttf'))
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer
}

beforeEach(() => setState(() => emptyState()))

describe('增量更新：显式合并、差异与冻结保护', () => {
  it('合并生成新修订并归档候选，历史快照不变；新 PDF 仅一个项目且成果完整', async () => {
    importParsedResume(parseOutput([{ ...HEADER, text: OLD_TEXT, evidenceRef: '旧简历原文' }]))
    const old = getState().facts[0]
    expect(confirmFact(old.id)).toBe('CONFIRMED')
    const historical = requireVersion(createVersion({ name: '增量前历史版本', jobId: null, lang: 'zh', factIds: [old.id] }))
    const historicalBefore = structuredClone(historical.contentSnapshot)

    importParsedResume(parseOutput([{ ...HEADER, text: NEW_TEXT, evidenceRef: '新增成果原文' }]))
    const candidate = getState().facts.find(f => f.confirmationStatus === 'PENDING')!
    const matches = findPossibleSameExperience(getState().facts, candidate)
    expect(matches.map(f => f.id)).toEqual([old.id])
    expect(diffFactText(old.text, candidate.text)).toEqual({ added: [NEW_ACHIEVEMENT], removed: [], modified: [] })

    const merged = mergeFactCandidate(candidate.id, old.id)
    expect(merged).toMatchObject({ revision: 2, text: NEW_TEXT, confirmationStatus: 'CONFIRMED' })
    expect(merged.history).toHaveLength(1)
    expect(merged.history[0]).toMatchObject({ revision: 1, text: OLD_TEXT })
    expect(getState().facts.find(f => f.id === candidate.id)).toMatchObject({ archivedAt: expect.any(String), archiveReason: 'MERGED', duplicateOfFactId: old.id })
    expect(historical.contentSnapshot).toEqual(historicalBefore)

    const version = requireVersion(createVersion({ name: '增量更新后版本', jobId: null, lang: 'zh', factIds: [old.id] }))
    expect(version.contentSnapshot).toHaveLength(1)
    const bytes = await exportVersionPdf(version, getState().person, undefined, fontBytes())
    const extracted = await extractFileText('incremental.pdf', bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer)
    expect(extracted.ok).toBe(true)
    if (!extracted.ok) return
    expect(extracted.text.split('\n').filter(line => line.trim().startsWith(HEADER.title))).toHaveLength(1)
    expect(extracted.text.split(OLD_TEXT)).toHaveLength(2)
    expect(extracted.text.split(NEW_ACHIEVEMENT)).toHaveLength(2)
  }, 60000)

  it('用户选择另建后允许两条事实，但冻结阻止明确的旧版与完整扩充版', () => {
    importParsedResume(parseOutput([{ ...HEADER, text: OLD_TEXT, evidenceRef: '旧简历' }]))
    const old = getState().facts[0]
    expect(confirmFact(old.id)).toBe('CONFIRMED')
    importParsedResume(parseOutput([{ ...HEADER, text: NEW_TEXT, evidenceRef: '新简历' }]))
    const candidate = getState().facts.find(f => f.confirmationStatus === 'PENDING')!
    expect(confirmFact(candidate.id)).toBe('CONFIRMED')
    expect(getState().facts.filter(f => !f.archivedAt && f.confirmationStatus === 'CONFIRMED')).toHaveLength(2)
    expect(hasClearExperienceDuplicate([old, candidate])).toBe(true)
    expect(createVersion({ name: '不得冻结', jobId: null, lang: 'zh', factIds: [old.id, candidate.id] })).toHaveProperty('error')
  })

  it('待确认候选之间不互相成为更新目标，只与已确认经历比较', () => {
    importParsedResume(parseOutput([
      { ...HEADER, text: OLD_TEXT, evidenceRef: '第一季度' },
      { ...HEADER, dateRange: '2025.07–2025.09', text: '负责课程项目的前端交互。', evidenceRef: '第三季度' },
    ]))
    const [first, second] = getState().facts
    expect(findPossibleSameExperience(getState().facts, first)).toEqual([])
    expect(confirmFact(first.id)).toBe('CONFIRMED')
    expect(findPossibleSameExperience(getState().facts, second).map(f => f.id)).toEqual([first.id])
  })

  it('不同时间或职责不重叠的同名经历不会被自动判为扩充', () => {
    const older = { ...HEADER, text: OLD_TEXT, evidenceRef: '第一季度' }
    const later = { ...HEADER, dateRange: '2025.07–2025.09', text: '负责课程项目的前端交互与视觉验收。', evidenceRef: '第三季度' }
    const disjoint = { ...HEADER, text: '负责课程项目的需求访谈与用户测试。', evidenceRef: '另一职责' }
    expect(hasClearExperienceDuplicate([older, later])).toBe(false)
    expect(hasClearExperienceDuplicate([older, disjoint])).toBe(false)
    importParsedResume(parseOutput([older, later, disjoint]))
    for (const fact of getState().facts) expect(confirmFact(fact.id)).toBe('CONFIRMED')
    const version = createVersion({ name: '两段不同经历', jobId: null, lang: 'zh', factIds: getState().facts.map(f => f.id) })
    expect('error' in version).toBe(false)
  })

  it('合并是原子的：候选已处理、目标未确认或名称不符均拒绝', () => {
    importParsedResume(parseOutput([
      { ...HEADER, text: OLD_TEXT, evidenceRef: '旧' },
      { ...HEADER, text: NEW_TEXT, evidenceRef: '新' },
      { ...HEADER, title: '另一个项目', text: '另一经历', evidenceRef: '其他' },
    ]))
    const [old, candidate, other] = getState().facts
    expect(() => mergeFactCandidate(candidate.id, old.id)).toThrow('只能把候选更新到已确认事实')
    expect(confirmFact(old.id)).toBe('CONFIRMED')
    expect(confirmFact(other.id)).toBe('CONFIRMED')
    expect(() => mergeFactCandidate(candidate.id, other.id)).toThrow('不能自动合并')
    const merged = mergeFactCandidate(candidate.id, old.id)
    expect(() => mergeFactCandidate(candidate.id, old.id)).toThrow('已归档')
    expect(merged.revision).toBe(2)
  })
})

describe('四行短简历与保守归类', () => {
  const SHORT_RESUME = [
    '目录同学（虚构）',
    '教育经历：虚构学院，信息工程本科，2022.09-2026.06',
    '项目经历：蓝册目录，课程项目，2025.01-2025.03',
    '整理图书字段，为课程作业完成目录检索原型。',
  ].join('\n')

  it('复现输入现在得到一条教育与一条项目，标题/日期/职责分离', () => {
    const out = parseResumeTextV2(SHORT_RESUME)
    expect(out.candidates).toHaveLength(2)
    expect(out.candidates.find(c => c.type === 'ACADEMIC')).toMatchObject({
      title: '信息工程本科', org: '虚构学院', dateRange: '2022.09-2026.06',
    })
    expect(out.candidates.find(c => c.type === 'PROJECT')).toMatchObject({
      title: '蓝册目录', org: '课程项目', dateRange: '2025.01-2025.03',
      text: '整理图书字段，为课程作业完成目录检索原型。',
    })
    expect(out.unassigned).toHaveLength(1)
    expect(out.personHints.name).toBe('目录同学')
    expect(out.personHints.school).toBe('虚构学院')
    expect(out.personHints.expectedGraduation).toBe('2026-06')
  })

  it('独立日期行作为头部元数据，不进入正文也不另造经历', () => {
    const out = parseResumeTextV2('项目经历\n蓝册目录\n2025.01-2025.03\n整理图书字段。')
    expect(out.candidates).toHaveLength(1)
    expect(out.candidates[0]).toMatchObject({ title: '蓝册目录', dateRange: '2025.01-2025.03', text: '整理图书字段。' })
  })

  it('没有章节线索的模糊内容仍保留待人工归类，不编造经历', () => {
    const out = parseResumeTextV2('一段尚不确定含义的内容\n另一段需要人工判断的内容')
    expect(out.candidates).toHaveLength(0)
    expect(out.unassigned.map(u => u.text)).toEqual(['一段尚不确定含义的内容', '另一段需要人工判断的内容'])
  })
})
