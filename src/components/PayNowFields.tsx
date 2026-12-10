import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useOpenSession } from '../lib/cash'
import { addDays, newKey, planDueDate, todayBogota } from '../lib/dates'
import { formatDate, formatMoney } from '../lib/format'
import type { Plan } from '../lib/members'
import { rpcMessage, type PaymentMethod } from '../lib/sales'
import { supabase } from '../lib/supabase'
import { MethodPicker } from './PaidPlanModal'
import { Field, Notice } from './ui'

export interface PayNowDraft {
  planId: string
  startDate: string
  methodId: string
  amount: string
}

export const emptyPayNow = (): PayNowDraft => ({ planId: '', startDate: todayBogota(), methodId: '', amount: '' })

const digits = (v: string) => v.replace(/\D/g, '')

/** Cobro al crear el usuario: plan, inicio, medio de pago y valor. */
export function PayNowFields({ draft, onChange, onCashReady }: { draft: PayNowDraft; onChange: (d: PayNowDraft) => void; onCashReady: (open: boolean) => void }) {
  const [plans, setPlans] = useState<Plan[]>([])
  const [methods, setMethods] = useState<PaymentMethod[]>([])
  const { session } = useOpenSession()
  useEffect(() => {
    if (session !== undefined) onCashReady(!!session)
  }, [session, onCashReady])
  useEffect(() => {
    Promise.all([
      supabase.from('plans').select('*').eq('active', true).order('sort_order'),
      supabase.from('payment_methods').select('*').eq('active', true).order('sort_order'),
    ]).then(([p, m]) => {
      const list = (p.data ?? []).map((x) => ({ ...x, price: Number(x.price) })) as Plan[]
      const ms = (m.data ?? []) as PaymentMethod[]
      setPlans(list)
      setMethods(ms)
      const def = list.find((x) => x.id === draft.planId) ?? list.find((x) => x.name === 'Mensualidad sin asesoría') ?? list[0]
      const cash = ms.find((x) => x.is_cash) ?? ms[0]
      onChange({ ...draft, planId: def?.id ?? '', amount: draft.amount || String(def?.price ?? ''), methodId: draft.methodId || cash?.id || '' })
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const set = (patch: Partial<PayNowDraft>) => onChange({ ...draft, ...patch })
  const plan = plans.find((p) => p.id === draft.planId)
  const start = draft.startDate || todayBogota()
  const due = plan ? planDueDate(start, plan.duration_unit, plan.duration_qty) : ''
  const amount = Number(draft.amount) || 0
  const pending = plan ? Math.max(plan.price - amount, 0) : 0

  return (
    <div className="space-y-4">
      {session === null && (
        <Notice kind="error">
          No hay caja abierta. <Link to="/caja" className="font-semibold underline">Abre la caja</Link> para poder cobrar, o escoge “Después”.
        </Notice>
      )}
      <div className="grid gap-4 md:grid-cols-2">
        <Field label="Plan">
          <select className="input" value={draft.planId} onChange={(e) => set({ planId: e.target.value, amount: String(plans.find((p) => p.id === e.target.value)?.price ?? draft.amount) })}>
            {plans.map((p) => (
              <option key={p.id} value={p.id}>{p.name} · {formatMoney(p.price)}</option>
            ))}
          </select>
        </Field>
        <Field label="Fecha de inicio" hint={plan ? `Vence el ${formatDate(due)}${plan.kind === 'tickets' && plan.entries ? ` · ${plan.entries} entradas` : ''}` : undefined}>
          <input className="input" type="date" min={addDays(todayBogota(), -60)} max={addDays(todayBogota(), 90)} value={start} onChange={(e) => set({ startDate: e.target.value })} />
        </Field>
        <div className="md:col-span-2">
          <span className="label">¿Cómo paga?</span>
          <MethodPicker methods={methods} value={draft.methodId} onChange={(id) => set({ methodId: id })} />
        </div>
        <Field label="Valor que paga" hint={pending > 0 ? `Queda debiendo ${formatMoney(pending)}.` : 'Pago completo.'}>
          <input className="input money" inputMode="numeric" value={draft.amount ? Number(draft.amount).toLocaleString('es-CO') : ''} onChange={(e) => set({ amount: digits(e.target.value) })} placeholder="0" />
        </Field>
      </div>
    </div>
  )
}

/** Crea la venta del plan. Devuelve el id de la venta o un mensaje de error. */
export async function payNow(memberId: string, d: PayNowDraft, key = newKey()): Promise<{ saleId?: string; error?: string }> {
  const amount = Number(d.amount) || 0
  const { data, error } = await supabase.rpc('create_sale', {
    p_idempotency_key: key,
    p_member_id: memberId,
    p_items: [{ plan_id: d.planId, periods: 1 }],
    p_payments: amount > 0 ? [{ method_id: d.methodId, amount }] : [],
    p_discount: 0,
    p_discount_reason: null,
    p_notes: '',
    p_promotion_id: null,
    p_authorization_id: null,
    p_stock_authorization_id: null,
    p_start_date: d.startDate && d.startDate !== todayBogota() ? d.startDate : null,
  })
  return error ? { error: rpcMessage(error) } : { saleId: data as string }
}
