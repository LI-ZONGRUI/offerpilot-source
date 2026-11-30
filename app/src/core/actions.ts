// 业务动作层：所有写入经过这里，落实确认门与不可变约束。
import type { AppState, ProfileFact, FactType, ResumeVersion, Application, ProgressStage, RecruitmentEvent, PersonBasic, StageSource, Job, ReviewedEntry, EventType } from './types'
import { setState, getState, newId, nowIso } from './store'
import { buildEvent, rescheduleEvent, cancelEvent, type NoticeDraft } from './notice'
import type { ParseOutput } from './resumeParser'
import { duplicateFactReferences, factContentKey, factSimilarityKey, findExactDuplicate, hasClearExperienceDuplicate, isActiveFact, isClearExperienceExtension, isPossibleSameExperience } from './dedup'

function upsert<T extends { id: string }>(list: T[], item: T): T[] {
  const i = list.findIndex(x => x.id === item.id)
  if (i === -1) return [...list, item]
  return list.map(x => (x.id === item.id ? item : x))
}

/* ---------- 个人基本信息 ---------- */
export function updatePerson(patch: Partial<PersonBasic>) {
  setState(s => ({ ...s, person: { ...s.person, ...patch, isDemo: false } }))
}

/* ---------- 事实库 ---------- */
export function addFact(input: { type: FactType; title: string; org: string; dateRange: string; text: string; evidenceRef: string; autoConfirm?: boolean }): ProfileFact {
  const f: ProfileFact = {
    id: newId('F'), revision: 1, ...input,
    confirmationStatus: input.autoConfirm ? 'CONFIRMED' : 'PENDING',
    confirmedAt: input.autoConfirm ? nowIso() : undefined,
    history: [],
  }
  setState(s => ({ ...s, facts: [...s.facts, f] }))
  return f
}

export type ConfirmFactResult = 'CONFIRMED' | 'ALREADY_CONFIRMED' | 'EXACT_DUPLICATE' | 'REJECTED' | 'ARCHIVED' | 'NOT_FOUND'

export function confirmFact(id: string): ConfirmFactResult {
  const current = getState()
  const fact = current.facts.find(f => f.id === id)
  if (!fact) return 'NOT_FOUND'
  if (fact.archivedAt) return fact.archiveReason === 'DUPLICATE' ? 'EXACT_DUPLICATE' : 'ARCHIVED'
  if (fact.confirmationStatus === 'CONFIRMED') return 'ALREADY_CONFIRMED'
  if (fact.confirmationStatus === 'REJECTED') return 'REJECTED'
  const key = factContentKey(fact)
  const duplicates = current.facts.filter(f => f.id !== id && f.confirmationStatus !== 'REJECTED' && factContentKey(f) === key)
  if (duplicates.some(f => f.confirmationStatus === 'CONFIRMED' || f.archivedAt)) {
    setState(s => ({
      ...s,
      facts: s.facts.map(f => f.id === id ? {
        ...f, archivedAt: nowIso(), archiveReason: 'DUPLICATE', duplicateOfFactId: duplicates[0].id,
      } : f),
    }))
    return 'EXACT_DUPLICATE'
  }
  setState(s => ({
    ...s,
    facts: s.facts.map(f => f.id === id
      ? { ...f, confirmationStatus: 'CONFIRMED', confirmedAt: nowIso() }
      : duplicates.some(duplicate => duplicate.id === f.id)
        ? { ...f, archivedAt: nowIso(), archiveReason: 'DUPLICATE', duplicateOfFactId: id }
        : f),
  }))
  return 'CONFIRMED'
}

export function rejectFact(id: string) {
  setState(s => ({
    ...s,
    facts: s.facts.map(f => f.id === id ? { ...f, confirmationStatus: 'REJECTED' } : f),
  }))
}

// 修改产生新修订，旧修订进 history；已确认事实修改后回到 PENDING 需重新确认。
export function reviseFact(id: string, patch: Partial<Pick<ProfileFact, 'type' | 'title' | 'org' | 'dateRange' | 'text'>>, note?: string) {
  setState(s => ({
    ...s,
    facts: s.facts.map(f => {
      if (f.id !== id) return f
      const old = { revision: f.revision, title: f.title, org: f.org, dateRange: f.dateRange, text: f.text, type: f.type, changedAt: nowIso(), note }
      return {
        ...f, ...patch, revision: f.revision + 1,
        confirmationStatus: 'PENDING', confirmedAt: undefined,
        history: [...f.history, old],
      }
    }),
  }))
}

