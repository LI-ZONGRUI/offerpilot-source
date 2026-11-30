import { useEffect, useState } from 'react'
import { claimAiTrial, getAiQuota, setAiConsent } from './aiClient'
import type { AiGatewayMeta, AiModule, AiQuota, AiTrialResponse } from './aiTypes'

let quota: AiQuota | null = null
let error = ''
let loading = false
const listeners = new Set<() => void>()
const emit = () => listeners.forEach(listener => listener())

function apply(response: AiTrialResponse) {
  quota = response.quota
  error = ''
  emit()
}

async function refresh(): Promise<boolean> {
  if (loading) return !!quota
  loading = true
  emit()
  const result = await getAiQuota()
  loading = false
  if (result.ok) apply(result.data)
  else error = result.error
  emit()
  return result.ok
}

export async function claimTrial(): Promise<boolean> {
  loading = true
  error = ''
  emit()
  const result = await claimAiTrial()
  loading = false
  if (result.ok) apply(result.data)
  else error = result.error
  emit()
  return result.ok
}

export async function authorizeModel(authorized: boolean): Promise<boolean> {
  const result = await setAiConsent(authorized)
  if (!result.ok) { error = result.error; emit(); return false }
  await refresh()
  return true
}

export function trialMeta(module: AiModule): AiGatewayMeta {
  if (!quota) throw new Error('请先领取一次性免费体验。')
  return { module, quota }
}

export function consumeQuota(next: AiQuota | undefined) {
  if (next) { quota = next; emit() }
}

export function useAiTrial(enabled = true) {
  const [snapshot, setSnapshot] = useState({ quota, error, loading })
  useEffect(() => {
    if (!enabled) return
    const listener = () => setSnapshot({ quota, error, loading })
    listeners.add(listener)
    void refresh()
    return () => { listeners.delete(listener) }
  }, [enabled])
  return { ...snapshot, refresh, claimTrial, authorizeModel }
}
