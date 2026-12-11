import type { BadgeTone } from '../components/ui'

export type MemberStatus = 'active' | 'expired' | 'frozen' | 'none'

export interface MemberOverview {
  id: string
  full_name: string
  phone: string
  document_type: string | null
  document_number: string | null
  birth_date: string | null
  guardian_name: string | null
  guardian_phone: string | null
  status: MemberStatus
  counts_as_active: boolean
  current_plan: string | null
  last_plan_id: string | null
  last_plan: string | null
  due_date: string | null
  days_left: number | null
  balance: number
  last_plan_is_day?: boolean
  frozen_until?: string | null
  /** Pago adelantado: el plan arranca en esta fecha */
  starts_on?: string | null
  /** Entradas de tiquetera que le quedan */
  entries_left?: number | null
}

export const STATUS_LABEL: Record<MemberStatus, string> = {
  active: 'Activo',
  expired: 'Vencido',
  frozen: 'Congelado',
  none: 'Sin membresía',
}

export const STATUS_TONE: Record<MemberStatus, BadgeTone> = {
  active: 'ok',
  expired: 'danger',
  frozen: 'accent',
  none: 'muted',
}

export const DOCUMENT_TYPES = [
  { value: 'CC', label: 'Cédula de ciudadanía' },
  { value: 'TI', label: 'Tarjeta de identidad' },
  { value: 'RC', label: 'Registro civil' },
  { value: 'CE', label: 'Cédula de extranjería' },
  { value: 'PPT', label: 'Permiso por protección temporal' },
  { value: 'PA', label: 'Pasaporte' },
]

/** Igual que la columna search_text de la base: minúsculas y sin tildes. */
export function normalizeSearch(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .trim()
}

export const onlyDigits = (v: string) => v.replace(/\D/g, '')

/** Búsqueda de usuarios igual en todas las pantallas: nombre (palabras en cualquier orden), documento, acudiente o teléfono. */
export function matchesMember(
  m: { full_name: string; phone?: string | null; document_number?: string | null; guardian_name?: string | null; guardian_phone?: string | null },
  query: string,
): boolean {
  const q = normalizeSearch(query)
  if (!q) return true
  const hay = normalizeSearch(`${m.full_name} ${m.document_number ?? ''} ${m.guardian_name ?? ''}`)
  if (q.split(/\s+/).every((w) => hay.includes(w))) return true
  const d = onlyDigits(query)
  return d.length >= 3 && [m.phone, m.guardian_phone].some((p) => !!p && p.includes(d))
}

/** Edad en años a partir de una fecha AAAA-MM-DD. */
export function ageFrom(birth: string | null): number | null {
  if (!birth) return null
  const [y, m, d] = birth.split('-').map(Number)
  const now = new Date()
  let age = now.getFullYear() - y
  if (now.getMonth() + 1 < m || (now.getMonth() + 1 === m && now.getDate() < d)) age--
  return age
}

export interface CustomField {
  id: string
  key: string
  label: string
  field_type: 'text' | 'number' | 'date' | 'boolean'
  active: boolean
  sort_order: number
}

export interface Plan {
  id: string
  name: string
  description: string
  duration_unit: 'months' | 'days'
  duration_qty: number
  price: number
  includes_coaching: boolean
  counts_as_active: boolean
  active: boolean
  sort_order: number
  /** time: por tiempo · tickets: tiquetera (entradas dentro de la vigencia) */
  kind?: 'time' | 'tickets'
  entries?: number | null
}

export function planDuration(p: Pick<Plan, 'duration_unit' | 'duration_qty'>): string {
  const n = p.duration_qty
  if (p.duration_unit === 'months') return n === 1 ? '1 mes' : `${n} meses`
  return n === 1 ? '1 día' : `${n} días`
}
