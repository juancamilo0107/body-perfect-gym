import { useEffect, useState, type FormEvent } from 'react'
import { planDueDate } from '../lib/dates'
import { formatDate, formatMoney } from '../lib/format'
import type { Plan } from '../lib/members'
import { rpcMessage } from '../lib/sales'
import { supabase } from '../lib/supabase'
import { Field, Modal, Notice } from './ui'

interface Current {
  id: string
  plan_name: string
  plan_price: number
  start_date: string
  due_date: string
  source: string
}

/** Corrige el plan de una membresía mal registrada. La plata cobrada no cambia. */
export function ChangePlanModal({ membership, onClose, onDone }: { membership: Current; onClose: () => void; onDone: () => void }) {
  const [plans, setPlans] = useState<Plan[]>([])
  const [planId, setPlanId] = useState('')
  const [start, setStart] = useState(membership.start_date)
  const [due, setDue] = useState('')
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    supabase.from('plans').select('*').eq('active', true).order('sort_order').then(({ data }) => {
      const list = (data ?? []).map((x) => ({ ...x, price: Number(x.price) })) as Plan[]
      setPlans(list)
      const other = list.find((p) => p.name !== membership.plan_name) ?? list[0]
      if (other) setPlanId(other.id)
    })
  }, [membership.plan_name])

  const plan = plans.find((p) => p.id === planId)
  const autoDue = plan && start ? planDueDate(start, plan.duration_unit, plan.duration_qty) : ''
  const finalDue = due || autoDue

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!plan) return setError('Escoge el plan.')
    if (!reason.trim()) return setError('Escribe el motivo del cambio.')
    if (!start || !finalDue || finalDue <= start) return setError('Revisa las fechas: el vencimiento debe ser después del inicio.')
    setBusy(true)
    const { error } = await supabase.rpc('change_membership_plan', {
      p_membership_id: membership.id,
      p_plan_id: plan.id,
      p_start_date: start,
      p_due_date: finalDue,
      p_reason: reason.trim(),
    })
    setBusy(false)
    if (error) return setError(rpcMessage(error))
    onDone()
  }

  return (
    <Modal title="Cambiar plan" open onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <p className="text-sm text-muted">
          Ahora tiene <strong className="text-ink">{membership.plan_name}</strong> ({formatDate(membership.start_date)} → {formatDate(membership.due_date)}).
        </p>
        <Field label="Nuevo plan">
          <select className="input" value={planId} onChange={(e) => { setPlanId(e.target.value); setDue('') }}>
            {plans.map((p) => (
              <option key={p.id} value={p.id}>{p.name} · {formatMoney(p.price)}{p.kind === 'tickets' ? ` · ${p.entries} entradas` : ''}</option>
            ))}
          </select>
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Inicio">
            <input className="input" type="date" value={start} onChange={(e) => { setStart(e.target.value); setDue('') }} />
          </Field>
          <Field label="Vence" hint={due ? undefined : 'Calculado según el plan. Puedes cambiarlo.'}>
            <input className="input" type="date" value={finalDue} onChange={(e) => setDue(e.target.value)} />
          </Field>
        </div>
        <Field label="Motivo">
          <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Ej.: se registró mal, era mensualidad" />
        </Field>
        {plan && plan.price !== membership.plan_price && (
          <Notice kind="info">
            Solo cambia el plan y las fechas; lo cobrado no cambia. Si el valor cobrado también estaba mal, mejor anula el cobro y vuelve a cobrar con el plan correcto.
          </Notice>
        )}
        {error && <Notice kind="error">{error}</Notice>}
        <button className="btn-primary w-full" disabled={busy}>{busy ? 'Guardando…' : 'Cambiar plan'}</button>
      </form>
    </Modal>
  )
}
