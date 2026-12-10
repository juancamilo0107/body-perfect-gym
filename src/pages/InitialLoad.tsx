import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { Card, EmptyState, Field, Notice, PageHeader, Spinner } from '../components/ui'
import { formatDate } from '../lib/format'
import { onlyDigits, type Plan } from '../lib/members'
import { useSettings } from '../lib/settings'
import { supabase } from '../lib/supabase'

interface Loaded {
  id: string
  name: string
  plan: string
  due: string
}

interface Match {
  id: string
  full_name: string
  phone: string
}

/** Fecha de hoy en Bogotá como AAAA-MM-DD. */
function todayBogota(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(new Date())
}

export function InitialLoad() {
  const { settings } = useSettings()
  const [plans, setPlans] = useState<Plan[] | null>(null)
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [planId, setPlanId] = useState('')
  const [due, setDue] = useState('')
  const [matches, setMatches] = useState<Match[] | null>(null)
  const [loaded, setLoaded] = useState<Loaded[]>([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const nameRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    supabase
      .from('plans')
      .select('*')
      .eq('active', true)
      .order('sort_order')
      .then(({ data }) => {
        const list = (data ?? []) as Plan[]
        setPlans(list)
        const def = list.find((p) => p.name === 'Mensualidad sin asesoría') ?? list[0]
        if (def) setPlanId(def.id)
      })
  }, [])

  if (settings && !settings.initial_load_enabled) {
    return (
      <>
        <PageHeader title="Carga inicial" />
        <Notice kind="info">La carga inicial está desactivada. Se puede volver a activar en Configuración → Usuarios.</Notice>
      </>
    )
  }

  async function save(memberId: string | null) {
    setBusy(true)
    setError('')
    const { data, error } = await supabase.rpc('initial_load_member', {
      p_plan_id: planId,
      p_due_date: due,
      p_member_id: memberId,
      p_full_name: memberId ? null : name.trim().replace(/\s+/g, ' '),
      p_phone: memberId ? null : onlyDigits(phone),
    })
    setBusy(false)
    if (error) {
      setError(error.message || 'No se pudo guardar.')
      return
    }
    const plan = plans?.find((p) => p.id === planId)
    const shownName = memberId ? matches?.find((m) => m.id === memberId)?.full_name ?? name : name.trim()
    setLoaded([{ id: data as string, name: shownName, plan: plan?.name ?? '', due }, ...loaded])
    setName('')
    setPhone('')
    setMatches(null)
    nameRef.current?.focus()
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError('')
    const digits = onlyDigits(phone)
    if (name.trim().length < 2) return setError('Escribe el nombre.')
    if (digits.length < 7 || digits.length > 15) return setError('El teléfono debe tener entre 7 y 15 dígitos.')
    if (!planId) return setError('Escoge el plan.')
    if (!due) return setError('Escribe la fecha en que se le vence lo que ya pagó.')
    setBusy(true)
    const { data } = await supabase.from('members').select('id, full_name, phone').eq('phone', digits)
    setBusy(false)
    if (data && data.length > 0) {
      setMatches(data as Match[])
      return
    }
    save(null)
  }

  const expired = due && due <= todayBogota()

  return (
    <>
      <PageHeader
        title="Carga inicial"
        subtitle="Pasa los usuarios del cuaderno. No genera cobros ni movimientos de caja."
      />
      <div className="grid gap-5 lg:grid-cols-[1fr_22rem]">
        <Card>
          {plans === null ? (
            <Spinner />
          ) : (
            <form onSubmit={submit} className="grid gap-4 md:grid-cols-2">
              <Field label="Nombre completo">
                <input ref={nameRef} className="input" value={name} onChange={(e) => { setName(e.target.value); setMatches(null) }} autoFocus required />
              </Field>
              <Field label="Teléfono">
                <input className="input" inputMode="tel" value={phone} onChange={(e) => { setPhone(e.target.value); setMatches(null) }} required />
              </Field>
              <Field label="Plan que tiene pagado">
                <select className="input" value={planId} onChange={(e) => setPlanId(e.target.value)} required>
                  {plans.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
              </Field>
              <Field label="Se le vence el" hint={expired ? 'Esta fecha ya pasó: quedará como vencido.' : 'Día en que debe volver a pagar.'}>
                <input className="input" type="date" value={due} onChange={(e) => setDue(e.target.value)} required />
              </Field>

              {matches && (
                <div className="md:col-span-2">
                  <Notice kind="info">
                    <p className="mb-2 font-semibold">Ya hay un usuario con ese teléfono:</p>
                    <div className="space-y-2">
                      {matches.map((m) => (
                        <div key={m.id} className="flex flex-wrap items-center gap-3">
                          <span className="text-ink">{m.full_name}</span>
                          <button type="button" className="btn-ghost" disabled={busy} onClick={() => save(m.id)}>
                            Es el mismo: cargarle el plan
                          </button>
                        </div>
                      ))}
                      <button type="button" className="btn-ghost" disabled={busy} onClick={() => save(null)}>
                        Es otra persona: crear usuario nuevo
                      </button>
                    </div>
                  </Notice>
                </div>
              )}
              {error && <div className="md:col-span-2"><Notice kind="error">{error}</Notice></div>}
              {!matches && (
                <div className="md:col-span-2">
                  <button className="btn-primary w-full md:w-auto md:min-w-48" disabled={busy}>
                    {busy ? 'Guardando…' : 'Guardar y seguir'}
                  </button>
                </div>
              )}
            </form>
          )}
        </Card>

        <Card>
          <h2 className="mb-3 text-lg font-semibold">Cargados ahora ({loaded.length})</h2>
          {loaded.length === 0 ? (
            <EmptyState>Los que guardes aparecen aquí.</EmptyState>
          ) : (
            <ul className="divide-y divide-line">
              {loaded.map((l, i) => (
                <li key={`${l.id}-${i}`} className="py-2">
                  <Link to={`/usuarios/${l.id}`} className="font-semibold hover:text-accent">{l.name}</Link>
                  <p className="text-sm text-muted">{l.plan} · vence {formatDate(l.due)}</p>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </>
  )
}
