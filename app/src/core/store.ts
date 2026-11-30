import { useSyncExternalStore } from 'react'
import type { AppState } from './types'
import { buildSeed, emptyState } from './seed'

// 07C：演示与个人资料使用不同 localStorage 空间；旧版单空间 key 只读保留，由用户明确选择是否迁移。
export const STORAGE_KEYS = {
  legacy: 'offerpilot.v1',
  demo: 'offerpilot.demo.v1',
  personal: 'offerpilot.personal.v1',
  mode: 'offerpilot.mode',
  legacyDecision: 'offerpilot.legacy.decision',
} as const

export type StorageMode = 'demo' | 'personal'
export type StorageIssue = {
  mode: StorageMode
  key: string
  kind: 'corrupt' | 'incompatible'
  message: string
}

let storageIssue: StorageIssue | null = null
const storageIssueListeners = new Set<() => void>()

function setStorageIssue(next: StorageIssue | null) {
  storageIssue = next
  storageIssueListeners.forEach(l => l())
}

function readRaw(key: string): string | null {
  try { return localStorage.getItem(key) } catch { return null }
}

function writeRaw(key: string, value: string): boolean {
  try {
    localStorage.setItem(key, value)
    return true
  } catch {
    return false
  }
}

type ReadResult =
  | { status: 'missing' }
  | { status: 'valid'; state: AppState }
  | { status: 'corrupt' | 'incompatible'; raw: string }

function readStateResult(key: string): ReadResult {
  const raw = readRaw(key)
  if (raw === null) return { status: 'missing' }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { status: 'corrupt', raw }
  }
  if (!parsed || typeof parsed !== 'object') return { status: 'corrupt', raw }
  const s = parsed as AppState
  if (s.version !== 1) return { status: 'incompatible', raw }
  if (!s.person || typeof s.person !== 'object'
    || !Array.isArray(s.facts) || !Array.isArray(s.jobs) || !Array.isArray(s.versions)
    || !Array.isArray(s.applications) || !Array.isArray(s.events)) {
    return { status: 'corrupt', raw }
  }
  return { status: 'valid', state: migrate(s) }
}

function writeState(key: string, s: AppState): boolean {
  return writeRaw(key, JSON.stringify(s))
}

// 全新用户默认进入空白个人空间；已有任何空间或旧版数据的用户保留原有选择。
function readMode(): StorageMode {
  const m = readRaw(STORAGE_KEYS.mode)
  if (m === 'personal' || m === 'demo') return m
  const hasExistingSpace = readRaw(STORAGE_KEYS.demo) !== null
    || readRaw(STORAGE_KEYS.personal) !== null
    || readRaw(STORAGE_KEYS.legacy) !== null
  return hasExistingSpace ? 'demo' : 'personal'
}

// v0.1 → v0.2 向后兼容迁移：补齐新增可选字段，不改动既有数据。
function migrate(s: AppState): AppState {
  return {
    ...s,
    noneDeclarations: s.noneDeclarations ?? [],
    exportContactAuthorized: s.exportContactAuthorized ?? false,
    events: s.events.map(e => e.sourceMessages ? e : {
      ...e,
      sourceMessages: [{ messageId: e.messageId, rawText: e.rawText, receivedAt: e.history[0]?.at ?? '' }],
    }),
  }
}

// 缺失才创建初始状态；已存在但损坏/不兼容时保留原 key，进入可解释的安全状态并停止写回。
function loadFor(mode: StorageMode): AppState {
  const key = mode === 'personal' ? STORAGE_KEYS.personal : STORAGE_KEYS.demo
  const result = readStateResult(key)
  if (result.status === 'valid') {
    setStorageIssue(null)
    return result.state
  }
  if (result.status === 'missing') {
    setStorageIssue(null)
    const fresh = mode === 'personal' ? emptyState() : buildSeed()
    writeState(key, fresh)
    return fresh
  }
  setStorageIssue({
    mode, key,
    kind: result.status,
    message: result.status === 'corrupt'
      ? '存储内容损坏或结构不完整，已停止自动写入。'
      : '存储版本不兼容，已停止自动读写，避免覆盖原数据。',
  })
  return emptyState()
}