export function mergeFactCandidate(candidateId: string, targetId: string): ProfileFact {
  const current = getState()
  const candidate = current.facts.find(f => f.id === candidateId)
  const target = current.facts.find(f => f.id === targetId)
  if (!candidate || !target) throw new Error('候选或既有事实不存在，请刷新后重试')
  if (candidate.archivedAt || target.archivedAt) throw new Error('候选或既有事实已归档，不能合并')
  if (candidate.confirmationStatus !== 'PENDING') throw new Error('该候选已处理，不能重复合并')
  if (target.confirmationStatus !== 'CONFIRMED') throw new Error('只能把候选更新到已确认事实')
  if (!isPossibleSameExperience(candidate, target)) throw new Error('两条事实的类型、名称或机构不同，不能自动合并')
  if (factContentKey(candidate) === factContentKey(target)) throw new Error('两条事实内容完全一致，无需更新')
  const duplicate = current.facts.find(f => f.id !== targetId && f.id !== candidateId
    && f.confirmationStatus !== 'REJECTED' && factContentKey(f) === factContentKey(candidate)
    && !isClearExperienceExtension(f, candidate))
  if (duplicate) throw new Error(`更新后将与事实「${duplicate.title}」内容完全重复，请先核对`)

  const oldRevision = {
    revision: target.revision, title: target.title, org: target.org, dateRange: target.dateRange,
    text: target.text, type: target.type, changedAt: nowIso(), note: `增量导入合并候选 ${candidate.id}`,
  }
  const merged: ProfileFact = {
    ...target,
    type: candidate.type,
    title: candidate.title,
    org: candidate.org,
    dateRange: candidate.dateRange,
    text: candidate.text,
    revision: target.revision + 1,
    confirmationStatus: 'CONFIRMED',
    confirmedAt: nowIso(),
    history: [...target.history, oldRevision],
    evidenceRef: target.evidenceRef.includes(candidate.evidenceRef)
      ? target.evidenceRef
      : `${target.evidenceRef}\n${candidate.evidenceRef}`,
  }
  setState(s => ({
    ...s,
    facts: s.facts.map(f => f.id === targetId
      ? merged
      : f.id === candidateId
        ? { ...f, archivedAt: nowIso(), archiveReason: 'MERGED', duplicateOfFactId: targetId }
        : f),
  }))
  return merged
}

export function deleteFact(id: string) {
  const referenced = getState().versions.some(v => v.factRefs.some(r => r.factId === id))
  if (referenced) return false
  setState(s => ({ ...s, facts: s.facts.filter(f => f.id !== id) }))
  return true
}

/* ---------- 简历文本解析 v2（本地规则，非模型）：多行合并＋未识别保留 ---------- */
export interface ResumeImportResult {
  parsed: number
  added: number
  exactDuplicatesSkipped: number
  similarForReview: number
}

export function importParsedResume(output: ParseOutput): ResumeImportResult {
  const result: ResumeImportResult = {
    parsed: output.candidates.length,
    added: 0,
    exactDuplicatesSkipped: 0,
    similarForReview: 0,
  }
  setState(s => {
    const known = [...s.facts]
    const additions: ProfileFact[] = []
    for (const candidate of output.candidates) {
      if (findExactDuplicate(known, candidate)) {
        result.exactDuplicatesSkipped += 1
        continue
      }
      const similar = known.some(fact => fact.confirmationStatus !== 'REJECTED'
        && factSimilarityKey(fact) === factSimilarityKey(candidate)
        && factContentKey(fact) !== factContentKey(candidate))
      const fact: ProfileFact = {
        id: newId('F'), revision: 1, ...candidate,
        confirmationStatus: 'PENDING', history: [],
      }
      additions.push(fact)
      known.push(fact)
      if (similar) result.similarForReview += 1
    }
    result.added = additions.length
    return additions.length ? { ...s, facts: [...s.facts, ...additions] } : s
  })
  return result
}

