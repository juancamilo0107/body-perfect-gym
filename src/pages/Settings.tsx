import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { EffectsToggle } from '../components/fx'
import { Icon } from '../components/Icon'
import { Badge, Card, Field, Modal, Notice, PageHeader, Spinner } from '../components/ui'
import { formatMoney } from '../lib/format'
import { useSettings, type GymSettings, type OpeningDay } from '../lib/settings'
import { supabase } from '../lib/supabase'

const TABS = [
  { id: 'gym', label: 'Gimnasio' },
  { id: 'hours', label: 'Horarios' },
  { id: 'payments', label: 'Métodos de pago' },
  { id: 'reminders', label: 'Recordatorios y metas' },
  { id: 'whatsapp', label: 'Mensaje de WhatsApp' },
  { id: 'shifts', label: 'Turnos de caja' },
  { id: 'members', label: 'Usuarios' },
  { id: 'device', label: 'Este dispositivo' },
] as const
type TabId = (typeof TABS)[number]['id']

type Msg = { kind: 'ok' | 'error'; text: string } | null

export function Settings() {
  const { settings } = useSettings()
  const [tab, setTab] = useState<TabId>('gym')

  return (
    <>
      <PageHeader title="Configuración" subtitle="Datos del gimnasio y opciones del sistema." />
      <div className="mb-5 flex gap-2 overflow-x-auto pb-1" role="tablist">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className={`btn shrink-0 border ${tab === t.id ? 'border-brand/70 bg-brand/15 text-ink' : 'border-line bg-card/60 text-muted'}`}
          >
            {t.label}
          </button>
        ))}
      </div>
      {!settings ? (
        <Spinner />
      ) : (
        <>
          {tab === 'gym' && <GymForm settings={settings} />}
          {tab === 'hours' && <HoursForm settings={settings} />}
          {tab === 'payments' && <CatalogEditor table="payment_methods" />}
          {tab === 'reminders' && <RemindersForm settings={settings} />}
          {tab === 'whatsapp' && <TemplateForm settings={settings} />}
          {tab === 'shifts' && <CatalogEditor table="cash_shift_types" />}
          {tab === 'members' && <MembersSettings settings={settings} />}
          {tab === 'device' && <EffectsToggle />}
        </>
      )}
    </>
  )
}

/** Guarda cambios parciales de gym_settings. */
function useSaveSettings() {
  const { reload } = useSettings()
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<Msg>(null)
  async function save(changes: Partial<GymSettings>) {
    setBusy(true)
    setMsg(null)
    const { error } = await supabase.from('gym_settings').update(changes).eq('id', 1)
    setBusy(false)
    if (error) setMsg({ kind: 'error', text: 'No se pudo guardar. Revisa los datos e intenta de nuevo.' })
    else {
      setMsg({ kind: 'ok', text: 'Cambios guardados.' })
      reload()
    }
  }
  return { busy, msg, save }
}

function SaveBar({ busy, msg }: { busy: boolean; msg: Msg }) {
  return (
    <div className="mt-5 flex flex-wrap items-center gap-3">
      <button className="btn-primary" disabled={busy}>{busy ? 'Guardando…' : 'Guardar cambios'}</button>
      {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
    </div>
  )
}

function GymForm({ settings }: { settings: GymSettings }) {
  const [form, setForm] = useState({
    name: settings.name,
    slogan: settings.slogan,
    since_year: settings.since_year?.toString() ?? '',
    address: settings.address,
    address_notes: settings.address_notes,
    phone: settings.phone,
    whatsapp: settings.whatsapp,
  })
  const { busy, msg, save } = useSaveSettings()
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value })

  function submit(e: FormEvent) {
    e.preventDefault()
    save({
      ...form,
      name: form.name.trim(),
      phone: form.phone.replace(/\D/g, ''),
      whatsapp: form.whatsapp.replace(/\D/g, ''),
      since_year: form.since_year ? Number(form.since_year) : null,
    })
  }

  return (
    <Card>
      <form onSubmit={submit}>
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="Nombre del gimnasio"><input className="input" value={form.name} onChange={set('name')} required /></Field>
          <Field label="Lema"><input className="input" value={form.slogan} onChange={set('slogan')} /></Field>
          <Field label="Desde (año)"><input className="input" inputMode="numeric" value={form.since_year} onChange={set('since_year')} pattern="\d{4}" /></Field>
          <Field label="Dirección"><input className="input" value={form.address} onChange={set('address')} /></Field>
          <div className="md:col-span-2">
            <Field label="Cómo llegar">
              <textarea className="input min-h-24 py-2.5" value={form.address_notes} onChange={set('address_notes')} />
            </Field>
          </div>
          <Field label="Teléfono"><input className="input" inputMode="tel" value={form.phone} onChange={set('phone')} /></Field>
          <Field label="WhatsApp del gimnasio"><input className="input" inputMode="tel" value={form.whatsapp} onChange={set('whatsapp')} /></Field>
        </div>
        <SaveBar busy={busy} msg={msg} />
      </form>
    </Card>
  )
}

