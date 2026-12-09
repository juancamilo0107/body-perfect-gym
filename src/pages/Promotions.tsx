import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Badge, Card, EmptyState, Field, Modal, Notice, PageHeader, Spinner } from '../components/ui'
import { addDays, todayBogota } from '../lib/dates'
import type { Plan } from '../lib/members'
import { KIND_LABEL, promoDates, promoDetail, toPromotion, type Promotion } from '../lib/promotions'
import { rpcMessage } from '../lib/sales'
import { supabase } from '../lib/supabase'

export function Promotions() {
  const [promos, setPromos] = useState<Promotion[] | null>(null)
  const [plans, setPlans] = useState<Plan[]>([])
  const [editing, setEditing] = useState<Promotion | 'new' | null>(null)

  const load = useCallback(async () => {
    const [p, pl] = await Promise.all([
      supabase.from('promotions').select('*').order('starts_on', { ascending: false }),
      supabase.from('plans').select('*').order('sort_order'),
    ])
    setPromos((p.data ?? []).map(toPromotion))
    setPlans((pl.data ?? []).map((x) => ({ ...x, price: Number(x.price) })) as Plan[])
  }, [])

  useEffect(() => {
    load()
  }, [load])

  if (promos === null) return <Spinner />
  const today = todayBogota()
  const planName = (id: string | null) => plans.find((p) => p.id === id)?.name

  const state = (p: Promotion): { label: string; tone: 'ok' | 'muted' | 'cyan' } => {
    if (!p.active) return { label: 'Inactiva', tone: 'muted' }
    if (today < p.starts_on) return { label: 'Programada', tone: 'cyan' }
    if (today > p.ends_on) return { label: 'Terminada', tone: 'muted' }
    return { label: 'Vigente', tone: 'ok' }
  }

  return (
    <>
      <PageHeader
        title="Promociones"
        subtitle="Se aplican al cobrar, solo entre sus fechas. La venta guarda una copia."
        actions={<button type="button" className="btn-primary" onClick={() => setEditing('new')}>+ Nueva promoción</button>}
      />
      <Card>
        {promos.length === 0 ? (
          <EmptyState>No hay promociones. Crea la primera.</EmptyState>
        ) : (
          <ul className="divide-y divide-line">
            {promos.map((p) => {
              const st = state(p)
              return (
                <li key={p.id} className="flex flex-wrap items-center gap-3 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold">{p.name}</p>
                    <p className="text-sm text-muted">{promoDetail(p, planName(p.plan_id))} · {promoDates(p)}</p>
                  </div>
                  <Badge tone={st.tone}>{st.label}</Badge>
                  <button type="button" className="btn-ghost" onClick={() => setEditing(p)}>Editar</button>
                </li>
              )
            })}
          </ul>
        )}
      </Card>
      {editing && <PromoForm promo={editing === 'new' ? null : editing} plans={plans} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); load() }} />}
    </>
  )
}

function PromoForm({ promo, plans, onClose, onSaved }: { promo: Promotion | null; plans: Plan[]; onClose: () => void; onSaved: () => void }) {
  const today = todayBogota()
  const [name, setName] = useState(promo?.name ?? '')
  const [kind, setKind] = useState<Promotion['kind']>(promo?.kind ?? 'percent')
  const [value, setValue] = useState(promo ? String(promo.value) : '')
  const [planId, setPlanId] = useState(promo?.plan_id ?? '')
  const [starts, setStarts] = useState(promo?.starts_on ?? today)
  const [ends, setEnds] = useState(promo?.ends_on ?? addDays(today, 30))
  const [active, setActive] = useState(promo?.active ?? true)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    const v = Number(value)
    if (!name.trim()) return setError('Escribe el nombre.')
    if (!v) return setError('Escribe el valor.')
    if (kind === 'percent' && (v < 1 || v > 100)) return setError('El porcentaje debe estar entre 1 y 100.')
    if (kind === 'promo_plan' && !planId) return setError('Escoge el plan de la promoción.')
    if (ends < starts) return setError('La fecha final no puede ser antes de la inicial.')
    setBusy(true)
    setError('')
    const row = { name: name.trim(), kind, value: v, plan_id: planId || null, starts_on: starts, ends_on: ends, active }
    const { error } = promo ? await supabase.from('promotions').update(row).eq('id', promo.id) : await supabase.from('promotions').insert(row)
    setBusy(false)
    if (error) return setError(rpcMessage(error))
    onSaved()
  }

  const digitsOnly = (s: string) => s.replace(/\D/g, '')

  return (
    <Modal title={promo ? 'Editar promoción' : 'Nueva promoción'} open onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <Field label="Nombre">
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Ej.: Enero sin excusas" />
        </Field>
        <Field label="Tipo">
          <select className="input" value={kind} onChange={(e) => setKind(e.target.value as Promotion['kind'])}>
            {(Object.keys(KIND_LABEL) as Promotion['kind'][]).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
          </select>
        </Field>
        <Field label={kind === 'percent' ? 'Porcentaje de descuento' : kind === 'fixed' ? 'Valor del descuento' : 'Precio promocional del plan'}>
          <input className="input money" inputMode="numeric" value={kind === 'percent' ? value : value ? Number(value).toLocaleString('es-CO') : ''} onChange={(e) => setValue(digitsOnly(e.target.value))} />
        </Field>
        <Field label={kind === 'promo_plan' ? 'Plan' : 'Plan (opcional)'} hint={kind === 'promo_plan' ? undefined : 'Vacío = aplica a todos los planes de la venta.'}>
          <select className="input" value={planId} onChange={(e) => setPlanId(e.target.value)}>
            <option value="">{kind === 'promo_plan' ? 'Escoge un plan' : 'Todos los planes'}</option>
            {plans.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Desde"><input type="date" className="input" value={starts} onChange={(e) => setStarts(e.target.value)} /></Field>
          <Field label="Hasta"><input type="date" className="input" value={ends} onChange={(e) => setEnds(e.target.value)} /></Field>
        </div>
        <label className="flex min-h-11 items-center gap-3">
          <input type="checkbox" className="size-5 accent-violet" checked={active} onChange={(e) => setActive(e.target.checked)} />
          Activa
        </label>
        {error && <Notice kind="error">{error}</Notice>}
        <button className="btn-primary w-full" disabled={busy}>{busy ? 'Guardando…' : 'Guardar'}</button>
      </form>
    </Modal>
  )
}