export function archiveDuplicateFacts(groups: { keepId: string; duplicateIds: string[] }[]): number {
  let archivedCount = 0
  setState(s => {
    const archived = new Map<string, ProfileFact>()
    for (const group of groups) {
      const keep = s.facts.find(f => f.id === group.keepId && isActiveFact(f))
      if (!keep) throw new Error('保留项不存在或已归档，请刷新后重试')
      for (const id of new Set(group.duplicateIds)) {
        if (id === keep.id) continue
        const fact = s.facts.find(f => f.id === id && isActiveFact(f))
        if (!fact) continue
        if (factContentKey(fact) !== factContentKey(keep)) {
          throw new Error('仅能归档内容完全一致的重复项；相似内容请人工编辑后再决定')
        }
        archived.set(id, {
          ...fact, archivedAt: nowIso(), archiveReason: 'DUPLICATE', duplicateOfFactId: keep.id,
        })
      }
    }
    archivedCount = archived.size
    return archived.size
      ? { ...s, facts: s.facts.map(f => archived.get(f.id) ?? f) }
      : s
  })
  return archivedCount
}

export function addUnassignedAsFact(text: string, type: FactType) {
  addFact({ type, title: text.slice(0, 40), org: '', dateRange: '', text, evidenceRef: `未归类原文（人工指定类型）：「${text}」` })
}

/* ---------- 岗位（手动录入，供独立开发；队友模块可按 Job 协议传入） ---------- */
// 07C：带外部稳定 ID 时原样保留；同一 ID 重复导入幂等，内容冲突则拒绝，不静默覆盖。
export function addJob(input: Omit<Job, 'id' | 'verified'> & { id?: string; verified?: boolean }): Job {
  const id = input.id?.trim()
  if (id) {
    const existing = getState().jobs.find(j => j.id === id)
    if (existing) {
      const same = existing.company === input.company && existing.title === input.title
        && (existing.region ?? '') === (input.region ?? '')
        && existing.jdOriginal === input.jdOriginal && (existing.sourceUrl ?? '') === (input.sourceUrl ?? '')
        && existing.verified === (input.verified ?? false) && (existing.verifiedAt ?? '') === (input.verifiedAt ?? '')
        && ((existing.isDemo === true) === (input.isDemo === true))
      if (!same) throw new Error(`岗位 ID ${id} 已存在但内容不同（含 isDemo 身份），拒绝覆盖；请核对来源或使用新 ID`)
      return existing
    }
  }
  const j: Job = { ...input, id: id || newId('J'), verified: input.verified ?? false }
  setState(s => ({ ...s, jobs: [...s.jobs, j] }))
  return j
}

/* ---------- 简历版本：确认即冻结快照＋审核内容，母版不动 ---------- */
export function createVersion(input: { name: string; jobId: string | null; lang: 'zh' | 'en'; factIds: string[]; reviewed?: ReviewedEntry[] }): ResumeVersion | { error: string } {
  const s = getState()
  if (new Set(input.factIds).size !== input.factIds.length) return { error: '同一事实被重复选择，请去重后再冻结' }
  const facts = input.factIds.map(id => s.facts.find(f => f.id === id))
  if (facts.some(f => !f)) return { error: '引用了不存在的事实' }
  if (facts.some(f => !isActiveFact(f!))) return { error: '引用了已归档事实，请重新选择' }
  const unconfirmed = facts.filter(f => f!.confirmationStatus !== 'CONFIRMED')
  if (unconfirmed.length) return { error: `含未确认事实（${unconfirmed.map(f => f!.title).join('、')}），不能进入正式版本` }
  if (new Set(facts.map(f => factContentKey(f!))).size !== facts.length) {
    return { error: '所选事实含内容完全一致的重复项，请整理后再冻结' }
  }
  if (hasClearExperienceDuplicate(facts.map(f => f!))) {
    return { error: '所选事实含同一经历的旧版与扩充版，请只在主简历保留更新后的修订后再冻结' }
  }
  const reviewed = (input.reviewed ?? []).filter(r => r.decision !== 'REJECTED' && r.finalText !== r.originalText)
  if (new Set(reviewed.map(r => r.factId)).size !== reviewed.length) {
    return { error: '同一事实存在重复审核内容，请整理后再冻结' }
  }
  const selected = new Set(input.factIds)
  for (const r of reviewed) {
    const f = facts.find(x => x!.id === r.factId)!
    const problem = !f || !selected.has(r.factId)
      ? `事实 ${r.factId} 不在本版本选择中`
      : r.revision !== f.revision
        ? `事实 ${r.factId} 修订已变化（审核 rev ${r.revision} ≠ 当前 rev ${f.revision}）`
        : r.originalText !== f.text
          ? `事实 ${r.factId} 原文已变化`
          : !r.finalText.trim()
            ? `事实 ${r.factId} 的审核文本为空`
            : ''
    if (problem) return { error: `审核内容与当前事实/版本不一致：${problem}` }
  }
  const v: ResumeVersion = {
    id: newId('V'), name: input.name, jobId: input.jobId, lang: input.lang, template: 'single-column',
    factRefs: facts.map(f => ({ factId: f!.id, revision: f!.revision })),
    contentSnapshot: facts.map(f => ({ factId: f!.id, revision: f!.revision, type: f!.type, title: f!.title, org: f!.org, dateRange: f!.dateRange, text: f!.text })),
    reviewedContent: reviewed.length ? reviewed : undefined,
    personSnapshot: { ...s.person },
    confirmedAt: nowIso(),
  }
  setState(st => ({ ...st, versions: [...st.versions, v] }))
  return v
}