function HoursForm({ settings }: { settings: GymSettings }) {
  const [days, setDays] = useState<OpeningDay[]>(structuredClone(settings.opening_hours))
  const { busy, msg, save } = useSaveSettings()

  const update = (i: number, fn: (d: OpeningDay) => void) => {
    const copy = structuredClone(days)
    fn(copy[i])
    setDays(copy)
  }

  function submit(e: FormEvent) {
    e.preventDefault()
    for (const d of days) {
      if (!d.day.trim()) return alert('Cada horario necesita un nombre (ej.: Sábados).')
      for (const r of d.ranges) if (!r.from || !r.to || r.from >= r.to) return alert(`Revisa las horas de "${d.day}": la hora de cierre debe ser después de la de apertura.`)
    }
    save({ opening_hours: days.map((d) => ({ ...d, ranges: d.closed ? [] : d.ranges })) })
  }

  return (
    <Card>
      <form onSubmit={submit} className="space-y-4">
        {days.map((d, i) => (
          <div key={i} className="rounded-xl border border-line p-4">
            <div className="flex flex-wrap items-center gap-3">
              <input className="input max-w-xs flex-1" value={d.day} onChange={(e) => update(i, (x) => { x.day = e.target.value })} aria-label="Días" />
              <label className="flex min-h-11 items-center gap-2 text-sm">
                <input type="checkbox" className="size-5 accent-[#F7941D]" checked={d.closed} onChange={(e) => update(i, (x) => { x.closed = e.target.checked })} />
                Cerrado
              </label>
              <button type="button" className="btn-ghost ml-auto" onClick={() => setDays(days.filter((_, j) => j !== i))} aria-label={`Quitar ${d.day}`}>
                <Icon name="trash" className="size-4" />
              </button>
            </div>
            {!d.closed && (
              <div className="mt-3 space-y-2">
                {d.ranges.map((r, j) => (
                  <div key={j} className="flex flex-wrap items-center gap-2">
                    <input type="time" className="input w-36" value={r.from} onChange={(e) => update(i, (x) => { x.ranges[j].from = e.target.value })} aria-label="Abre" />
                    <span className="text-muted">a</span>
                    <input type="time" className="input w-36" value={r.to} onChange={(e) => update(i, (x) => { x.ranges[j].to = e.target.value })} aria-label="Cierra" />
                    <button type="button" className="btn-ghost size-11 p-0" onClick={() => update(i, (x) => { x.ranges.splice(j, 1) })} aria-label="Quitar franja">
                      <Icon name="x" className="size-4" />
                    </button>
                  </div>
                ))}
                <button type="button" className="text-sm text-accent" onClick={() => update(i, (x) => { x.ranges.push({ from: '08:00', to: '12:00' }) })}>
                  + Agregar franja
                </button>
              </div>
            )}
          </div>
        ))}
        <button type="button" className="btn-ghost" onClick={() => setDays([...days, { day: '', closed: false, ranges: [{ from: '08:00', to: '12:00' }] }])}>
          <Icon name="plus" className="size-4" /> Agregar día
        </button>
        <SaveBar busy={busy} msg={msg} />
      </form>
    </Card>
  )
}

