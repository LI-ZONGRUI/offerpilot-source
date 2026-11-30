import { describe, expect, it } from 'vitest'
import {
  GLOBAL_BUDGET_MICROS,
  MemoryQuotaStore,
  QuotaError,
  TRIAL_REQUEST_LIMIT,
  claimTrial,
  readQuota,
  reserveRequest,
  setModelAuthorization,
} from '../functions/ai/quota'

describe('AI trial quota', () => {
  it('claims once and never resets on repeated claim', async () => {
    const store = new MemoryQuotaStore()
    const first = await claimTrial(store, 'user-1')
    await reserveRequest(store, 'user-1', 'r1', 'fp1', 'agent', 0)
    const second = await claimTrial(store, 'user-1')
    expect(second.claimedAt).toBe(first.claimedAt)
    expect(second.used).toBe(1)
  })

  it('shares five requests across all four modules', async () => {
    const store = new MemoryQuotaStore()
    await claimTrial(store, 'user-1')
    const modules = ['agent', 'resume', 'assessment', 'interview', 'agent'] as const
    for (let i = 0; i < modules.length; i += 1) {
      await reserveRequest(store, 'user-1', `r-${i}`, `fp-${i}`, modules[i], 0)
    }
    await expect(reserveRequest(store, 'user-1', 'r-5', 'fp-5', 'interview', 0)).rejects.toMatchObject({ code: 'trial_exhausted' })
    expect((await readQuota(store, 'user-1')).remaining).toBe(0)
  })

  it('serializes concurrent reservations so one user cannot exceed five', async () => {
    const store = new MemoryQuotaStore()
    await claimTrial(store, 'user-1')
    const results = await Promise.allSettled(Array.from({ length: 20 }, (_, i) =>
      reserveRequest(store, 'user-1', `r-${i}`, `fp-${i}`, 'agent', 0)))
    expect(results.filter(x => x.status === 'fulfilled')).toHaveLength(TRIAL_REQUEST_LIMIT)
    expect((await readQuota(store, 'user-1')).used).toBe(5)
  })

  it('stops reservations at the global RMB 10 hard cap', async () => {
    const store = new MemoryQuotaStore()
    await claimTrial(store, 'user-1')
    await claimTrial(store, 'user-2')
    const reservation = 2_000_000
    for (let i = 0; i < 5; i += 1) {
      await reserveRequest(store, i < 3 ? 'user-1' : 'user-2', `r-${i}`, `fp-${i}`, 'agent', reservation)
    }
    await expect(reserveRequest(store, 'user-2', 'r-5', 'fp-5', 'interview', reservation)).rejects.toMatchObject({ code: 'global_budget_exhausted' })
    expect((await readQuota(store, 'user-2')).globalReservedMicros).toBe(GLOBAL_BUDGET_MICROS)
  })

  it('checks model authorization inside the atomic reservation', async () => {
    const store = new MemoryQuotaStore()
    await claimTrial(store, 'user-1')
    await expect(reserveRequest(store, 'user-1', 'r-auth1', 'fp1', 'agent', 100, true)).rejects.toMatchObject({ code: 'consent_required' })
    await setModelAuthorization(store, 'user-1', true)
    await expect(reserveRequest(store, 'user-1', 'r-auth1', 'fp1', 'agent', 100, true)).resolves.toMatchObject({ kind: 'reserved' })
    await setModelAuthorization(store, 'user-1', false)
    await expect(reserveRequest(store, 'user-1', 'r-auth2', 'fp2', 'agent', 100, true)).rejects.toMatchObject({ code: 'consent_required' })
    expect((await readQuota(store, 'user-1')).used).toBe(1)
  })

  it('does not consume twice for an identical idempotent submission', async () => {
    const store = new MemoryQuotaStore()
    await claimTrial(store, 'user-1')
    const first = await reserveRequest(store, 'user-1', 'same', 'fp', 'agent', 100)
    const second = await reserveRequest(store, 'user-1', 'same', 'fp', 'agent', 100)
    expect(first.kind).toBe('reserved')
    expect(second.kind).toBe('existing')
    expect((await readQuota(store, 'user-1')).used).toBe(1)
    await expect(reserveRequest(store, 'user-1', 'same', 'changed', 'agent', 100)).rejects.toBeInstanceOf(QuotaError)
  })
})
