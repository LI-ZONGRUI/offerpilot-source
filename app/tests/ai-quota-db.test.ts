import { describe, expect, it } from 'vitest'
import { DatabaseQuotaStore } from '../functions/ai/quotaDb'
import { initialQuotaState, type QuotaState } from '../functions/ai/quota'

function database(initial: QuotaState | null) {
  let row: { id: string; version: number; state: QuotaState } | null = initial ? {
    id: 'global', version: initial.version, state: structuredClone(initial),
  } : null
  const table = {
    insertIfAbsent: async (
      value: { id: string; version: number; state: QuotaState },
      options: { onConflict: string },
    ) => {
      if (options.onConflict !== 'id') throw new Error('unexpected_conflict_target')
      if (!row) row = structuredClone(value)
      return { error: null }
    },
    select: () => ({
      eq: () => ({
        limit: async () => ({ error: null, data: row ? [structuredClone(row)] : [] }),
      }),
    }),
    update: (value: { version: number; state: QuotaState }) => ({
      eq: (_column: string, id: string) => ({
        eq: (_versionColumn: string, version: number) => ({
          select: async () => {
            if (!row || row.id !== id || row.version !== version) return { error: null, data: [] }
            row = { id, version: value.version, state: structuredClone(value.state) }
            return { error: null, data: [{ id }] }
          },
        }),
      }),
    }),
  }
  return { from: () => table, current: () => row }
}

describe('database quota state validation', () => {
  it('initializes the singleton row with an explicit primary-key conflict target', async () => {
    const db = database(null)
    await expect(new DatabaseQuotaStore(db).load()).resolves.toMatchObject({ version: 1 })
    expect(db.current()).toMatchObject({ id: 'global', version: 1 })
  })

  it('rejects a row whose column version disagrees with JSON state', async () => {
    const state = initialQuotaState()
    const db = database(state)
    db.current()!.version = 2
    await expect(new DatabaseQuotaStore(db).load()).rejects.toMatchObject({ code: 'quota_corrupt' })
  })

  it('rejects accounting totals that do not match request reservations', async () => {
    const state = initialQuotaState()
    state.globalReservedMicros = 1
    await expect(new DatabaseQuotaStore(database(state)).load()).rejects.toMatchObject({ code: 'quota_corrupt' })
  })

  it('rejects a user count that disagrees with idempotency records', async () => {
    const state = initialQuotaState()
    state.users['a'.repeat(64)] = {
      claimedAt: new Date().toISOString(), modelAuthorizedAt: null, used: 1, requests: {},
    }
    await expect(new DatabaseQuotaStore(database(state)).load()).rejects.toMatchObject({ code: 'quota_corrupt' })
  })
})
