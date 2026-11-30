import {
  GLOBAL_BUDGET_MICROS,
  QUOTA_ROW_ID,
  TRIAL_REQUEST_LIMIT,
  QuotaError,
  QuotaState,
  QuotaStore,
  initialQuotaState,
} from './quota.ts'

const HASH = /^[a-f0-9]{64}$/
const REQUEST_ID = /^[A-Za-z0-9_-]{8,80}$/
const MODULES = new Set(['agent', 'resume', 'assessment', 'interview'])
const STATUSES = new Set(['reserved', 'completed', 'failed'])

function isTime(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value))
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function validState(value: unknown): value is QuotaState {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const state = value as QuotaState
  if (!Number.isSafeInteger(state.version) || state.version <= 0) return false
  if (!isCount(state.globalReservedMicros) || state.globalReservedMicros > GLOBAL_BUDGET_MICROS) return false
  if (!state.users || typeof state.users !== 'object' || Array.isArray(state.users)) return false
  let reservedTotal = 0
  for (const [userId, user] of Object.entries(state.users)) {
    if (!HASH.test(userId) || !user || typeof user !== 'object' || Array.isArray(user)) return false
    if (!isTime(user.claimedAt) || (user.modelAuthorizedAt !== null && !isTime(user.modelAuthorizedAt))) return false
    if (!isCount(user.used) || user.used > TRIAL_REQUEST_LIMIT) return false
    if (!user.requests || typeof user.requests !== 'object' || Array.isArray(user.requests)) return false
    const requests = Object.values(user.requests)
    if (requests.length !== user.used) return false
    for (const [requestId, request] of Object.entries(user.requests)) {
      if (!REQUEST_ID.test(requestId) || !request || typeof request !== 'object' || Array.isArray(request)) return false
      if (!HASH.test(request.fingerprint) || !MODULES.has(request.module) || !STATUSES.has(request.status)) return false
      if (!isCount(request.reservedMicros) || request.reservedMicros <= 0 || !isTime(request.createdAt)) return false
      if (request.finishedAt !== undefined && !isTime(request.finishedAt)) return false
      if (request.status === 'reserved' && request.finishedAt !== undefined) return false
      if (request.status !== 'reserved' && !isTime(request.finishedAt)) return false
      if (request.evidence !== undefined) {
        const evidence = request.evidence
        if (!evidence || evidence.provider !== 'deepseek') return false
        if (evidence.httpStatus !== undefined && (!isCount(evidence.httpStatus) || evidence.httpStatus < 100 || evidence.httpStatus > 599)) return false
        for (const count of [evidence.promptTokens, evidence.completionTokens, evidence.cacheHitTokens, evidence.cacheMissTokens]) {
          if (count !== undefined && !isCount(count)) return false
        }
        if (evidence.finishReason !== undefined && (typeof evidence.finishReason !== 'string' || evidence.finishReason.length > 80)) return false
      }
      reservedTotal += request.reservedMicros
    }
  }
  return reservedTotal === state.globalReservedMicros
}

export class DatabaseQuotaStore implements QuotaStore {
  constructor(private db: any) {}

  async load(): Promise<QuotaState> {
    const initial = initialQuotaState()
    const inserted = await this.db.from('ai_quota_state').insertIfAbsent({
      id: QUOTA_ROW_ID,
      version: initial.version,
      state: initial,
    }, { onConflict: 'id' })
    if (inserted.error) throw new QuotaError('quota_unavailable', 503, '额度服务暂不可用。')
    const result = await this.db.from('ai_quota_state')
      .select('version,state')
      .eq('id', QUOTA_ROW_ID)
      .limit(1)
    if (result.error) throw new QuotaError('quota_unavailable', 503, '额度服务暂不可用。')
    const row = result.data?.[0]
    if (!row || !validState(row.state) || Number(row.version) !== row.state.version) {
      throw new QuotaError('quota_corrupt', 503, '额度服务状态异常。')
    }
    return { ...row.state, version: Number(row.version) }
  }

  async compareAndSet(expected: QuotaState, next: QuotaState): Promise<boolean> {
    const result = await this.db.from('ai_quota_state')
      .update({ version: next.version, state: next })
      .eq('id', QUOTA_ROW_ID)
      .eq('version', expected.version)
      .select('id')
    if (result.error) throw new QuotaError('quota_unavailable', 503, '额度服务暂不可用。')
    return (result.data?.length ?? 0) === 1
  }
}
