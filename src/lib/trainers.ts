import { addDays, todayBogota } from './dates'
import { formatDate } from './format'

export interface ShiftRow {
  id: string
  trainer_id: string
  trainer_name: string
  clock_in: string
  clock_out: string | null
  work_date: string
  source: 'clock' | 'manual'
  status: 'active' | 'voided'
  correction_reason: string | null
  corrected_by: string | null
  corrected_at: string | null
  payroll_id: string | null
  minutes: number | null
  needs_review: boolean
}

export interface PayRate {
  id: string
  trainer_id: string
  pay_type: 'hourly' | 'salary'
  hourly_rate: number | null
  monthly_salary: number | null
  valid_from: string
}

export interface PayrollRow {
  id: string
  trainer_id: string
  trainer_name: string
  period_start: string
  period_end: string
  pay_type: 'hourly' | 'salary'
  total_minutes: number
  amount: number
  status: 'active' | 'voided'
  void_reason: string | null
  confirmed_at: string
}

export const PAY_TYPE_LABEL = { hourly: 'Por horas', salary: 'Sueldo fijo' } as const

/** Primer día de la quincena que contiene la fecha (1 o 16). */
export function fortnightStart(iso: string): string {
  return `${iso.slice(0, 8)}${Number(iso.slice(8, 10)) <= 15 ? '01' : '16'}`
}

export function fortnightEnd(start: string): string {
  if (start.endsWith('-01')) return `${start.slice(0, 8)}15`
  const [y, m] = start.split('-').map(Number)
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate()
  return `${start.slice(0, 8)}${String(last).padStart(2, '0')}`
}

export const prevFortnight = (start: string) => fortnightStart(addDays(start, -1))
export const nextFortnight = (start: string) => addDays(fortnightEnd(start), 1)
export const currentFortnight = () => fortnightStart(todayBogota())
export const fortnightLabel = (start: string) => `${formatDate(start)} – ${formatDate(fortnightEnd(start))}`

/** 450 → "7 h 30 min" */
export function formatHours(minutes: number | null | undefined): string {
  if (minutes === null || minutes === undefined) return '—'
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  if (h === 0) return `${m} min`
  return m ? `${h} h ${m} min` : `${h} h`
}

/** Timestamp → valor para <input type="datetime-local"> en hora de Bogotá */
export function toBogotaInput(ts: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Bogota', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(ts))
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? ''
  return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}`
}

/** Valor de <input type="datetime-local"> (hora de Bogotá, UTC−5 sin horario de verano) → ISO */
export const fromBogotaInput = (v: string) => `${v}:00-05:00`

export const toShift = (r: Record<string, unknown>) => r as unknown as ShiftRow
export const toRate = (r: Record<string, unknown>) =>
  ({ ...r, hourly_rate: r.hourly_rate === null ? null : Number(r.hourly_rate), monthly_salary: r.monthly_salary === null ? null : Number(r.monthly_salary) }) as PayRate
export const toPayroll = (r: Record<string, unknown>) => ({ ...r, amount: Number(r.amount) }) as PayrollRow
