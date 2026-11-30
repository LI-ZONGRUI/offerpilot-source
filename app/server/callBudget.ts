// 真实模型调用预算：先持久化占位再请求；失败/超时不退还，重启不清零。
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'

interface UsageLedger {
  used: number
  updatedAt: string
}

export interface BudgetSnapshot {
  used: number
  limit: number
  remaining: number
  loadError: string | null
}

export class CallBudget {
  private used = 0
  private loadError: string | null = null

  constructor(private readonly file: string, private readonly limit: number) {
    this.load()
  }

  private load() {
    if (!existsSync(this.file)) return
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf-8')) as Partial<UsageLedger>
      if (!Number.isInteger(parsed.used) || Number(parsed.used) < 0) throw new Error('invalid usage ledger')
      this.used = Math.min(Number(parsed.used), this.limit)
    } catch {
      // 账本损坏/不可读时失败关闭，避免重置计数后自动超额。
      this.used = this.limit
      this.loadError = '调用计数文件损坏或不可读；已失败关闭，请人工核对'
    }
  }

  private persist(next: number) {
    const ledger: UsageLedger = { used: next, updatedAt: new Date().toISOString() }
    const temp = `${this.file}.tmp-${process.pid}`
    writeFileSync(temp, `${JSON.stringify(ledger)}\n`, { mode: 0o600 })
    renameSync(temp, this.file)
  }

  tryReserve(): boolean {
    if (this.used >= this.limit) return false
    const next = this.used + 1
    try {
      this.persist(next)
    } catch {
      this.loadError = '调用计数无法持久化；已失败关闭，未发送模型请求'
      return false
    }
    this.used = next
    return true
  }

  snapshot(): BudgetSnapshot {
    return {
      used: this.used,
      limit: this.limit,
      remaining: Math.max(0, this.limit - this.used),
      loadError: this.loadError,
    }
  }
}