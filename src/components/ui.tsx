import { useEffect, useState, type InputHTMLAttributes, type ReactNode } from 'react'
import { Icon } from './Icon'

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-2xl font-bold sm:text-3xl">{title}</h1>
        {subtitle && <p className="mt-1 text-muted">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  )
}

export function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <section className={`glass fx-card p-5 ${className}`}>{children}</section>
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="block">
      <span className="label">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-muted">{hint}</span>}
    </label>
  )
}

export function Notice({ kind, children }: { kind: 'error' | 'ok' | 'info'; children: ReactNode }) {
  const styles = {
    error: 'border-danger/50 bg-danger/10 text-danger',
    ok: 'border-ok/50 bg-ok/10 text-ok',
    info: 'border-accent/40 bg-accent/10 text-accent',
  }[kind]
  return (
    <div role={kind === 'error' ? 'alert' : 'status'} className={`rounded-xl border px-4 py-3 text-sm ${styles}`}>
      {children}
    </div>
  )
}

export function Modal({
  title,
  open,
  onClose,
  children,
}: {
  title: string
  open: boolean
  onClose: () => void
  children: ReactNode
}) {
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!open) return null
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-0 backdrop-blur-sm sm:items-center sm:p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="glass max-h-[92dvh] w-full overflow-y-auto rounded-b-none p-5 sm:max-w-lg sm:rounded-2xl"
        style={{ background: 'rgb(22 19 15 / 0.96)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between gap-3">
          <h2 className="text-xl font-semibold">{title}</h2>
          <button type="button" className="btn-ghost size-11 p-0" onClick={onClose} aria-label="Cerrar">
            <Icon name="x" />
          </button>
        </div>
        {children}
      </div>
    </div>
  )
}

export function Spinner({ label = 'Cargando…' }: { label?: string }) {
  return (
    <div className="flex items-center gap-3 p-6 text-muted" role="status">
      <span className="size-5 animate-spin rounded-full border-2 border-brand border-t-transparent" />
      {label}
    </div>
  )
}

export type BadgeTone = 'muted' | 'ok' | 'danger' | 'brand' | 'accent' | 'warn'

export function Badge({ children, tone = 'muted' }: { children: ReactNode; tone?: BadgeTone }) {
  const styles = {
    muted: 'border-line text-muted',
    ok: 'border-ok/40 text-ok bg-ok/10',
    danger: 'border-danger/40 text-danger bg-danger/10',
    brand: 'border-brand/50 text-brand bg-brand/10',
    accent: 'border-accent/40 text-accent bg-accent/10',
    warn: 'border-warn/40 text-warn bg-warn/10',
  }[tone]
  return <span className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold ${styles}`}>{children}</span>
}

/** Saldo pendiente en rojo, marcado como "Pendiente". No muestra nada si es 0. */
export function PendingBalance({ amount, className = '' }: { amount: number; className?: string }) {
  if (!amount || amount <= 0) return null
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full border border-danger/50 bg-danger/10 px-2.5 py-0.5 text-xs font-bold text-danger ${className}`}>
      Pendiente <span className="money">{new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 }).format(amount).replace(/\s/g, '')}</span>
    </span>
  )
}

export function EmptyState({ children }: { children: ReactNode }) {
  return <p className="px-2 py-8 text-center text-muted">{children}</p>
}

/** Campo de contraseña con el ojito para ver lo que se escribe */
export function PasswordInput({ className = 'input', ...props }: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>) {
  const [show, setShow] = useState(false)
  return (
    <div className="relative">
      <input {...props} type={show ? 'text' : 'password'} className={`${className} pr-12`} autoCapitalize="none" autoCorrect="off" spellCheck={false} />
      <button
        type="button"
        className="absolute inset-y-0 right-0 grid w-11 place-items-center text-muted hover:text-ink"
        onClick={() => setShow((v) => !v)}
        aria-label={show ? 'Ocultar contraseña' : 'Mostrar contraseña'}
        aria-pressed={show}
      >
        <Icon name={show ? 'eyeOff' : 'eye'} className="size-5" />
      </button>
    </div>
  )
}
