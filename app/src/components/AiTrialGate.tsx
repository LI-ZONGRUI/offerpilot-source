import { useState } from 'react'
import { useAiTrial } from '../core/aiTrial'

export function AiTrialGate({ compact = false }: { compact?: boolean }) {
  const trial = useAiTrial()
  const [confirmed, setConfirmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const act = async (action: () => Promise<boolean>) => {
    setBusy(true)
    await action()
    setBusy(false)
  }
  if (!trial.quota?.claimed) {
    return (
      <div className={`notice info small${compact ? ' asst-trial' : ''}`}>
        <b>免费体验：</b>登录用户可领取一次，四个 AI 模块共享 5 次真实模型请求。普通求职功能无需登录。
        <div className="row" style={{ marginTop: 6 }}>
          <button className="btn sm primary" disabled={busy || trial.loading} onClick={() => void act(trial.claimTrial)}>
            {busy || trial.loading ? '领取中…' : '领取一次性体验'}
          </button>
        </div>
        {trial.error && <div className="bad" role="alert">{trial.error}</div>}
      </div>
    )
  }
  return (
    <div className={`notice info small${compact ? ' asst-trial' : ''}`}>
      <b>共享额度：</b>已用 {trial.quota.used}/{trial.quota.requestLimit} 次，剩余 {trial.quota.remaining} 次。
      <span> 全站最坏费用预留 ¥{trial.quota.globalReservedCny.toFixed(4)}/¥{trial.quota.globalBudgetCny.toFixed(2)}。</span>
      {!trial.quota.modelAuthorized ? (
        <>
          <label className="row" style={{ gap: 6, marginTop: 6 }}>
            <input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />
            <span>我独立授权：后续 AI 任务仅发送各自所需的最小脱敏上下文给 DeepSeek，直到我撤回；此授权不同于简历导出授权。</span>
          </label>
          <button className="btn sm primary" style={{ marginTop: 6 }} disabled={!confirmed || busy} onClick={() => void act(() => trial.authorizeModel(true))}>
            授权并启用 AI 体验
          </button>
        </>
      ) : (
        <div className="row" style={{ marginTop: 6 }}>
          <span className="ok">模型出站授权已启用</span>
          <button className="btn sm ghost" disabled={busy} onClick={() => void act(() => trial.authorizeModel(false))}>撤回授权</button>
        </div>
      )}
      {trial.error && <div className="bad" role="alert">{trial.error}</div>}
    </div>
  )
}