function RemindersForm({ settings }: { settings: GymSettings }) {
  const [daysText, setDaysText] = useState(settings.reminder_days.join(', '))
  const [goal, setGoal] = useState(String(settings.active_members_goal))
  const [income, setIncome] = useState(settings.monthly_income_goal?.toString() ?? '')
  const { busy, msg, save } = useSaveSettings()

  function submit(e: FormEvent) {
    e.preventDefault()
    const parts = daysText.split(/[,\s]+/).filter(Boolean)
    const days = parts.map(Number)
    if (days.some((n) => !Number.isInteger(n) || n < 0 || n > 30)) return alert('Los días de recordatorio deben ser números enteros entre 0 y 30, separados por coma.')
    const goalN = Number(goal)
    if (!Number.isInteger(goalN) || goalN < 1) return alert('La meta de usuarios debe ser un número mayor que cero.')
    const incomeN = income.trim() === '' ? null : Number(income.replace(/\D/g, ''))
    save({
      reminder_days: [...new Set(days)].sort((a, b) => b - a),
      active_members_goal: goalN,
      monthly_income_goal: incomeN,
    })
  }

  return (
    <Card>
      <form onSubmit={submit}>
        <div className="grid gap-4 md:grid-cols-3">
          <Field label="Días de recordatorio antes del vencimiento" hint="Separados por coma. 0 = el mismo día.">
            <input className="input" value={daysText} onChange={(e) => setDaysText(e.target.value)} />
          </Field>
          <Field label="Meta de usuarios activos">
            <input className="input" inputMode="numeric" value={goal} onChange={(e) => setGoal(e.target.value)} />
          </Field>
          <Field label="Meta de ingresos del mes" hint={income ? formatMoney(Number(income.replace(/\D/g, ''))) : 'Vacía hasta que la definas.'}>
            <input className="input" inputMode="numeric" value={income} onChange={(e) => setIncome(e.target.value.replace(/\D/g, ''))} placeholder="Sin meta" />
          </Field>
        </div>
        <SaveBar busy={busy} msg={msg} />
      </form>
    </Card>
  )
}

const VARIABLES = ['{nombre}', '{plan}', '{fecha_vencimiento}', '{valor}', '{medios_pago}']

function TemplateForm({ settings }: { settings: GymSettings }) {
  const [text, setText] = useState(settings.whatsapp_template)
  const { busy, msg, save } = useSaveSettings()
  const preview = text
    .replaceAll('{nombre}', 'Laura')
    .replaceAll('{plan}', 'Mensualidad sin asesoría')
    .replaceAll('{fecha_vencimiento}', '10 de enero')
    .replaceAll('{valor}', formatMoney(60000))
    .replaceAll('{medios_pago}', 'Efectivo o Nequi 3228583813')

  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Card>
        <form onSubmit={(e) => { e.preventDefault(); save({ whatsapp_template: text }) }}>
          <Field label="Plantilla del mensaje">
            <textarea className="input min-h-48 py-2.5" value={text} onChange={(e) => setText(e.target.value)} />
          </Field>
          <p className="mt-3 mb-2 text-sm text-muted">Toca una variable para agregarla:</p>
          <div className="flex flex-wrap gap-2">
            {VARIABLES.map((v) => (
              <button key={v} type="button" className="btn-ghost min-h-10 px-3 text-sm text-accent" onClick={() => setText(text + v)}>{v}</button>
            ))}
          </div>
          <SaveBar busy={busy} msg={msg} />
        </form>
      </Card>
      <Card>
        <h2 className="mb-3 text-lg font-semibold">Vista previa</h2>
        <div className="rounded-2xl rounded-tl-sm bg-[#0b3d2e] p-4 text-sm whitespace-pre-wrap text-[#e7fbe9]">{preview}</div>
        <p className="mt-3 text-xs text-muted">Ejemplo con datos ficticios. El mensaje se abre en WhatsApp para enviarlo a mano.</p>
      </Card>
    </div>
  )
}

/* ===== Catálogos simples: métodos de pago y turnos de caja ===== */
type CatalogTable = 'payment_methods' | 'cash_shift_types'
interface CatalogRow {
  id: string
  name: string
  details?: string
  is_cash?: boolean
  active: boolean
  sort_order: number
}

