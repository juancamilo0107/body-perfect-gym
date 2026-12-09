const moneyFormatter = new Intl.NumberFormat('es-CO', {
  style: 'currency',
  currency: 'COP',
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
})

/** $60.000 */
export function formatMoney(value: number | string | null | undefined): string {
  const n = typeof value === 'string' ? Number(value) : value
  if (n === null || n === undefined || Number.isNaN(n)) return '—'
  return moneyFormatter.format(n).replace(/\s/g, '')
}

/** 2026-12-07 → 7 dic 2026 (sin pasar por la zona del navegador) */
export function formatDate(isoDate: string | null | undefined): string {
  if (!isoDate) return '—'
  const [y, m, d] = isoDate.slice(0, 10).split('-').map(Number)
  const months = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic']
  return `${d} ${months[m - 1]} ${y}`
}

/** "15:00" → "3:00 p. m." */
export function formatTime(hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number)
  if (h === 12 && m === 0) return '12:00 m.'
  const suffix = h < 12 ? 'a. m.' : 'p. m.'
  const h12 = h % 12 === 0 ? 12 : h % 12
  return `${h12}:${String(m).padStart(2, '0')} ${suffix}`
}

/** Hora de un timestamp en Bogotá: "3:05 p. m." */
export function formatClock(ts: string): string {
  const hhmm = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Bogota', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(ts))
  return formatTime(hhmm)
}

/** Fecha y hora de un timestamp en Bogotá */
export function formatDateTime(ts: string): string {
  const d = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(new Date(ts))
  return `${formatDate(d)}, ${formatClock(ts)}`
}
