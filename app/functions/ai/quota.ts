export const TRIAL_REQUEST_LIMIT = 5
export const GLOBAL_BUDGET_MICROS = 10_000_000
export const QUOTA_ROW_ID = 'global'

export type AiModule = 'agent' | 'resume' | 'assessment' | 'interview'
export type RequestStatus = 'reserved' | 'completed' | 'failed'

export interface RequestEvidence {
  provider: 'deepseek'
  httpStatus?: number
  promptTokens?: number
  completionTokens?: number
  cacheHitTokens?: number
  cacheMissTokens?: number
  finishReason?: string
}

export interface QuotaRequest {
  fingerprint: string
  module: AiModule
  status: RequestStatus
  reservedMicros: number
  createdAt: string
  finishedAt?: string
  evidence?: RequestEvidence
}

export interface QuotaUser {
  claimedAt: string
  modelAuthorizedAt: string | null
  used: number
  requests: Record<string, QuotaRequest>
}

export interface QuotaState {
  version: number
  globalReservedMicros: number
  users: Record<string, QuotaUser>
}

export interface QuotaStore {
  load(): Promise<QuotaState>
  compareAndSet(expected: QuotaState, next: QuotaState): Promise<boolean>
}

export class QuotaError extends Error {
  constructor(public code: string, public status: number, message: string) {
    super(message)
    this.name = 'QuotaError'
  }
}

export function initialQuotaState(): QuotaState {
  return { version: 1, globalReservedMicros: 0, users: {} }
}

export class MemoryQuotaStore implements QuotaStore {
  private state: QuotaState

  constructor(initial?: QuotaState) {
    this.state = initial ? structuredClone(initial) : initialQuotaState()
  }

  async load(): Promise<QuotaState> {
    return structuredClone(this.state)
  }

  async compareAndSet(expected: QuotaState, next: QuotaState): Promise<boolean> {
    if (this.state.version !== expected.version) return false
    this.state = structuredClone(next)
    return true
  }
}

async function mutate(store: QuotaStore, change: (state: QuotaState) => QuotaState): Promise<QuotaState> {
  for (let attempt = 0; attempt < 32; attempt += 1) {
    const current = await store.load()
    const next = change(structuredClone(current))
    next.version = current.version + 1
    if (await store.compareAndSet(current, next)) return next
  }
  throw new QuotaError('quota_contention', 503, '额度服务繁忙，请稍后重新提交。')
}

export async function claimTrial(store: QuotaStore, userId: string): Promise<QuotaUser> {
  const state = await mutate(store, current => {
    current.users[userId] ??= {
      claimedAt: new Date().toISOString(),
      modelAuthorizedAt: null,
      used: 0,
      requests: {},
    }
    return current
  })
  return state.users[userId]
}

export type ReservationResult =
  | { kind: 'reserved'; remaining: number; globalReservedMicros: number }
  | { kind: 'existing'; status: RequestStatus; remaining: number }

export async function reserveRequest(
  store: QuotaStore,
  userId: string,
  requestId: string,
  fingerprint: string,
  module: AiModule,
  reserveMicros: number,
  requireModelAuthorization = false,
): Promise<ReservationResult> {
  let created = false
  const state = await mutate(store, current => {
    created = false
    const user = current.users[userId]
    if (!user) throw new QuotaError('trial_required', 403, '请先领取一次性免费体验。')
    const existing = user.requests[requestId]
    if (existing) {
      if (existing.fingerprint !== fingerprint || existing.module !== module) {
        throw new QuotaError('idempotency_conflict', 409, '同一请求编号不能用于不同内容。')
      }
      return current
    }
    if (requireModelAuthorization && !user.modelAuthorizedAt) {
      throw new QuotaError('consent_required', 403, '请先独立授权本次模型出站上下文。')
    }
    if (user.used >= TRIAL_REQUEST_LIMIT) {
      throw new QuotaError('trial_exhausted', 403, '本次免费体验的 5 次模型请求已用完。')
    }
    if (!Number.isSafeInteger(reserveMicros) || reserveMicros < 0) {
      throw new QuotaError('invalid_budget_config', 503, '模型预算配置无效。')
    }
    if (current.globalReservedMicros + reserveMicros > GLOBAL_BUDGET_MICROS) {
      throw new QuotaError('global_budget_exhausted', 503, '全站真实模型费用硬上限已达到，已停止供应商调用。')
    }
    user.used += 1
    created = true
    user.requests[requestId] = {
      fingerprint,
      module,
      status: 'reserved',
      reservedMicros: reserveMicros,
      createdAt: new Date().toISOString(),
    }
    current.globalReservedMicros += reserveMicros
    return current
  })
  const user = state.users[userId]
  const existing = user.requests[requestId]
  return created
    ? { kind: 'reserved', remaining: TRIAL_REQUEST_LIMIT - user.used, globalReservedMicros: state.globalReservedMicros }
    : { kind: 'existing', status: existing.status, remaining: TRIAL_REQUEST_LIMIT - user.used }
}

export async function finishRequest(
  store: QuotaStore,
  userId: string,
  requestId: string,
  status: 'completed' | 'failed',
  evidence?: RequestEvidence,
): Promise<void> {
  await mutate(store, current => {
    const request = current.users[userId]?.requests[requestId]
    if (request && request.status === 'reserved') {
      request.status = status
      request.finishedAt = new Date().toISOString()
      if (evidence) request.evidence = evidence
    }
    return current
  })
}

export async function setModelAuthorization(store: QuotaStore, userId: string, authorized: boolean): Promise<QuotaUser> {
  const state = await mutate(store, current => {
    const user = current.users[userId]
    if (!user) throw new QuotaError('trial_required', 403, '请先领取一次性免费体验。')
    user.modelAuthorizedAt = authorized ? user.modelAuthorizedAt ?? new Date().toISOString() : null
    return current
  })
  return state.users[userId]
}

export async function readQuota(store: QuotaStore, userId: string): Promise<{
  claimed: boolean
  used: number
  remaining: number
  modelAuthorized: boolean
  globalReservedMicros: number
  globalBudgetMicros: number
}> {
  const state = await store.load()
  const user = state.users[userId]
  return {
    claimed: !!user,
    modelAuthorized: !!user?.modelAuthorizedAt,
    used: user?.used ?? 0,
    remaining: user ? TRIAL_REQUEST_LIMIT - user.used : TRIAL_REQUEST_LIMIT,
    globalReservedMicros: state.globalReservedMicros,
    globalBudgetMicros: GLOBAL_BUDGET_MICROS,
  }
}