function CatalogEditor({ table }: { table: CatalogTable }) {
  const isPayments = table === 'payment_methods'
  const [rows, setRows] = useState<CatalogRow[] | null>(null)
  const [editing, setEditing] = useState<CatalogRow | 'new' | null>(null)
  const [error, setError] = useState('')

  async function load() {
    const { data } = await supabase.from(table).select('*').order('sort_order').order('name')
    setRows((data ?? []) as CatalogRow[])
  }
  useEffect(() => {
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [table])

  async function toggle(row: CatalogRow) {
    setError('')
    const { error } = await supabase.from(table).update({ active: !row.active }).eq('id', row.id)
    if (error) setError('No se pudo cambiar el estado.')
    load()
  }

  return (
    <Card>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted">
          {isPayments
            ? 'Los métodos que ya tienen movimientos no se borran: se desactivan.'
            : 'Turnos en los que se abre y se cierra la caja.'}
        </p>
        <button type="button" className="btn-primary" onClick={() => setEditing('new')}>
          <Icon name="plus" /> {isPayments ? 'Nuevo método' : 'Nuevo turno'}
        </button>
      </div>
      {error && <Notice kind="error">{error}</Notice>}
      {rows === null ? (
        <Spinner />
      ) : (
        <ul className="divide-y divide-line">
          {rows.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-3 py-3">
              <div className="min-w-0 flex-1">
                <p className={`font-semibold ${r.active ? '' : 'text-muted line-through'}`}>{r.name}</p>
                {r.details && <p className="text-sm text-muted">{r.details}</p>}
              </div>
              {r.is_cash && <Badge tone="ok">Efectivo · entra al conteo de caja</Badge>}
              {!r.active && <Badge tone="danger">Inactivo</Badge>}
              <button type="button" className="btn-ghost" onClick={() => setEditing(r)}>
                <Icon name="edit" className="size-4" /> Editar
              </button>
              <button type="button" className={r.active ? 'btn-ghost' : 'btn-ghost text-ok'} onClick={() => toggle(r)}>
                {r.active ? 'Desactivar' : 'Activar'}
              </button>
            </li>
          ))}
        </ul>
      )}
      {editing && (
        <Modal title={editing === 'new' ? (isPayments ? 'Nuevo método de pago' : 'Nuevo turno') : 'Editar'} open onClose={() => setEditing(null)}>
          <CatalogForm table={table} row={editing === 'new' ? null : editing} nextOrder={(rows?.length ?? 0) + 1} onDone={() => { setEditing(null); load() }} />
        </Modal>
      )}
    </Card>
  )
}

function CatalogForm({ table, row, nextOrder, onDone }: { table: CatalogTable; row: CatalogRow | null; nextOrder: number; onDone: () => void }) {
  const isPayments = table === 'payment_methods'
  const [name, setName] = useState(row?.name ?? '')
  const [details, setDetails] = useState(row?.details ?? '')
  const [sort, setSort] = useState(String(row?.sort_order ?? nextOrder))
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError('')
    const values: Record<string, unknown> = { name: name.trim(), sort_order: Number(sort) || 0 }
    if (isPayments) values.details = details.trim()
    const { error } = row ? await supabase.from(table).update(values).eq('id', row.id) : await supabase.from(table).insert(values)
    setBusy(false)
    if (error) setError(error.code === '23505' ? 'Ya existe uno con ese nombre.' : 'No se pudo guardar.')
    else onDone()
  }

  const fields: ReactNode = (
    <>
      <Field label="Nombre"><input className="input" value={name} onChange={(e) => setName(e.target.value)} required /></Field>
      {isPayments && (
        <Field label="Datos para el usuario" hint="Ej.: número de Nequi o de cuenta. Se muestra en el mensaje de WhatsApp.">
          <input className="input" value={details} onChange={(e) => setDetails(e.target.value)} />
        </Field>
      )}
      <Field label="Orden"><input className="input" inputMode="numeric" value={sort} onChange={(e) => setSort(e.target.value)} /></Field>
    </>
  )

  return (
    <form onSubmit={submit} className="space-y-4">
      {fields}
      {error && <Notice kind="error">{error}</Notice>}
      <button className="btn-primary w-full" disabled={busy}>{busy ? 'Guardando…' : 'Guardar'}</button>
    </form>
  )
}

/* ===== Usuarios: carga inicial y campos extra ===== */
const FIELD_TYPE_LABEL = { text: 'Texto', number: 'Número', date: 'Fecha', boolean: 'Sí / No' } as const
type FieldType = keyof typeof FIELD_TYPE_LABEL

interface CustomFieldRow {
  id: string
  key: string
  label: string
  field_type: FieldType
  active: boolean
  sort_order: number
}

function slugKey(label: string): string {
  const base = label
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 36)
  return /^[a-z]/.test(base) ? base : `campo_${base}`.slice(0, 40)
}

