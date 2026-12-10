import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { useAuth } from '../auth/AuthContext'
import { Icon } from '../components/Icon'
import { Badge, Card, Field, Modal, Notice, PageHeader, Spinner } from '../components/ui'
import { formatMoney } from '../lib/format'
import { planDuration, type Plan } from '../lib/members'
import { isManager } from '../lib/roles'
import { supabase } from '../lib/supabase'

export function Plans() {
  const { profile } = useAuth()
  const canEdit = isManager(profile?.role)
  const [plans, setPlans] = useState<Plan[] | null>(null)
  const [editing, setEditing] = useState<Plan | 'new' | null>(null)
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    const { data } = await supabase.from('plans').select('*').order('sort_order').order('name')
    setPlans((data ?? []).map((p) => ({ ...p, price: Number(p.price) })) as Plan[])
  }, [])
  useEffect(() => {
    load()
  }, [load])

  async function toggle(p: Plan) {
    setError('')
    const { error } = await supabase.from('plans').update({ active: !p.active }).eq('id', p.id)
    if (error) setError('No se pudo cambiar el estado del plan.')
    load()
  }

  return (
    <>
      <PageHeader
        title="Planes"
        subtitle={canEdit ? 'Cambiar un precio no altera las ventas ya hechas.' : 'Catálogo de planes y precios.'}
        actions={
          canEdit && (
            <button type="button" className="btn-primary" onClick={() => setEditing('new')}>
              <Icon name="plus" /> Nuevo plan
            </button>
          )
        }
      />
      {error && <div className="mb-4"><Notice kind="error">{error}</Notice></div>}
      {plans === null ? (
        <Spinner />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {plans.map((p) => (
            <Card key={p.id} className={p.active ? '' : 'opacity-60'}>
              <div className="flex items-start justify-between gap-3">
                <h2 className="text-lg font-semibold">{p.name}</h2>
                <p className="money text-xl font-bold text-accent">{formatMoney(p.price)}</p>
              </div>
              <p className="mt-1 text-sm text-muted">{p.kind === 'tickets' ? `Tiquetera: ${p.entries} entradas para usar en ${planDuration(p)}` : planDuration(p)}{p.description ? ` · ${p.description}` : ''}</p>
              <div className="mt-3 flex flex-wrap gap-2">
                {p.kind === 'tickets' && <Badge tone="accent">Tiquetera</Badge>}
                {p.includes_coaching && <Badge tone="brand">Con asesoría</Badge>}
                {p.counts_as_active ? <Badge tone="ok">Cuenta como usuario activo</Badge> : <Badge>No cuenta como activo</Badge>}
                {!p.active && <Badge tone="danger">Inactivo</Badge>}
              </div>
              {canEdit && (
                <div className="mt-4 flex gap-2">
                  <button type="button" className="btn-ghost flex-1" onClick={() => setEditing(p)}>
                    <Icon name="edit" className="size-4" /> Editar
                  </button>
                  <button type="button" className="btn-ghost flex-1" onClick={() => toggle(p)}>
                    {p.active ? 'Desactivar' : 'Activar'}
                  </button>
                </div>
              )}
            </Card>
          ))}
        </div>
      )}
      {editing && (
        <Modal title={editing === 'new' ? 'Nuevo plan' : 'Editar plan'} open onClose={() => setEditing(null)}>
          <PlanForm plan={editing === 'new' ? null : editing} nextOrder={(plans?.length ?? 0) + 1} onDone={() => { setEditing(null); load() }} />
        </Modal>
      )}
    </>
  )
}