/* ---------- 网申资料：明确声明「没有该经历」与导出授权 ---------- */
export function declareNone(type: FactType) {
  setState(s => ({ ...s, noneDeclarations: [...new Set([...(s.noneDeclarations ?? []), type])] }))
}

export function undeclareNone(type: FactType) {
  setState(s => ({ ...s, noneDeclarations: (s.noneDeclarations ?? []).filter(t => t !== type) }))
}

export function setContactExportAuth(authorized: boolean) {
  setState(s => ({ ...s, exportContactAuthorized: authorized }))
}

/* ---------- 申请 ---------- */
// 投递附件必须是该岗位已确认的定制版本；母版或其他岗位版本不能作为投递附件。
export function isJobVersion(versionId: string, jobId: string): boolean {
  const v = getState().versions.find(x => x.id === versionId)
  return !!v && v.jobId === jobId
}

function assertJobVersion(versionId: string | null, jobId: string) {
  if (versionId && !isJobVersion(versionId, jobId)) {
    throw new Error(`简历版本 ${versionId} 不是岗位 ${jobId} 的定制版本（母版或其他岗位版本不能作为投递附件）`)
  }
}

function demoOf(v: { isDemo?: boolean }): boolean {
  return v.isDemo === true
}

export function createApplication(jobId: string, resumeVersionId: string | null): Application {
  if (!getState().jobs.some(j => j.id === jobId)) throw new Error(`岗位 ${jobId} 不存在，拒绝创建申请`)
  assertJobVersion(resumeVersionId, jobId)
  const a: Application = {
    id: newId('A'), jobId, resumeVersionId,
    submissionState: 'NOT_SUBMITTED', progressStage: 'TO_APPLY', stageSource: 'MANUAL',
    history: [],
  }
  setState(s => ({ ...s, applications: [...s.applications, a] }))
  return a
}

// 队友投递模块按契约导入申请（CONTRACT_TEST 验证；stageSource=IMPORT 留痕）。
// 07C：外部 Application ID 原样保留；同一 ID 重复导入返回既有记录，内容冲突拒绝。
export function importApplication(input: Omit<Application, 'id' | 'isDemo' | 'history'> & { id?: string; isDemo?: boolean }): Application {
  const job = getState().jobs.find(j => j.id === input.jobId)
  if (!job) throw new Error(`岗位 ${input.jobId} 不存在，拒绝导入申请`)
  if (demoOf(job) !== (input.isDemo === true)) {
    throw new Error(`申请与岗位 ${job.id} 的 isDemo 身份不一致（申请 ${input.isDemo === true} / 岗位 ${demoOf(job)}），拒绝导入`)
  }
  if (input.resumeVersionId) {
    const v = getState().versions.find(x => x.id === input.resumeVersionId)
    if (!v) throw new Error(`简历版本 ${input.resumeVersionId} 不存在，拒绝导入申请`)
    if (v.jobId !== input.jobId) throw new Error(`简历版本 ${v.id} 不属于岗位 ${input.jobId}，拒绝导入申请`)
    // 新建版本可能未显式标记 isDemo；只有双方都给出明确身份且相反时才拒绝。
    if ((v.isDemo === true && input.isDemo !== true) || (v.isDemo === false && input.isDemo === true)) {
      throw new Error(`申请与简历版本 ${v.id} 的 isDemo 身份不一致（申请 ${input.isDemo === true} / 版本 ${demoOf(v)}），拒绝导入`)
    }
  }
  const id = input.id?.trim()
  if (id) {
    const existing = getState().applications.find(a => a.id === id)
    if (existing) {
      const same = existing.jobId === input.jobId
        && (existing.resumeVersionId ?? null) === (input.resumeVersionId ?? null)
        && existing.submissionState === input.submissionState
        && existing.progressStage === input.progressStage
        && (existing.submittedAt ?? '') === (input.submittedAt ?? '')
        && (existing.evidenceRef ?? '') === (input.evidenceRef ?? '')
        && ((existing.isDemo === true) === (input.isDemo === true))
      if (!same) throw new Error(`申请 ID ${id} 已存在但内容不同（含 isDemo 身份），拒绝覆盖；请核对来源或使用新 ID`)
      return existing
    }
  }
  const a: Application = {
    ...input, id: id || newId('A'),
    history: [{ at: nowIso(), from: 'TO_APPLY', to: input.progressStage, source: 'IMPORT', note: '按 INTEGRATION_CONTRACT 导入' }],
  }
  setState(s => ({ ...s, applications: [...s.applications, a] }))
  return a
}

