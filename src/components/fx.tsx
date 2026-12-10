import { useEffect, useRef, useState } from 'react'
import { useEffectsSetting, useMotion } from '../lib/effects'
import { Card } from './ui'

/** Número que sube desde 0 hasta su valor (~0,7 s) la primera vez que aparece. */
export function CountUp({ value, format = (n) => String(Math.round(n)) }: { value: number; format?: (n: number) => string }) {
  const motion = useMotion()
  const [shown, setShown] = useState(motion ? 0 : value)
  const from = useRef(0)

  useEffect(() => {
    if (!motion) {
      setShown(value)
      return
    }
    const start = performance.now()
    const begin = from.current
    const duration = 700
    let frame = 0
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / duration)
      const eased = 1 - Math.pow(1 - t, 3)
      setShown(begin + (value - begin) * eased)
      if (t < 1) frame = requestAnimationFrame(tick)
      else from.current = value
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [value, motion])

  return <>{format(motion ? shown : value)}</>
}

/** Bloque gris con brillo que recorre, mientras cargan los datos. */
export function Skeleton({ className = '' }: { className?: string }) {
  return <div className={`skeleton ${className}`} aria-hidden="true" />
}

export function SkeletonCard({ lines = 2, className = '' }: { lines?: number; className?: string }) {
  return (
    <Card className={className}>
      <div role="status" aria-label="Cargando" className="space-y-3">
        <Skeleton className="h-4 w-1/3" />
        <Skeleton className="h-9 w-2/3" />
        {Array.from({ length: lines - 1 }, (_, i) => <Skeleton key={i} className="h-3 w-1/2" />)}
      </div>
    </Card>
  )
}

/** Interruptor "Efectos visuales" (se guarda solo en este dispositivo). */
export function EffectsToggle() {
  const [on, setOn] = useEffectsSetting()
  return (
    <Card>
      <div className="flex items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold">Efectos visuales</h2>
          <p className="text-sm text-muted">Animaciones al cargar, al pasar el cursor y al tocar. Se guarda solo en este dispositivo.</p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-label="Efectos visuales"
          onClick={() => setOn(!on)}
          className={`relative h-8 w-14 shrink-0 rounded-full border transition-colors ${on ? 'border-violet bg-violet/80' : 'border-line bg-bg'}`}
        >
          <span className={`absolute top-1 left-1 size-5.5 rounded-full bg-white shadow transition-transform duration-200 ${on ? 'translate-x-6' : ''}`} />
        </button>
      </div>
      <p className="mt-3 text-xs text-muted">Si el sistema del equipo pide reducir el movimiento, los efectos se apagan solos.</p>
    </Card>
  )
}