let mode: StorageMode = readMode()
writeRaw(STORAGE_KEYS.mode, mode)
let state: AppState = loadFor(mode)
const listeners = new Set<() => void>()
const modeListeners = new Set<() => void>()

function activeKey(): string {
  return mode === 'personal' ? STORAGE_KEYS.personal : STORAGE_KEYS.demo
}

function persist() {
  if (storageIssue?.key === activeKey()) return
  writeState(activeKey(), state)
}

export function getState(): AppState { return state }

export function getStorageIssue(): StorageIssue | null { return storageIssue }

export function useStorageIssue(): StorageIssue | null {
  return useSyncExternalStore(subscribeStorageIssue, getStorageIssue)
}

function subscribeStorageIssue(fn: () => void) {
  storageIssueListeners.add(fn)
  return () => { storageIssueListeners.delete(fn) }
}

export function retryActiveStorage(): boolean {
  const key = activeKey()
  const result = readStateResult(key)
  if (result.status === 'valid') {
    state = result.state
    setStorageIssue(null)
    listeners.forEach(l => l())
    return true
  }
  if (result.status === 'missing') {
    state = mode === 'personal' ? emptyState() : buildSeed()
    setStorageIssue(null)
    writeState(key, state)
    listeners.forEach(l => l())
    return true
  }
  setStorageIssue({
    mode, key,
    kind: result.status,
    message: result.status === 'corrupt'
      ? '存储内容损坏或结构不完整，原数据仍未覆盖。'
      : '存储版本不兼容，原数据仍未覆盖。',
  })
  return false
}

export function setState(updater: (s: AppState) => AppState) {
  state = updater(state)
  persist()
  listeners.forEach(l => l())
}

