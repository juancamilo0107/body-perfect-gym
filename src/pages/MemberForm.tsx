import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useAuth } from '../auth/AuthContext'
import { emptyPaidPlan, PaidPlanFields, savePaidPlan, type PaidPlanDraft } from '../components/PaidPlanModal'
import { emptyPayNow, payNow, PayNowFields, type PayNowDraft } from '../components/PayNowFields'
import { Card, Field, Notice, PageHeader, Spinner } from '../components/ui'
import { isManager } from '../lib/roles'
import { useSettings } from '../lib/settings'
import { DOCUMENT_TYPES, onlyDigits, type CustomField } from '../lib/members'
import { supabase } from '../lib/supabase'

interface MemberRow {
  id: string
  full_name: string
  phone: string
  document_type: string | null
  document_number: string | null
  birth_date: string | null
  notes: string
  guardian_name: string | null
  guardian_phone: string | null
  custom_data: Record<string, unknown>
}

interface Duplicate {
  id: string
  full_name: string
  phone: string
  document_number: string | null
}

const empty = {
  full_name: '',
  phone: '',
  document_type: '',
  document_number: '',
  birth_date: '',
  notes: '',
  guardian_name: '',
  guardian_phone: '',
}

export function MemberForm() {
  const { id } = useParams()
  const navigate = useNavigate()
  const isNew = !id
  const [form, setForm] = useState(empty)
  const [custom, setCustom] = useState<Record<string, unknown>>({})
  const [fields, setFields] = useState<CustomField[]>([])
  const [loading, setLoading] = useState(!isNew)
  const [showGuardian, setShowGuardian] = useState(false)
  const [duplicates, setDuplicates] = useState<Duplicate[] | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const { profile } = useAuth()
  const { settings } = useSettings()
  const canLoadPlan = isNew && isManager(profile?.role) && !!settings?.initial_load_enabled
  // Qué hacer con el plan al crear: cobrar hoy, cargar lo que ya pagó, o nada por ahora
  const [planMode, setPlanMode] = useState<'now' | 'before' | 'later'>('now')
  const [paid, setPaid] = useState<PaidPlanDraft>(emptyPaidPlan)
  const [pay, setPay] = useState<PayNowDraft>(emptyPayNow)
  const [cashOpen, setCashOpen] = useState<boolean | null>(null)
  const onCashReady = useCallback((open: boolean) => setCashOpen(open), [])

  useEffect(() => {
    supabase
      .from('member_custom_fields')
      .select('*')
      .eq('active', true)
      .order('sort_order')
      .then(({ data }) => setFields((data ?? []) as CustomField[]))
    if (!id) return
    supabase
      .from('members')
      .select('*')
      .eq('id', id)
      .maybeSingle()
      .then(({ data }) => {
        const m = data as MemberRow | null
        if (m) {
          setForm({
            full_name: m.full_name,
            phone: m.phone,
            document_type: m.document_type ?? '',
            document_number: m.document_number ?? '',
            birth_date: m.birth_date ?? '',
            notes: m.notes,
            guardian_name: m.guardian_name ?? '',
            guardian_phone: m.guardian_phone ?? '',
          })
          setCustom(m.custom_data ?? {})
          setShowGuardian(Boolean(m.guardian_name || m.guardian_phone))
        }
        setLoading(false)
      })
  }, [id])

  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => {
    setForm({ ...form, [k]: e.target.value })
    if (k === 'phone' || k === 'document_number') setDuplicates(null)
  }

  async function findDuplicates(): Promise<Duplicate[]> {
    const phone = onlyDigits(form.phone)
    const doc = form.document_number.trim()
    const filters = [`phone.eq.${phone}`]
    if (doc) filters.push(`document_number.eq.${doc}`)
    let q = supabase.from('members').select('id, full_name, phone, document_number').or(filters.join(','))
    if (id) q = q.neq('id', id)
    const { data } = await q
    return (data ?? []) as Duplicate[]
  }

  async function submit(e: FormEvent, confirmed = false) {
    e.preventDefault()
    setError('')
    const phone = onlyDigits(form.phone)
    const guardianPhone = onlyDigits(form.guardian_phone)
    const doc = form.document_number.trim().toUpperCase()
    if (form.full_name.trim().length < 2) return setError('Escribe el nombre completo.')
    if (phone.length < 7 || phone.length > 15) return setError('El teléfono debe tener entre 7 y 15 dígitos.')
    if (doc && !/^[A-Z0-9]{3,20}$/.test(doc)) return setError('El número de documento solo lleva letras y números (3 a 20).')
    if (doc && !form.document_type) return setError('Escoge el tipo de documento.')
    if (guardianPhone && (guardianPhone.length < 7 || guardianPhone.length > 15)) return setError('El teléfono del acudiente debe tener entre 7 y 15 dígitos.')

    if (isNew && planMode === 'now') {
      if (cashOpen === false) return setError('No hay caja abierta. Ábrela para cobrar o escoge “Después”.')
      if (!pay.planId) return setError('Escoge el plan.')
      if (Number(pay.amount) > 0 && !pay.methodId) return setError('Escoge cómo paga.')
    }
    if (isNew && planMode === 'before' && !paid.due) return setError('Escribe la fecha en que se le vence lo que ya pagó.')
    setBusy(true)
    if (!confirmed) {
      const dups = await findDuplicates()
      if (dups.length > 0) {
        setDuplicates(dups)
        setBusy(false)
        return
      }
    }

    const values = {
      full_name: form.full_name.trim().replace(/\s+/g, ' '),
      phone,
      document_type: doc ? form.document_type : null,
      document_number: doc || null,
      birth_date: form.birth_date || null,
      notes: form.notes.trim(),
      guardian_name: form.guardian_name.trim() || null,
      guardian_phone: guardianPhone || null,
      custom_data: custom,
    }
    const result = isNew
      ? await supabase.from('members').insert(values).select('id').single()
      : await supabase.from('members').update(values).eq('id', id!).select('id').single()
    if (result.error) {
      setBusy(false)
      setError(result.error.code === '23505' ? 'Ya existe otro usuario con ese número de documento.' : 'No se pudo guardar el usuario.')
      return
    }
    if (isNew && planMode === 'before' && canLoadPlan) {
      const err = await savePaidPlan(result.data.id, paid)
      if (err) alert(`El usuario quedó creado, pero no se cargó el plan: ${err}`)
    }
    if (isNew && planMode === 'now') {
      const res = await payNow(result.data.id, pay)
      setBusy(false)
      if (res.saleId) return navigate(`/ventas/${res.saleId}`, { replace: true })
      alert(`El usuario quedó creado, pero no se pudo cobrar: ${res.error}. Cóbralo desde su ficha.`)
      return navigate(`/usuarios/${result.data.id}`, { replace: true })
    }
    setBusy(false)
    navigate(`/usuarios/${result.data.id}`, { replace: true })
  }

  if (loading) return <Spinner />

  return (
    <>
      <PageHeader title={isNew ? 'Nuevo usuario' : 'Editar usuario'} subtitle="Solo el nombre y el teléfono son obligatorios." />
      <form onSubmit={(e) => submit(e)} className="space-y-5">
        <Card>
          <div className="grid gap-4 md:grid-cols-2">
            <Field label="Nombre completo *">
              <input className="input" value={form.full_name} onChange={set('full_name')} autoFocus={isNew} required />
            </Field>
            <Field label="Teléfono (WhatsApp) *">
              <input className="input" inputMode="tel" value={form.phone} onChange={set('phone')} required />
            </Field>
            <Field label="Tipo de documento">
              <select className="input" value={form.document_type} onChange={set('document_type')}>
                <option value="">—</option>
                {DOCUMENT_TYPES.map((d) => (
                  <option key={d.value} value={d.value}>{d.label}</option>
                ))}
              </select>
            </Field>
            <Field label="Número de documento">
              <input className="input" value={form.document_number} onChange={set('document_number')} />
            </Field>
            <Field label="Fecha de nacimiento">
              <input className="input" type="date" value={form.birth_date} onChange={set('birth_date')} />
            </Field>
            <div className="md:col-span-2">
              <Field label="Observaciones">
                <textarea className="input min-h-20 py-2.5" value={form.notes} onChange={set('notes')} />
              </Field>
            </div>
          </div>
        </Card>

        <Card>
          {showGuardian ? (
            <div className="grid gap-4 md:grid-cols-2">
              <Field label="Nombre del acudiente"><input className="input" value={form.guardian_name} onChange={set('guardian_name')} /></Field>
              <Field label="Teléfono del acudiente"><input className="input" inputMode="tel" value={form.guardian_phone} onChange={set('guardian_phone')} /></Field>
            </div>
          ) : (
            <button type="button" className="btn-ghost" onClick={() => setShowGuardian(true)}>+ Agregar acudiente (menores de edad)</button>
          )}
        </Card>

        {fields.length > 0 && (
          <Card>
            <h2 className="mb-4 text-lg font-semibold">Otros datos</h2>
            <div className="grid gap-4 md:grid-cols-2">
              {fields.map((f) => (
                <CustomInput key={f.id} field={f} value={custom[f.key]} onChange={(v) => setCustom({ ...custom, [f.key]: v })} />
              ))}
            </div>
          </Card>
        )}

        {duplicates && duplicates.length > 0 && (
          <Notice kind="error">
            <p className="font-semibold">Ya hay usuarios con el mismo teléfono o documento:</p>
            <ul className="my-2 space-y-1">
              {duplicates.map((d) => (
                <li key={d.id}>
                  <Link to={`/usuarios/${d.id}`} className="underline">{d.full_name}</Link> · {d.phone}
                  {d.document_number ? ` · Doc. ${d.document_number}` : ''}
                </li>
              ))}
            </ul>
            <p>Revisa que no sea la misma persona. Si es otra persona (por ejemplo, hermanos con el teléfono de la mamá), puedes guardar de todos modos.</p>
            <button type="button" className="btn-danger mt-3" disabled={busy} onClick={(e) => submit(e, true)}>Guardar de todos modos</button>
          </Notice>
        )}
        {isNew && (
          <Card>
            <h2 className="mb-3 text-lg font-semibold">Plan y pago</h2>
            <div className="mb-4 flex flex-wrap gap-2" role="radiogroup" aria-label="Plan y pago">
              {([
                ['now', 'Paga hoy'],
                ...(canLoadPlan ? [['before', 'Ya había pagado']] : []),
                ['later', 'Después'],
              ] as [typeof planMode, string][]).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  role="radio"
                  aria-checked={planMode === k}
                  onClick={() => setPlanMode(k)}
                  className={`min-h-11 flex-1 rounded-xl border px-4 font-semibold transition ${planMode === k ? 'border-brand bg-brand/20 text-ink' : 'border-line bg-bg/60 text-muted hover:text-ink'}`}
                >
                  {label}
                </button>
              ))}
            </div>
            {planMode === 'now' && <PayNowFields draft={pay} onChange={setPay} onCashReady={onCashReady} />}
            {planMode === 'later' && <p className="text-sm text-muted">Se guarda sin plan. Lo cobras después desde su ficha.</p>}
            {planMode === 'before' && <PaidPlanFields draft={paid} onChange={setPaid} />}
          </Card>
        )}
        {error && <Notice kind="error">{error}</Notice>}

        <div className="flex flex-wrap gap-3">
          <button className="btn-primary min-w-40" disabled={busy}>{busy ? 'Guardando…' : isNew && planMode === 'now' ? 'Guardar y cobrar' : 'Guardar usuario'}</button>
          <button type="button" className="btn-ghost" onClick={() => navigate(-1)}>Cancelar</button>
        </div>
      </form>
    </>
  )
}

function CustomInput({ field, value, onChange }: { field: CustomField; value: unknown; onChange: (v: unknown) => void }) {
  if (field.field_type === 'boolean') {
    return (
      <label className="flex min-h-11 items-center gap-3 self-end">
        <input type="checkbox" className="size-5 accent-[#F7941D]" checked={value === true} onChange={(e) => onChange(e.target.checked)} />
        {field.label}
      </label>
    )
  }
  const type = field.field_type === 'date' ? 'date' : 'text'
  return (
    <Field label={field.label}>
      <input
        className="input"
        type={type}
        inputMode={field.field_type === 'number' ? 'decimal' : undefined}
        value={value === undefined || value === null ? '' : String(value)}
        onChange={(e) => {
          const v = e.target.value
          if (field.field_type === 'number') onChange(v === '' ? null : Number(v.replace(',', '.')) || 0)
          else onChange(v === '' ? null : v)
        }}
      />
    </Field>
  )
}
