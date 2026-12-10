import { CountUp } from './fx'

/** Mini gráfica de tendencia (sin ejes), para los indicadores. */
export function Sparkline({ values, color = '#FFC56B', className = 'h-10 w-28' }: { values: number[]; color?: string; className?: string }) {
  const w = 112
  const h = 40
  if (values.length < 2) return <svg className={className} viewBox={`0 0 ${w} ${h}`} aria-hidden="true" />
  const max = Math.max(...values, 1)
  const step = w / (values.length - 1)
  const pts = values.map((v, i) => [i * step, h - 4 - (v / max) * (h - 8)] as const)
  const line = pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ')
  const area = `0,${h} ${line} ${w},${h}`
  const id = `sg-${color.replace('#', '')}`
  return (
    <svg className={className} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={color} stopOpacity="0.35" />
          <stop offset="1" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      <polygon points={area} fill={`url(#${id})`} />
      <polyline className="spark-line" pathLength={1} points={line} fill="none" stroke={color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
    </svg>
  )
}

/** Anillo de la meta de usuarios con degradado naranja → dorado y línea de pulso detrás. */
export function GoalRing({ value, goal }: { value: number; goal: number }) {
  const r = 84
  const c = 2 * Math.PI * r
  const pct = goal > 0 ? Math.min(value / goal, 1) : 0
  return (
    <div className="relative mx-auto aspect-square w-full max-w-64">
      <svg viewBox="0 0 200 200" className="absolute inset-0 size-full" aria-hidden="true">
        <defs>
          <linearGradient id="ring" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#F7941D" />
            <stop offset="1" stopColor="#FFC56B" />
          </linearGradient>
        </defs>
        <polyline
          className="pulse-line"
          pathLength={1}
          points="8,100 52,100 64,100 72,78 82,128 92,62 102,118 110,100 192,100"
          fill="none"
          stroke="#F7941D"
          strokeOpacity="0.22"
          strokeWidth="2"
          strokeLinejoin="round"
        />
        <circle cx="100" cy="100" r={r} fill="none" stroke="#2E2820" strokeWidth="14" />
        <circle
          className="goal-ring"
          cx="100"
          cy="100"
          r={r}
          fill="none"
          stroke="url(#ring)"
          strokeWidth="14"
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - pct)}
          transform="rotate(-90 100 100)"
          style={{ filter: 'drop-shadow(0 0 8px rgb(247 148 29 / 0.55))', ['--ring-c' as string]: c }}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
        <p className="font-display text-5xl font-bold tabular-nums"><CountUp value={value} /></p>
        <p className="text-sm text-muted">de {goal} usuarios</p>
        <p className="mt-1 text-xs text-accent">{Math.round(pct * 100)}% de la meta</p>
      </div>
    </div>
  )
}
