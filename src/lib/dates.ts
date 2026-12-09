// Fechas como texto AAAA-MM-DD, sin pasar por la zona horaria del navegador.

/** Hoy en Bogotá. */
export function todayBogota(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(new Date())
}

function parts(iso: string): [number, number, number] {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number)
  return [y, m, d]
}

function toIso(y: number, m: number, d: number): string {
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
}

export function addDays(iso: string, days: number): string {
  const [y, m, d] = parts(iso)
  const dt = new Date(Date.UTC(y, m - 1, d + days))
  return toIso(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate())
}

/** Mes calendario: 31 ene + 1 mes = último día de febrero (igual que PostgreSQL). */
export function addMonths(iso: string, months: number): string {
  const [y, m, d] = parts(iso)
  const total = y * 12 + (m - 1) + months
  const ny = Math.floor(total / 12)
  const nm = (total % 12) + 1
  const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate()
  return toIso(ny, nm, Math.min(d, last))
}

export function planDueDate(start: string, unit: 'months' | 'days', qty: number): string {
  return unit === 'months' ? addMonths(start, qty) : addDays(start, qty)
}

export function newKey(): string {
  return crypto.randomUUID()
}
