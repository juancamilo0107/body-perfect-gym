import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Badge, Card, EmptyState, Field, Modal, Notice, PageHeader, Spinner } from '../components/ui'
import { addDays, todayBogota } from '../lib/dates'
import type { Plan } from '../lib/members'
import { KIND_LABEL, PROMO_SELECT, promoDates, promoDetail, toPromotion, withUsage, type Promotion } from '../lib/promotions'
import { rpcMessage } from '../lib/sales'
import { supabase } from '../lib/supabase'

export function Promotions() {
  const [promos, setPromos] = useState<Promotion[] | null>(null)
  const [plans, setPlans] = useState<Plan[]>([])
  const [editing, setEditing] = useState<Promotion | 'new' | null>(null)

  const load = useCallback(async () => {
    const [p, pl] = await Promise.all([
      supabase.from('promotions').select(PROMO_SELECT).order('starts_on', { ascending: false }),
      supabase.from('plans').select('*').order('sort_order'),
    ])
    setPromos(await withUsage((p.data ?? []).map(toPromotion), supabase))
    setPlans((pl.data ?? []).map((x) => ({ ...x, price: Number(x.price) })) as Plan[])
  }, [])

  useEffect(() => {
    load()
  }, [load])

  if (promos === null) return <Spinner />
  const today = todayBogota()
  const planNames = (ids: string[]) => (ids.length ? ids.map((id) => plans.find((p) => p.id === id)?.name).filter(Boolean).join(', ') : 'todos los planes')

  const state = (p: Promotion): { label: string; tone: 'ok' | 'muted' | 'accent' } => {
    if (!p.active) return { label: 'Inactiva', tone: 'muted' }
    if (today < p.starts_on) return { label: 'Programada', tone: 'accent' }
    if (today > p.ends_on) return { label: 'Terminada', tone: 'muted' }
    if (p.max_uses != null && p.uses >= p.max_uses) return { label: 'Sin cupos', tone: 'muted' }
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
                    <p className="text-sm text-muted">{promoDetail(p, p.plan_ids.length === 1 ? planNames(p.plan_ids) : undefined)} · {promoDates(p)}</p>
                    <p className="text-xs text-muted">
                      Planes: {planNames(p.plan_ids)} · {p.max_uses != null ? `usados ${p.uses} de ${p.max_uses} cupos` : `usada ${p.uses} ${p.uses === 1 ? 'vez' : 'veces'}, sin límite de cupos`}
                    </p>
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
  const [planIds, setPlanIds] = useState<string[]>(promo?.plan_ids ?? [])
  const [maxUses, setMaxUses] = useState(promo?.max_uses != null ? String(promo.max_uses) : '')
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
    if (kind === 'promo_plan' && planIds.length === 0) return setError('Escoge al menos un plan para el precio especial.')
    if (maxUses && Number(maxUses) < 1) return setError('Los cupos deben ser 1 o más.')
    if (ends < starts) return setError('La fecha final no puede ser antes de la inicial.')
    setBusy(true)
    setError('')
    const { error } = await supabase.rpc('save_promotion', {
      p_id: promo?.id ?? null,
      p_name: name.trim(),
      p_kind: kind,
      p_value: v,
      p_starts_on: starts,
      p_ends_on: ends,
      p_active: active,
      p_max_uses: maxUses ? Number(maxUses) : null,
      p_plan_ids: planIds,
    })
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
        <div>
          <span className="label">{kind === 'promo_plan' ? 'Planes con el precio especial' : 'Planes'}</span>
          <div className="grid gap-1 sm:grid-cols-2">
            {plans.filter((p) => p.active || planIds.includes(p.id)).map((p) => (
              <label key={p.id} className="flex min-h-11 items-center gap-3 rounded-lg px-2 hover:bg-brand/10">
                <input
                  type="checkbox"
                  className="size-5 accent-brand"
                  checked={planIds.includes(p.id)}
                  onChange={(e) => setPlanIds(e.target.checked ? [...planIds, p.id] : planIds.filter((x) => x !== p.id))}
                />
                {p.name}
              </label>
            ))}
          </div>
          {kind !== 'promo_plan' && <span className="mt-1 block text-xs text-muted">Sin marcar ninguno aplica a todos los planes de la venta.</span>}
        </div>
        <Field label="Cupos (opcional)" hint={promo ? `Usados hasta ahora: ${promo.uses}. Vacío = sin límite.` : 'Cuántas ventas pueden usarla. Vacío = sin límite.'}>
          <input className="input money" inputMode="numeric" value={maxUses} onChange={(e) => setMaxUses(digitsOnly(e.target.value))} placeholder="Sin límite" />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Desde"><input type="date" className="input" value={starts} onChange={(e) => setStarts(e.target.value)} /></Field>
          <Field label="Hasta"><input type="date" className="input" value={ends} onChange={(e) => setEnds(e.target.value)} /></Field>
        </div>
        <label className="flex min-h-11 items-center gap-3">
          <input type="checkbox" className="size-5 accent-brand" checked={active} onChange={(e) => setActive(e.target.checked)} />
          Activa
        </label>
        {error && <Notice kind="error">{error}</Notice>}
        <button className="btn-primary w-full" disabled={busy}>{busy ? 'Guardando…' : 'Guardar'}</button>
      </form>
    </Modal>
  )
}