// 07C：导入外部冻结版本（保留外部 ResumeVersion ID），供跨模块链路与幂等校验。
// 07D：保留来源 isDemo=true；缺失时维持既有“正式数据”兼容口径（false）。
export function importVersion(input: Omit<ResumeVersion, 'id' | 'isDemo'> & { id?: string; isDemo?: boolean }): ResumeVersion {
  if (input.jobId !== null) {
    const job = getState().jobs.find(j => j.id === input.jobId)
    if (!job) throw new Error(`岗位 ${input.jobId} 不存在，请先导入 Job`)
    if (demoOf(job) !== (input.isDemo === true)) {
      throw new Error(`简历版本与岗位 ${job.id} 的 isDemo 身份不一致（版本 ${input.isDemo === true} / 岗位 ${demoOf(job)}），拒绝导入`)
    }
  }
  const id = input.id?.trim()
  if (id) {
    const existing = getState().versions.find(v => v.id === id)
    if (existing) {
      const same = existing.name === input.name
        && existing.jobId === input.jobId
        && existing.lang === input.lang
        && existing.confirmedAt === input.confirmedAt
        && JSON.stringify(existing.factRefs) === JSON.stringify(input.factRefs)
        && JSON.stringify(existing.contentSnapshot) === JSON.stringify(input.contentSnapshot)
        && JSON.stringify(existing.reviewedContent ?? null) === JSON.stringify(input.reviewedContent ?? null)
        && JSON.stringify(existing.personSnapshot ?? null) === JSON.stringify(input.personSnapshot ?? null)
        && existing.isDemo === (input.isDemo === true)
      if (!same) throw new Error(`简历版本 ID ${id} 已存在但内容不同（含 isDemo 身份），拒绝覆盖；请核对来源或使用新 ID`)
      return existing
    }
  }
  const duplicates = duplicateFactReferences(input)
  if (duplicates.length) throw new Error(`简历版本含重复事实引用（${duplicates.join('、')}），拒绝导入`)
  if (new Set(input.contentSnapshot.map(f => factContentKey(f))).size !== input.contentSnapshot.length) {
    throw new Error('简历版本快照含内容完全一致的重复项，拒绝导入')
  }
  const v: ResumeVersion = { ...input, id: id || newId('V'), isDemo: input.isDemo === true }
  setState(s => ({ ...s, versions: [...s.versions, v] }))
  return v
}

// 自报已投 ≠ 官方回执。无回执一律 SELF_REPORTED。
export function markSelfReported(id: string, evidenceRef?: string) {
  if (evidenceRef) console.warn('自报已投不携带回执引用；如需回执证据请使用回执声明流程。')
  setState(s => ({
    ...s,
    applications: s.applications.map(a => {
      if (a.id !== id) return a
      const to: ProgressStage = a.progressStage === 'TO_APPLY' ? 'APPLIED' : a.progressStage
      return {
        ...a, submissionState: 'SELF_REPORTED', submittedAt: nowIso().slice(0, 10),
        evidenceRef: '', progressStage: to, stageSource: 'MANUAL',
        history: to !== a.progressStage ? [...a.history, { at: nowIso(), from: a.progressStage, to, source: 'MANUAL' as const, note: '自报已投' }] : a.history,
      }
    }),
  }))
}

