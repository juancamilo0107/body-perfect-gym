import { useEffect, useState, type FormEvent } from 'react'
import { addDays, newKey, todayBogota } from '../lib/dates'
import { formatMoney } from '../lib/format'
import type { Plan } from '../lib/members'
import { rpcMessage, type PaymentMethod } from '../lib/sales'
import { supabase } from '../lib/supabase'
import { Field, Modal, Notice } from './ui'

export interface PaidPlanDraft {
  planId: string
  due: string
  methodId: string
  amount: string
  paidOn: string
}

export const emptyPaidPlan = (): PaidPlanDraft => ({ planId: '', due: '', methodId: '', amount: '', paidOn: todayBogota() })

const digits = (v: string) => v.replace(/\D/g, '')

/** Botones grandes para escoger el medio de pago (Efectivo, Nequi…) */
export function MethodPicker({ methods, value, onChange }: { methods: PaymentMethod[]; value: string; onChange: (id: string) => void }) {
  return (
    <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Medio de pago">
      {methods.map((m) => {
        const on = m.id === value
        return (
          <button
            key={m.id}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onChange(m.id)}
            className={`min-h-11 flex-1 rounded-xl border px-4 font-semibold transition ${
              on ? 'border-brand bg-brand/20 text-ink' : 'border-line bg-bg/60 text-muted hover:text-ink'
            }`}
          >
            {m.name}
          </button>
        )
      })}
    </div>
  )
}

/** Plan pagado antes del sistema: plan, vencimiento y cómo se pagó. */
export function PaidPlanFields({ draft, onChange, optional }: { draft: PaidPlanDraft; onChange: (d: PaidPlanDraft) => void; optional?: boolean }) {
  const [plans, setPlans] = useState<Plan[]>([])
  const [methods, setMethods] = useState<PaymentMethod[]>([])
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
  const set = (patch: Partial<PaidPlanDraft>) => onChange({ ...draft, ...patch })
  const expired = draft.due && draft.due <= todayBogota()
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Field label="Plan">
        <select
          className="input"
          value={draft.planId}
          onChange={(e) => set({ planId: e.target.value, amount: String(plans.find((p) => p.id === e.target.value)?.price ?? draft.amount) })}
        >
          {plans.map((p) => <option key={p.id} value={p.id}>{p.name} · {formatMoney(p.price)}</option>)}
        </select>
      </Field>
      <Field
        label={optional ? 'Se le vence el (opcional)' : 'Se le vence el'}
        hint={expired ? 'Esta fecha ya pasó: quedará como vencido.' : 'Día en que debe volver a pagar.'}
      >
        <input className="input" type="date" value={draft.due} onChange={(e) => set({ due: e.target.value })} />
      </Field>
      <div className="md:col-span-2">
        <span className="label">¿Cómo pagó?</span>
        <MethodPicker methods={methods} value={draft.methodId} onChange={(id) => set({ methodId: id })} />
      </div>
      <Field label="Valor pagado" hint="Pon 0 si no pagó (cortesía o canje).">
        <input className="input money" inputMode="numeric" value={draft.amount ? Number(draft.amount).toLocaleString('es-CO') : ''} onChange={(e) => set({ amount: digits(e.target.value) })} placeholder="0" />
      </Field>
      <Field label="Día en que pagó" hint="No entra al conteo de la caja de hoy, pero sí a los totales de Efectivo y Nequi.">
        <input className="input" type="date" min={addDays(todayBogota(), -120)} max={todayBogota()} value={draft.paidOn} onChange={(e) => set({ paidOn: e.target.value })} />
      </Field>
    </div>
  )
}

export async function savePaidPlan(memberId: string, d: PaidPlanDraft, key = newKey()): Promise<string | null> {
  const amount = Number(d.amount) || 0
  const { error } = await supabase.rpc('load_paid_plan', {
    p_idempotency_key: key,
    p_member_id: memberId,
    p_plan_id: d.planId,
    p_due_date: d.due,
    p_method_id: amount > 0 ? d.methodId : null,
    p_amount: amount,
    p_paid_on: d.paidOn || null,
  })
  return error ? rpcMessage(error) : null
}

export function PaidPlanModal({ memberId, onClose, onDone }: { memberId: string; onClose: () => void; onDone: () => void }) {
  const [draft, setDraft] = useState<PaidPlanDraft>(emptyPaidPlan)
  const [key] = useState(newKey)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!draft.due) return setError('Escribe la fecha en que se le vence lo que ya pagó.')
    if (Number(draft.amount) > 0 && !draft.methodId) return setError('Escoge cómo pagó.')
    setBusy(true)
    const err = await savePaidPlan(memberId, draft, key)
    setBusy(false)
    if (err) return setError(err)
    onDone()
  }

  return (
    <Modal title="Cargar plan ya pagado" open onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <p className="text-sm text-muted">Para clientes que pagaron antes de usar el sistema. Si paga hoy, usa Cobrar.</p>
        <PaidPlanFields draft={draft} onChange={setDraft} />
        {error && <Notice kind="error">{error}</Notice>}
        <button className="btn-primary w-full" disabled={busy}>{busy ? 'Guardando…' : 'Guardar'}</button>
      </form>
    </Modal>
  )
}