function PlanForm({ plan, nextOrder, onDone }: { plan: Plan | null; nextOrder: number; onDone: () => void }) {
  const [name, setName] = useState(plan?.name ?? '')
  const [description, setDescription] = useState(plan?.description ?? '')
  const [unit, setUnit] = useState<Plan['duration_unit']>(plan?.duration_unit ?? 'months')
  const [qty, setQty] = useState(String(plan?.duration_qty ?? 1))
  const [price, setPrice] = useState(plan ? String(plan.price) : '')
  const [coaching, setCoaching] = useState(plan?.includes_coaching ?? false)
  const [countsActive, setCountsActive] = useState(plan?.counts_as_active ?? true)
  const [sort, setSort] = useState(String(plan?.sort_order ?? nextOrder))
  const [kind, setKind] = useState<'time' | 'tickets'>(plan?.kind ?? 'time')
  const [entries, setEntries] = useState(String(plan?.entries ?? 15))
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const qtyN = Number(qty)
  const longEnough = unit === 'months' || qtyN >= 30

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError('')
    if (!Number.isInteger(qtyN) || qtyN < 1 || qtyN > 366) return setError('La duración debe ser un número entero entre 1 y 366.')
    const priceN = Number(price)
    if (!Number.isFinite(priceN) || priceN < 0) return setError('Escribe un precio válido.')
    const entriesN = Number(entries)
    if (kind === 'tickets' && (!Number.isInteger(entriesN) || entriesN < 1 || entriesN > 365)) return setError('Las entradas deben ser un número entre 1 y 365.')
    if (countsActive && !longEnough) return setError('Solo los planes de un mes o más pueden contar como usuario activo.')
    if (plan && priceN !== plan.price && !confirm(`¿Cambiar el precio de ${formatMoney(plan.price)} a ${formatMoney(priceN)}? Las ventas pasadas no cambian.`)) return
    setBusy(true)
    const values = {
      name: name.trim(),
      description: description.trim(),
      duration_unit: unit,
      duration_qty: qtyN,
      price: priceN,
      includes_coaching: coaching,
      counts_as_active: countsActive,
      sort_order: Number(sort) || 0,
      kind,
      entries: kind === 'tickets' ? entriesN : null,
    }
    const { error } = plan ? await supabase.from('plans').update(values).eq('id', plan.id) : await supabase.from('plans').insert(values)
    setBusy(false)
    if (error) setError(error.code === '23505' ? 'Ya existe un plan con ese nombre.' : 'No se pudo guardar el plan.')
    else onDone()
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <Field label="Nombre"><input className="input" value={name} onChange={(e) => setName(e.target.value)} required /></Field>
      <Field label="Nota (opcional)" hint="Ej.: Pide carné; lo revisa el personal.">
        <input className="input" value={description} onChange={(e) => setDescription(e.target.value)} />
      </Field>
      <Field label="Tipo de plan">
        <select className="input" value={kind} onChange={(e) => setKind(e.target.value as 'time' | 'tickets')}>
          <option value="time">Por tiempo (entra cuando quiera)</option>
          <option value="tickets">Tiquetera (cada asistencia gasta una entrada)</option>
        </select>
      </Field>
      {kind === 'tickets' && (
        <Field label="Entradas" hint="Se pierden las que no use antes de que se cumpla la vigencia. Ej.: 15 entradas en 45 días.">
          <input className="input" inputMode="numeric" value={entries} onChange={(e) => setEntries(e.target.value.replace(/\D/g, ''))} />
        </Field>
      )}
      <div className="grid grid-cols-2 gap-3">
        <Field label={kind === 'tickets' ? 'Vigencia' : 'Duración'}><input className="input" inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value.replace(/\D/g, ''))} required /></Field>
        <Field label="Unidad">
          <select className="input" value={unit} onChange={(e) => setUnit(e.target.value as Plan['duration_unit'])}>
            <option value="months">Meses</option>
            <option value="days">Días</option>
          </select>
        </Field>
      </div>
      <Field label="Precio" hint={price ? formatMoney(Number(price)) : undefined}>
        <input className="input" inputMode="numeric" value={price} onChange={(e) => setPrice(e.target.value.replace(/\D/g, ''))} required />
      </Field>
      <label className="flex min-h-11 items-center gap-3">
        <input type="checkbox" className="size-5 accent-[#F7941D]" checked={coaching} onChange={(e) => setCoaching(e.target.checked)} />
        Incluye asesoría
      </label>
      <label className="flex min-h-11 items-center gap-3">
        <input type="checkbox" className="size-5 accent-[#F7941D]" checked={countsActive} onChange={(e) => setCountsActive(e.target.checked)} />
        Cuenta como usuario activo {!longEnough && <span className="text-xs text-warn">(solo planes de un mes o más)</span>}
      </label>
      <Field label="Orden"><input className="input" inputMode="numeric" value={sort} onChange={(e) => setSort(e.target.value)} /></Field>
      {error && <Notice kind="error">{error}</Notice>}
      <button className="btn-primary w-full" disabled={busy}>{busy ? 'Guardando…' : 'Guardar plan'}</button>
    </form>
  )
}