export function setStage(id: string, to: ProgressStage, source: StageSource, note?: string) {
  setState(s => ({
    ...s,
    applications: s.applications.map(a => {
      if (a.id !== id || a.progressStage === to) return a
      return {
        ...a, progressStage: to, stageSource: source,
        history: [...a.history, { at: nowIso(), from: a.progressStage, to, source, note }],
      }
    }),
  }))
}

const STAGE_RANK: Record<ProgressStage, number> = {
  TO_APPLY: 0, APPLIED: 1, WAITING: 2, ASSESSMENT: 3, INTERVIEW: 4, OFFER: 5,
  REJECTED: 99, WITHDRAWN: 99,
}

export function canAutoAdvance(from: ProgressStage, to: ProgressStage): boolean {
  if (from === 'OFFER' || from === 'REJECTED' || from === 'WITHDRAWN') return false
  return STAGE_RANK[to] > STAGE_RANK[from]
}

export function bindVersion(applicationId: string, versionId: string) {
  const app = getState().applications.find(a => a.id === applicationId)
  if (!app) throw new Error(`申请 ${applicationId} 不存在`)
  // 07C：投递前可更换同岗位定制版本；一旦自报/回执已投，当次提交版本锁定，不可覆盖。
  if (app.submissionState !== 'NOT_SUBMITTED' || app.submittedAt) {
    throw new Error(`申请 ${applicationId} 已投递，提交时的简历版本已锁定，不能改绑；如需新版本请新建申请`)
  }
  assertJobVersion(versionId, app.jobId)
  setState(s => ({
    ...s,
    applications: s.applications.map(a => a.id === applicationId ? { ...a, resumeVersionId: versionId } : a),
  }))
}

export function markVersionDiagnosed(versionId: string) {
  if (!getState().versions.some(v => v.id === versionId)) throw new Error(`简历版本 ${versionId} 不存在`)
  setState(s => {
    const current = s.workflowProgress?.diagnosedVersionIds ?? []
    if (current.includes(versionId)) return s
    return { ...s, workflowProgress: { ...s.workflowProgress, diagnosedVersionIds: [...current, versionId] } }
  })
}

export function markJobVersionMatched(jobId: string, versionId: string) {
  const version = getState().versions.find(v => v.id === versionId)
  if (!version || (version.jobId !== null && version.jobId !== jobId)) {
    throw new Error('只能标记当前岗位版本或母版版本的匹配结果')
  }
  const key = `${jobId}:${versionId}`
  setState(s => {
    const current = s.workflowProgress?.matchedJobVersions ?? []
    if (current.includes(key)) return s
    return { ...s, workflowProgress: { ...s.workflowProgress, matchedJobVersions: [...current, key] } }
  })
}

export function markPracticeReviewed(sessionId: string) {
  setState(s => {
    const current = s.workflowProgress?.reviewedPracticeSessionIds ?? []
    if (current.includes(sessionId)) return s
    return { ...s, workflowProgress: { ...s.workflowProgress, reviewedPracticeSessionIds: [...current, sessionId] } }
  })
}

export function markExerciseReviewed(attemptId: string) {
  setState(s => {
    const current = s.workflowProgress?.reviewedExerciseAttemptIds ?? []
    if (current.includes(attemptId)) return s
    return { ...s, workflowProgress: { ...s.workflowProgress, reviewedExerciseAttemptIds: [...current, attemptId] } }
  })
}

/* ---------- 日程事件 ---------- */
export function commitDraft(draft: NoticeDraft, applicationId: string | null, title: string): RecruitmentEvent {
  const e = buildEvent(draft, applicationId, title)
  setState(s => ({ ...s, events: [...s.events, e] }))
  if (applicationId && (draft.type === 'INTERVIEW' || draft.type === 'WRITTEN_TEST' || draft.type === 'ASSESSMENT')) {
    const stage: ProgressStage = draft.type === 'INTERVIEW' ? 'INTERVIEW' : 'ASSESSMENT'
    const app = getState().applications.find(a => a.id === applicationId)
    if (app && canAutoAdvance(app.progressStage, stage)) {
      setStage(applicationId, stage, 'EVENT', `确认${draft.type === 'INTERVIEW' ? '面试' : '笔试/测评'}通知`)
    }
  }
  return e
}

