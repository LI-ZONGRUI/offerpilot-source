import { type ReactNode, useEffect, useRef, useState } from 'react'

export function Badge({ children, tone = 'muted' }: { children: ReactNode; tone?: 'ok' | 'warn' | 'bad' | 'info' | 'brand' | 'muted' }) {
  return <span className={`badge b-${tone}`}>{children}</span>
}

export function HelpTip({ label = '说明', align = 'right', children }: { label?: string; align?: 'left' | 'right'; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!open) return
    const close = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('pointerdown', close)
      document.removeEventListener('keydown', key)
    }
  }, [open])
  return (
    <span className={`help-tip${open ? ' open' : ''}`} ref={ref}>
      <button
        type="button"
        className="help-tip-btn"
        aria-label={label}
        aria-expanded={open}
        onClick={() => setOpen(v => !v)}
      >i</button>
      <span className={`help-tip-pop ${align}`} role="tooltip">{children}</span>
    </span>
  )
}

export function MoreMenu({ label = '更多', compact, children }: { label?: string; compact?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const close = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('pointerdown', close)
      document.removeEventListener('keydown', key)
    }
  }, [open])
  return (
    <div className="more-menu" ref={ref}>
      <button
        type="button"
        className={`btn sm ghost more-menu-btn${compact ? ' compact' : ''}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        title={label}
        onClick={() => setOpen(v => !v)}
      >
        <span aria-hidden="true">⋯</span>
        {!compact && <span className="more-menu-label">{label}</span>}
      </button>
      {open && (
        <div className="more-pop" role="menu" onClick={() => setOpen(false)}>
          {children}
        </div>
      )}
    </div>
  )
}

export function MoreItem({ children, onClick, danger }: { children: ReactNode; onClick?: () => void; danger?: boolean }) {
  return (
    <button type="button" role="menuitem" className={`more-item${danger ? ' danger' : ''}`} onClick={onClick}>
      {children}
    </button>
  )
}

export function DemoTag() { return <Badge tone="warn">演示数据</Badge> }

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [onClose])
  return (
    <div className="modal-mask" onClick={onClose}>
      <div className={`modal${wide ? ' wide' : ''}`} onClick={e => e.stopPropagation()}>
        <div className="row spread">
          <h3>{title}</h3>
          <button className="btn sm ghost" onClick={onClose}>关闭 ×</button>
        </div>
        {children}
      </div>
    </div>
  )
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="form-field"><span className="form-label">{label}</span>{children}</label>
}

export function Empty({ text }: { text: string }) {
  return <div className="empty">{text}</div>
}

export function navigate(hash: string) { location.hash = hash }