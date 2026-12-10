import { formatDate, formatMoney } from './format'

export interface Promotion {
  id: string
  name: string
  kind: 'percent' | 'fixed' | 'promo_plan'
  value: number
  plan_id: string | null
  plan_ids: string[]
  max_uses: number | null
  uses: number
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
  if (p.kind === 'promo_plan' && !planName) return `Plan a ${formatMoney(p.value)}`
  if (p.kind === 'percent') return `${p.value}% de descuento${target}`
  if (p.kind === 'fixed') return `${formatMoney(p.value)} de descuento${target}`
  return `${planName ?? 'Plan'} a ${formatMoney(p.value)}`
}

export const promoDates = (p: Promotion) => `${formatDate(p.starts_on)} → ${formatDate(p.ends_on)}`

export const toPromotion = (row: Record<string, unknown>) =>
  ({
    ...row,
    value: Number(row.value),
    plan_ids: ((row.promotion_plans as { plan_id: string }[] | undefined) ?? []).map((x) => x.plan_id),
    max_uses: row.max_uses == null ? null : Number(row.max_uses),
    uses: 0,
  }) as Promotion

export const PROMO_SELECT = '*, promotion_plans(plan_id)'

/** Cupos restantes, o null si no tiene límite */
export const promoLeft = (p: Promotion) => (p.max_uses == null ? null : Math.max(p.max_uses - p.uses, 0))

/** Agrega los usos de cada promoción */
export async function withUsage(list: Promotion[], client: typeof import('./supabase').supabase): Promise<Promotion[]> {
  if (!list.length) return list
  const { data } = await client.from('promotion_usage').select('promotion_id, uses').in('promotion_id', list.map((p) => p.id))
  const map = new Map(((data ?? []) as { promotion_id: string; uses: number }[]).map((r) => [r.promotion_id, Number(r.uses)]))
  return list.map((p) => ({ ...p, uses: map.get(p.id) ?? 0 }))
}
