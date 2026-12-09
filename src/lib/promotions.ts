import { formatDate, formatMoney } from './format'

export interface Promotion {
  id: string
  name: string
  kind: 'percent' | 'fixed' | 'promo_plan'
  value: number
  plan_id: string | null
  starts_on: string
  ends_on: string
  active: boolean
}

export const KIND_LABEL: Record<Promotion['kind'], string> = {
  percent: 'Porcentaje',
  fixed: 'Valor fijo',
  promo_plan: 'Plan promocional',
}

export function promoDetail(p: Promotion, planName?: string): string {
  const target = planName ? ` en ${planName}` : ''
  if (p.kind === 'percent') return `${p.value}% de descuento${target}`
  if (p.kind === 'fixed') return `${formatMoney(p.value)} de descuento${target}`
  return `${planName ?? 'Plan'} a ${formatMoney(p.value)}`
}

export const promoDates = (p: Promotion) => `${formatDate(p.starts_on)} → ${formatDate(p.ends_on)}`

export const toPromotion = (row: Record<string, unknown>) => ({ ...row, value: Number(row.value) }) as Promotion
