import { useEffect, useState, type FormEvent } from 'react'
import { todayBogota } from '../lib/dates'
import type { Plan } from '../lib/members'
import { rpcMessage } from '../lib/sales'
import { supabase } from '../lib/supabase'
import { Field, Modal, Notice } from './ui'

/** Campos de plan pagado antes del sistema: plan y fecha en que se vence. */
export function PaidPlanFields({ planId, due, onPlan, onDue, optional }: {
  planId: string
  due: string
  onPlan: (id: string) => void
  onDue: (d: string) => void
  optional?: boolean
}) {
  const [plans, setPlans] = useState<Plan[]>([])
  useEffect(() => {
    supabase.from('plans').select('*').eq('active', true).order('sort_order').then(({ data }) => {
      const list = (data ?? []) as Plan[]
      setPlans(list)
      if (!planId) {
        const def = list.find((p) => p.name === 'Mensualidad sin asesoría') ?? list[0]
        if (def) onPlan(def.id)
      }
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const expired = due && due <= todayBogota()
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Field label="Plan que tiene pagado">
        <select className="input" value={planId} onChange={(e) => onPlan(e.target.value)}>
          {plans.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </Field>
      <Field
        label={optional ? 'Se le vence el (opcional)' : 'Se le vence el'}
        hint={expired ? 'Esta fecha ya pasó: quedará como vencido.' : 'Día en que debe volver a pagar. No genera cobro ni movimiento de caja.'}
      >
        <input className="input" type="date" value={due} onChange={(e) => onDue(e.target.value)} />
      </Field>
    </div>
  )
}

export async function savePaidPlan(memberId: string, planId: string, due: string): Promise<string | null> {
  const { error } = await supabase.rpc('initial_load_member', {
    p_plan_id: planId,
    p_due_date: due,
    p_member_id: memberId,
    p_full_name: null,
    p_phone: null,
  })
  return error ? rpcMessage(error) : null
}

export function PaidPlanModal({ memberId, onClose, onDone }: { memberId: string; onClose: () => void; onDone: () => void }) {
  const [planId, setPlanId] = useState('')
  const [due, setDue] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!due) return setError('Escribe la fecha en que se le vence lo que ya pagó.')
    setBusy(true)
    const err = await savePaidPlan(memberId, planId, due)
    setBusy(false)
    if (err) return setError(err)
    onDone()
  }

  return (
    <Modal title="Cargar plan ya pagado" open onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <p className="text-sm text-muted">Para clientes que ya pagaron antes de usar el sistema. Si paga hoy, usa Cobrar.</p>
        <PaidPlanFields planId={planId} due={due} onPlan={setPlanId} onDue={setDue} />
        {error && <Notice kind="error">{error}</Notice>}
        <button className="btn-primary w-full" disabled={busy}>{busy ? 'Guardando…' : 'Guardar'}</button>
      </form>
    </Modal>
  )
}