export function applyReschedule(eventId: string, draft: NoticeDraft) {
  setState(s => ({ ...s, events: s.events.map(e => e.id === eventId ? rescheduleEvent(e, draft) : e) }))
}

export function applyCancel(eventId: string, reason: string) {
  setState(s => ({ ...s, events: s.events.map(e => e.id === eventId ? cancelEvent(e, reason) : e) }))
}

export function saveManualEvent(ev: RecruitmentEvent) {
  setState(s => ({ ...s, events: upsert(s.events, ev) }))
}

// 截止类事件（DEADLINE/MATERIAL）的 deadlineUtc 跟随开始时间；其他类型无 deadline。
export function deadlineForType(type: EventType, startUtc: string): string | undefined {
  return type === 'DEADLINE' || type === 'MATERIAL' ? startUtc : undefined
}

export function editEvent(eventId: string, patch: Partial<Pick<RecruitmentEvent, 'title' | 'startUtc' | 'endUtc' | 'deadlineUtc' | 'timezone' | 'link' | 'type' | 'rawTimeText'>>) {
  setState(s => ({
    ...s,
    events: s.events.map(e => {
      if (e.id !== eventId) return e
      const oldRange = `${e.startUtc}${e.endUtc ? ` – ${e.endUtc}` : ''}`
      const newRange = `${patch.startUtc ?? e.startUtc}${(patch.endUtc !== undefined ? patch.endUtc : e.endUtc) ? ` – ${patch.endUtc !== undefined ? patch.endUtc : e.endUtc}` : ''}`
      const timeChanged = patch.startUtc !== undefined || patch.endUtc !== undefined || patch.timezone !== undefined
      return {
        ...e, ...patch,
        history: [...e.history, { at: nowIso(), action: 'EDITED' as const, detail: timeChanged ? `用户手动修改：时间 ${oldRange} → ${newRange}` : '用户手动修改' }],
      }
    }),
  }))
}

/* ---------- 演示数据 ---------- */
export function removeDemoData() {
  const s = getState()
  const demoJobs = new Set(s.jobs.filter(x => x.isDemo).map(x => x.id))
  const demoVersions = new Set(s.versions.filter(x => x.isDemo).map(x => x.id))
  const demoApps = new Set(s.applications.filter(x => x.isDemo).map(x => x.id))
  const demoFacts = new Set(s.facts.filter(x => x.isDemo).map(x => `${x.id}@${x.revision}`))
  const conflicts: string[] = []
  for (const a of s.applications.filter(x => !x.isDemo)) {
    if (demoJobs.has(a.jobId)) conflicts.push(`正式申请 ${a.id} 引用演示岗位 ${a.jobId}`)
    if (a.resumeVersionId && demoVersions.has(a.resumeVersionId)) conflicts.push(`正式申请 ${a.id} 引用演示版本 ${a.resumeVersionId}`)
  }
  for (const v of s.versions.filter(x => !x.isDemo)) {
    if (v.jobId && demoJobs.has(v.jobId)) conflicts.push(`正式版本 ${v.id} 引用演示岗位 ${v.jobId}`)
    const refs = [...v.factRefs.map(r => `${r.factId}@${r.revision}`), ...v.contentSnapshot.map(f => `${f.factId}@${f.revision}`)]
    const hit = refs.find(k => demoFacts.has(k))
    if (hit) conflicts.push(`正式版本 ${v.id} 引用演示事实快照 ${hit}`)
  }
  for (const e of s.events.filter(x => !x.isDemo)) {
    if (e.applicationId && demoApps.has(e.applicationId)) conflicts.push(`正式事件 ${e.id} 引用演示申请 ${e.applicationId}`)
  }
  if (conflicts.length) {
    throw new Error(`存在正式数据引用演示数据，已整体中止删除。请先解除以下引用：\n${conflicts.join('\n')}`)
  }
  setState((st): AppState => ({
    ...st,
    facts: st.facts.filter(x => !x.isDemo),
    jobs: st.jobs.filter(x => !x.isDemo),
    versions: st.versions.filter(x => !x.isDemo),
    applications: st.applications.filter(x => !x.isDemo),
    events: st.events.filter(x => !x.isDemo),
    person: st.person.isDemo
      ? { ...st.person, name: '', email: '', phone: '', school: '', degree: '', expectedGraduation: '', jobIntention: '', isDemo: false }
      : st.person,
    demoSeeded: false,
  }))
}