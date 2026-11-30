// 服务端 AI 状态的单一前端来源：挂载、窗口聚焦与每次 AI 调用后刷新，显示以服务端账本为准。
import { useEffect, useState } from 'react'
import { getAiStatus } from './aiClient'
import type { AiStatus } from './aiTypes'

let current: AiStatus | null = null
let loaded = false
let inflight: Promise<void> | null = null
const listeners = new Set<() => void>()

function emit() { listeners.forEach(l => l()) }

export function refreshAiStatus(): Promise<void> {
  if (inflight) return inflight
  inflight = getAiStatus()
    .then(s => { current = s; loaded = true; emit() })
    .catch(() => { loaded = true; emit() })
    .finally(() => { inflight = null })
  return inflight
}

export function useAiStatus() {
  const [snap, setSnap] = useState<{ status: AiStatus | null; loaded: boolean }>({ status: current, loaded })
  useEffect(() => {
    const l = () => setSnap({ status: current, loaded })
    listeners.add(l)
    void refreshAiStatus()
    const onFocus = () => { void refreshAiStatus() }
    window.addEventListener('focus', onFocus)
    return () => { listeners.delete(l); window.removeEventListener('focus', onFocus) }
  }, [])
  return { status: snap.status, loaded: snap.loaded, refresh: refreshAiStatus }
}