function MembersSettings({ settings }: { settings: GymSettings }) {
  const { busy, msg, save } = useSaveSettings()
  const [fields, setFields] = useState<CustomFieldRow[] | null>(null)
  const [label, setLabel] = useState('')
  const [type, setType] = useState<FieldType>('text')
  const [error, setError] = useState('')

  async function load() {
    const { data } = await supabase.from('member_custom_fields').select('*').order('sort_order').order('label')
    setFields((data ?? []) as CustomFieldRow[])
  }
  useEffect(() => {
    load()
  }, [])

  async function add(e: FormEvent) {
    e.preventDefault()
    setError('')
    const key = slugKey(label)
    if (!key || key === 'campo_') return setError('Escribe un nombre para el campo.')
    const { error } = await supabase
      .from('member_custom_fields')
      .insert({ key, label: label.trim(), field_type: type, sort_order: (fields?.length ?? 0) + 1 })
    if (error) return setError(error.code === '23505' ? 'Ya existe un campo con ese nombre.' : 'No se pudo crear el campo.')
    setLabel('')
    load()
  }

  async function update(f: CustomFieldRow, changes: Partial<CustomFieldRow>) {
    setError('')
    const { error } = await supabase.from('member_custom_fields').update(changes).eq('id', f.id)
    if (error) setError('No se pudo guardar el campo.')
    load()
  }

  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Card>
        <h2 className="mb-1 text-lg font-semibold">Carga inicial</h2>
        <p className="mb-4 text-sm text-muted">
          Pantalla para pasar los usuarios del cuaderno sin generar cobros. Desactívala cuando termines la migración.
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <Badge tone={settings.initial_load_enabled ? 'ok' : 'muted'}>{settings.initial_load_enabled ? 'Activa' : 'Desactivada'}</Badge>
          <button
            type="button"
            className="btn-ghost"
            disabled={busy}
            onClick={() => save({ initial_load_enabled: !settings.initial_load_enabled })}
          >
            {settings.initial_load_enabled ? 'Desactivar carga inicial' : 'Activar carga inicial'}
          </button>
        </div>
        <div className="mt-5 border-t border-line pt-4">
          <h3 className="font-semibold">Congelamientos</h3>
          <p className="mb-2 text-sm text-muted">Máximo de días que se puede congelar una membresía cada vez.</p>
          <div className="flex items-end gap-2">
            <input
              className="input money w-28"
              inputMode="numeric"
              defaultValue={settings.max_freeze_days}
              aria-label="Máximo de días de congelamiento"
              onBlur={(e) => {
                const n = Number(e.target.value.replace(/\D/g, ''))
                if (n >= 1 && n <= 365 && n !== settings.max_freeze_days) save({ max_freeze_days: n })
                else e.target.value = String(settings.max_freeze_days)
              }}
            />
            <span className="pb-2.5 text-sm text-muted">días</span>
          </div>
        </div>
        {msg && <div className="mt-3"><Notice kind={msg.kind}>{msg.text}</Notice></div>}
      </Card>

      <Card>
        <h2 className="mb-1 text-lg font-semibold">Campos extra de los usuarios</h2>
        <p className="mb-4 text-sm text-muted">Datos adicionales que quieras guardar de cada usuario. Todos son opcionales.</p>
        {fields === null ? (
          <Spinner />
        ) : (
          <ul className="mb-4 divide-y divide-line">
            {fields.map((f) => (
              <li key={f.id} className="flex flex-wrap items-center gap-2 py-2">
                <input
                  className="input max-w-56 flex-1"
                  defaultValue={f.label}
                  aria-label="Nombre del campo"
                  onBlur={(e) => e.target.value.trim() && e.target.value.trim() !== f.label && update(f, { label: e.target.value.trim() })}
                />
                <Badge>{FIELD_TYPE_LABEL[f.field_type]}</Badge>
                {!f.active && <Badge tone="danger">Inactivo</Badge>}
                <button type="button" className="btn-ghost ml-auto" onClick={() => update(f, { active: !f.active })}>
                  {f.active ? 'Desactivar' : 'Activar'}
                </button>
              </li>
            ))}
            {fields.length === 0 && <li className="py-2 text-sm text-muted">Aún no hay campos extra.</li>}
          </ul>
        )}
        <form onSubmit={add} className="flex flex-wrap items-end gap-2">
          <div className="min-w-40 flex-1">
            <Field label="Nuevo campo"><input className="input" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Ej.: EPS" /></Field>
          </div>
          <Field label="Tipo">
            <select className="input" value={type} onChange={(e) => setType(e.target.value as FieldType)}>
              {Object.entries(FIELD_TYPE_LABEL).map(([k, v]) => (
                <option key={k} value={k}>{v}</option>
              ))}
            </select>
          </Field>
          <button className="btn-primary"><Icon name="plus" /> Agregar</button>
        </form>
        {error && <div className="mt-3"><Notice kind="error">{error}</Notice></div>}
      </Card>
    </div>
  )
}