export function subscribe(fn: () => void) {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

export function useStore(): AppState {
  return useSyncExternalStore(subscribe, getState)
}

export function getStorageMode(): StorageMode { return mode }

function subscribeMode(fn: () => void) {
  modeListeners.add(fn)
  return () => { modeListeners.delete(fn) }
}

export function useStorageMode(): StorageMode {
  return useSyncExternalStore(subscribeMode, getStorageMode)
}

export function switchStorageMode(next: StorageMode) {
  if (next === mode) return
  persist()
  mode = next
  writeRaw(STORAGE_KEYS.mode, mode)
  state = loadFor(mode)
  listeners.forEach(l => l())
  modeListeners.forEach(l => l())
}

export function resetToDemo() {
  const seeded = buildSeed()
  writeState(STORAGE_KEYS.demo, seeded)
  if (mode !== 'demo') {
    mode = 'demo'
    writeRaw(STORAGE_KEYS.mode, mode)
    modeListeners.forEach(l => l())
  }
  state = seeded
  listeners.forEach(l => l())
}

export function clearAll() {
  state = emptyState()
  persist()
  listeners.forEach(l => l())
}

export function hasNonDemoUserData(s: AppState): boolean {
  const collections = [...s.facts, ...s.jobs, ...s.versions, ...s.applications, ...s.events]
  if (collections.some(x => x.isDemo !== true)) return true
  if ((s.noneDeclarations?.length ?? 0) > 0) return true
  const personText = [s.person.name, s.person.email, s.person.phone, s.person.school, s.person.degree, s.person.expectedGraduation, s.person.jobIntention]
  return s.person.isDemo !== true && personText.some(v => v.trim() !== '')
}

/* ---------- 旧版数据：只读保留，用户明确选择后才迁移 ---------- */
export function readLegacyState(): AppState | null {
  const result = readStateResult(STORAGE_KEYS.legacy)
  return result.status === 'valid' ? result.state : null
}

export function legacyDecision(): 'migrated' | 'kept' | null {
  const v = readRaw(STORAGE_KEYS.legacyDecision)
  return v === 'migrated' || v === 'kept' ? v : null
}

export function legacyPending(): boolean {
  return !!readRaw(STORAGE_KEYS.legacy) && !legacyDecision()
}

function personalHasData(s: AppState): boolean {
  if (s.facts.length || s.jobs.length || s.versions.length || s.applications.length || s.events.length) return true
  if ((s.noneDeclarations?.length ?? 0) > 0) return true
  return [s.person.name, s.person.email, s.person.phone, s.person.school, s.person.degree, s.person.expectedGraduation, s.person.jobIntention]
    .some(v => v.trim() !== '')
}

// 迁移只带走非演示数据；演示种子不得进入个人资料或正式网申导出。
export function personalFromLegacy(s: AppState): AppState {
  const jobs = s.jobs.filter(x => x.isDemo !== true)
  const versions = s.versions.filter(v => v.isDemo !== true && (v.jobId === null || jobs.some(j => j.id === v.jobId)))
  const facts = s.facts.filter(x => x.isDemo !== true)
  const applications = s.applications.filter(a => a.isDemo !== true
    && jobs.some(j => j.id === a.jobId)
    && (!a.resumeVersionId || versions.some(v => v.id === a.resumeVersionId)))
  const applicationIds = new Set(applications.map(a => a.id))
  const events = s.events.filter(e => e.isDemo !== true && (!e.applicationId || applicationIds.has(e.applicationId)))
  const person = s.person.isDemo
    ? { ...s.person, name: '', email: '', phone: '', school: '', degree: '', expectedGraduation: '', jobIntention: '', isDemo: false }
    : s.person
  return {
    ...emptyState(),
    person,
    facts, jobs, versions, applications, events,
    noneDeclarations: s.noneDeclarations ?? [],
    exportContactAuthorized: s.exportContactAuthorized ?? false,
    demoSeeded: false,
  }
}

export function migrateLegacyToPersonal(): { imported: AppState; droppedDemo: number } {
  if (mode === 'personal') {
    throw new Error('当前已在个人模式，已禁止重复迁移；个人空间未被修改。')
  }
  const personalResult = readStateResult(STORAGE_KEYS.personal)
  if (personalResult.status === 'corrupt' || personalResult.status === 'incompatible') {
    throw new Error('个人空间读取失败，原数据未覆盖；请先恢复或核对个人存储后再迁移。')
  }
  if (personalResult.status === 'valid' && personalHasData(personalResult.state)) {
    throw new Error('个人空间已有数据，默认阻止覆盖；请保留现有个人数据或先自行备份。')
  }
  const legacyResult = readStateResult(STORAGE_KEYS.legacy)
  if (legacyResult.status !== 'valid') {
    throw new Error('旧版数据读取失败或不存在，未执行迁移；原 key 保持不变。')
  }
  const legacy = legacyResult.state
  const imported = personalFromLegacy(legacy)
  if (!writeState(STORAGE_KEYS.personal, imported)) {
    throw new Error('写入个人空间失败，未标记迁移；旧版数据仍保留。')
  }
  if (!writeRaw(STORAGE_KEYS.legacyDecision, 'migrated')) {
    throw new Error('个人数据已写入，但迁移状态标记失败；旧版数据仍保留，请核对后重试。')
  }
  switchStorageMode('personal')
  return { imported, droppedDemo: legacy.facts.filter(f => f.isDemo === true).length }
}

export function keepLegacyData() {
  writeRaw(STORAGE_KEYS.legacyDecision, 'kept')
}

let counter = 0
export function newId(prefix: string): string {
  counter += 1
  return `${prefix}-${Date.now().toString(36)}${counter.toString(36)}${Math.random().toString(36).slice(2, 5)}`
}

export function nowIso(): string { return new Date().toISOString() }