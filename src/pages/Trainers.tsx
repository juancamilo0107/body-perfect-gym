import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { VoidModal } from '../components/PaymentModal'
import { Badge, Card, EmptyState, Field, Modal, Notice, PageHeader, Spinner } from '../components/ui'
import { todayBogota } from '../lib/dates'
import { formatClock, formatDate, formatDateTime, formatMoney } from '../lib/format'
import { rpcMessage } from '../lib/sales'
import { useSettings } from '../lib/settings'
import { supabase } from '../lib/supabase'
import {
  currentFortnight, fortnightEnd, fortnightLabel, formatHours, fromBogotaInput, nextFortnight, PAY_TYPE_LABEL, prevFortnight,
  toBogotaInput, toPayroll, toRate, toShift, type PayRate, type PayrollRow, type ShiftRow,
} from '../lib/trainers'

interface Trainer {
  id: string
  full_name: string
  active: boolean
}

interface Preview {
  period_start: string
  period_end: string
  pay_type: 'hourly' | 'salary'
  monthly_salary: number | null
  total_minutes: number
  amount: number
  pending_shifts: number
}

const digits = (v: string) => v.replace(/\D/g, '')
const moneyInput = (v: string) => (v ? Number(v).toLocaleString('es-CO') : '')

export function Trainers() {
  const [trainers, setTrainers] = useState<Trainer[] | null>(null)
  const [selectedId, setSelectedId] = useState('')
  const [reviewCount, setReviewCount] = useState(0)

  useEffect(() => {
    supabase.from('profiles').select('id, full_name, active').eq('role', 'trainer').order('full_name').then(({ data }) => {
      const list = (data ?? []) as Trainer[]
      setTrainers(list)
      setSelectedId((id) => id || list.find((t) => t.active)?.id || list[0]?.id || '')
    })
    supabase.from('trainer_shift_view').select('id', { count: 'exact', head: true }).eq('needs_review', true).then(({ count }) => setReviewCount(count ?? 0))
  }, [])

  if (trainers === null) return <Spinner />
  const selected = trainers.find((t) => t.id === selectedId)

  return (
    <>
      <PageHeader title="Entrenadores" subtitle="Turnos, tarifas y nómina quincenal." />
      {reviewCount > 0 && (
        <div className="mb-4"><Notice kind="error">Hay {reviewCount} {reviewCount === 1 ? 'turno' : 'turnos'} de más de 12 horas por revisar.</Notice></div>
      )}
      {trainers.length === 0 ? (
        <Card><EmptyState>No hay entrenadores. Créalos en Personal con el rol Entrenador.</EmptyState></Card>
      ) : (
        <>
          <div className="mb-5 flex flex-wrap gap-2" role="tablist">
            {trainers.map((t) => (
              <button key={t.id} type="button" role="tab" aria-selected={t.id === selectedId} className={t.id === selectedId ? 'btn-primary' : 'btn-ghost'} onClick={() => setSelectedId(t.id)}>
                {t.full_name}{!t.active && ' (inactivo)'}
              </button>
            ))}
          </div>
          {selected && <TrainerPanel key={selected.id} trainer={selected} />}
        </>
      )}
      <DefaultsCard />
    </>
  )
}

function TrainerPanel({ trainer }: { trainer: Trainer }) {
  const [period, setPeriod] = useState(currentFortnight)
  const [shifts, setShifts] = useState<ShiftRow[] | null>(null)
  const [rates, setRates] = useState<PayRate[]>([])
  const [payrolls, setPayrolls] = useState<PayrollRow[]>([])
  const [preview, setPreview] = useState<Preview | null>(null)
  const [modal, setModal] = useState<'rate' | 'pin' | 'add' | { edit: ShiftRow } | { voidShift: ShiftRow } | { voidPayroll: PayrollRow } | null>(null)
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const [s, r, p, pv] = await Promise.all([
      supabase.from('trainer_shift_view').select('*').eq('trainer_id', trainer.id).gte('work_date', period).lte('work_date', fortnightEnd(period)).order('clock_in'),
      supabase.from('trainer_pay_rates').select('*').eq('trainer_id', trainer.id).order('valid_from', { ascending: false }),
      supabase.from('payrolls').select('*').eq('trainer_id', trainer.id).order('period_start', { ascending: false }).limit(12),
      supabase.rpc('payroll_preview', { p_trainer_id: trainer.id, p_start: period }),
    ])
    setShifts((s.data ?? []).map(toShift))
    setRates((r.data ?? []).map(toRate))
    setPayrolls((p.data ?? []).map(toPayroll))
    setPreview(pv.data ? { ...(pv.data as Preview), amount: Number((pv.data as Preview).amount) } : null)
  }, [trainer.id, period])

  useEffect(() => {
    load()
  }, [load])

  function done(text: string) {
    setModal(null)
    setMsg({ kind: 'ok', text })
    load()
  }

  async function confirmPayroll() {
    if (busy || !preview) return
    if (!confirm(`¿Confirmar la nómina de ${trainer.full_name} por ${formatMoney(preview.amount)}? Se registra como gasto.`)) return
    setBusy(true)
    setMsg(null)
    const { error } = await supabase.rpc('confirm_payroll', { p_trainer_id: trainer.id, p_start: period })
    setBusy(false)
    if (error) return setMsg({ kind: 'error', text: rpcMessage(error) })
    done('Nómina confirmada y registrada como gasto.')
  }

  const current = rates.find((r) => r.valid_from <= todayBogota()) ?? rates[rates.length - 1]
  const confirmed = payrolls.find((p) => p.period_start === period && p.status === 'active')
  const periodEnded = fortnightEnd(period) < todayBogota()
  const open = shifts?.find((s) => s.status === 'active' && !s.clock_out)

  return (
    <div className="space-y-5">
      {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
      <div className="grid gap-5 lg:grid-cols-3">
        <Card>
          <p className="text-sm text-muted">Estado</p>
          <p className="mt-1 text-lg font-semibold">{open ? <span className="text-ok">En turno desde las {formatClock(open.clock_in)}</span> : 'Fuera de turno'}</p>
          <button type="button" className="btn-ghost mt-3" onClick={() => setModal('pin')}>Asignar PIN</button>
        </Card>
        <Card className="lg:col-span-2">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-sm text-muted">Forma de pago actual</p>
              <p className="mt-1 text-lg font-semibold">
                {current ? (current.pay_type === 'hourly' ? `${formatMoney(current.hourly_rate)} la hora` : `Sueldo ${formatMoney(current.monthly_salary)} al mes (${formatMoney((current.monthly_salary ?? 0) / 2)} por quincena)`) : 'Sin tarifa'}
              </p>
            </div>
            <button type="button" className="btn-ghost" onClick={() => setModal('rate')}>Cambiar tarifa</button>
          </div>
          {rates.length > 0 && (
            <ul className="mt-3 space-y-1 text-sm text-muted">
              {rates.map((r) => (
                <li key={r.id}>Desde {formatDate(r.valid_from)}: {PAY_TYPE_LABEL[r.pay_type]} · {formatMoney(r.pay_type === 'hourly' ? r.hourly_rate : r.monthly_salary)}{r.pay_type === 'hourly' ? '/hora' : '/mes'}</li>
              ))}
            </ul>
          )}
          <p className="mt-2 text-xs text-muted">Cambiar la tarifa no altera turnos ni nóminas ya confirmadas.</p>
        </Card>
      </div>

      <Card>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <button type="button" className="btn-ghost size-11 p-0" aria-label="Quincena anterior" onClick={() => setPeriod(prevFortnight(period))}>‹</button>
            <h2 className="min-w-56 text-center text-lg font-semibold">{fortnightLabel(period)}</h2>
            <button type="button" className="btn-ghost size-11 p-0" aria-label="Quincena siguiente" disabled={nextFortnight(period) > todayBogota()} onClick={() => setPeriod(nextFortnight(period))}>›</button>
          </div>
          {!confirmed && <button type="button" className="btn-ghost" onClick={() => setModal('add')}>+ Agregar turno a mano</button>}
        </div>
        {shifts === null ? (
          <Spinner />
        ) : shifts.length === 0 ? (
          <EmptyState>Sin turnos en esta quincena.</EmptyState>
        ) : (
          <ul className="divide-y divide-line">
            {shifts.map((s) => (
              <li key={s.id} className={`flex flex-wrap items-center gap-3 py-3 ${s.status === 'voided' ? 'opacity-60' : ''}`}>
                <div className="min-w-48 flex-1">
                  <p className={`font-medium ${s.status === 'voided' ? 'line-through' : ''}`}>
                    {formatDate(s.work_date)} · {formatClock(s.clock_in)} → {s.clock_out ? formatClock(s.clock_out) : '…'}
                  </p>
                  {s.correction_reason && <p className="text-xs text-muted">{s.status === 'voided' ? 'Anulado' : s.source === 'manual' ? 'Agregado a mano' : 'Corregido'}: {s.correction_reason}</p>}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {s.status === 'active' && !s.clock_out && <Badge tone="ok">En turno</Badge>}
                  {s.needs_review && <Badge tone="danger">Más de 12 h · revisar</Badge>}
                  {s.payroll_id && <Badge tone="accent">Pagado</Badge>}
                </div>
                <span className="money w-24 text-right">{formatHours(s.minutes)}</span>
                {s.status === 'active' && !s.payroll_id && (
                  <div className="flex gap-2">
                    <button type="button" className="btn-ghost" onClick={() => setModal({ edit: s })}>{s.needs_review ? 'Revisar' : 'Corregir'}</button>
                    <button type="button" className="btn-ghost text-danger" onClick={() => setModal({ voidShift: s })}>Anular</button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card>
        <h2 className="mb-3 text-lg font-semibold">Nómina de la quincena</h2>
        {confirmed ? (
          <div className="flex flex-wrap items-center gap-3">
            <Badge tone="ok">Confirmada</Badge>
            <span className="money text-2xl font-bold">{formatMoney(confirmed.amount)}</span>
            <span className="text-sm text-muted">{formatHours(confirmed.total_minutes)} · {formatDateTime(confirmed.confirmed_at)}</span>
            <button type="button" className="btn-ghost ml-auto text-danger" onClick={() => setModal({ voidPayroll: confirmed })}>Anular nómina</button>
          </div>
        ) : preview ? (
          <>
            <dl className="grid gap-3 sm:grid-cols-3">
              <div className="rounded-xl border border-line p-3"><dt className="text-sm text-muted">Forma de pago</dt><dd className="font-semibold">{PAY_TYPE_LABEL[preview.pay_type]}</dd></div>
              <div className="rounded-xl border border-line p-3"><dt className="text-sm text-muted">Horas trabajadas</dt><dd className="money text-xl font-bold">{formatHours(preview.total_minutes)}</dd></div>
              <div className="rounded-xl border border-line p-3"><dt className="text-sm text-muted">A pagar</dt><dd className="money text-xl font-bold text-accent">{formatMoney(preview.amount)}</dd></div>
            </dl>
            {preview.pay_type === 'salary' && <p className="mt-2 text-xs text-muted">Sueldo fijo: media mensualidad por quincena. Los turnos se registran igual.</p>}
            {preview.pending_shifts > 0 && <div className="mt-3"><Notice kind="error">Hay {preview.pending_shifts} {preview.pending_shifts === 1 ? 'turno abierto o por revisar' : 'turnos abiertos o por revisar'}. Corrígelos antes de confirmar.</Notice></div>}
            {!periodEnded && <p className="mt-3 text-sm text-muted">La quincena cierra el {formatDate(fortnightEnd(period))}. Se puede confirmar desde el día siguiente.</p>}
            <button type="button" className="btn-primary mt-4" disabled={busy || !periodEnded || preview.pending_shifts > 0} onClick={confirmPayroll}>
              {busy ? 'Confirmando…' : 'Confirmar nómina'}
            </button>
          </>
        ) : (
          <Spinner />
        )}
        {payrolls.length > 0 && (
          <>
            <h3 className="mt-6 mb-2 font-semibold">Historial</h3>
            <ul className="divide-y divide-line text-sm">
              {payrolls.map((p) => (
                <li key={p.id} className={`flex flex-wrap items-center gap-3 py-2 ${p.status === 'voided' ? 'opacity-60' : ''}`}>
                  <span className="flex-1">{fortnightLabel(p.period_start)}</span>
                  <span className="text-muted">{formatHours(p.total_minutes)}</span>
                  <span className={`money ${p.status === 'voided' ? 'line-through' : ''}`}>{formatMoney(p.amount)}</span>
                  {p.status === 'voided' && <Badge tone="danger">Anulada</Badge>}
                </li>
              ))}
            </ul>
          </>
        )}
      </Card>

      {modal === 'rate' && <RateForm trainer={trainer} onClose={() => setModal(null)} onDone={() => done('Tarifa guardada.')} />}
      {modal === 'pin' && <PinForm trainerId={trainer.id} name={trainer.full_name} onClose={() => setModal(null)} onDone={() => done('PIN asignado. Entrégaselo al entrenador.')} />}
      {modal === 'add' && <ShiftForm trainerId={trainer.id} shift={null} onClose={() => setModal(null)} onDone={() => done('Turno agregado.')} />}
      {modal && typeof modal === 'object' && 'edit' in modal && <ShiftForm trainerId={trainer.id} shift={modal.edit} onClose={() => setModal(null)} onDone={() => done('Turno corregido.')} />}
      {modal && typeof modal === 'object' && 'voidShift' in modal && (
        <VoidModal
          title="Anular turno"
          warning={`Se anula el turno del ${formatDate(modal.voidShift.work_date)}. No contará para la nómina.`}
          onClose={() => setModal(null)}
          onConfirm={async (reason) => {
            const { error } = await supabase.rpc('void_shift', { p_shift_id: modal.voidShift.id, p_reason: reason })
            if (error) return rpcMessage(error)
            done('Turno anulado.')
            return null
          }}
        />
      )}
      {modal && typeof modal === 'object' && 'voidPayroll' in modal && (
        <VoidModal
          title="Anular nómina"
          warning={`Se anula la nómina de ${formatMoney(modal.voidPayroll.amount)} y su gasto. Los turnos quedan libres para corregirlos y volver a confirmar.`}
          onClose={() => setModal(null)}
          onConfirm={async (reason) => {
            const { error } = await supabase.rpc('void_payroll', { p_payroll_id: modal.voidPayroll.id, p_reason: reason })
            if (error) return rpcMessage(error)
            done('Nómina anulada.')
            return null
          }}
        />
      )}
    </div>
  )
}

function RateForm({ trainer, onClose, onDone }: { trainer: Trainer; onClose: () => void; onDone: () => void }) {
  const { settings } = useSettings()
  const [type, setType] = useState<'hourly' | 'salary'>('hourly')
  const [amount, setAmount] = useState(String(settings?.default_hourly_rate ?? 10000))
  const [from, setFrom] = useState(currentFortnight)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  function changeType(t: 'hourly' | 'salary') {
    setType(t)
    setAmount(String(t === 'hourly' ? settings?.default_hourly_rate ?? 10000 : settings?.default_monthly_salary ?? 1000000))
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    if (amount === '') return setError('Escribe el valor.')
    setBusy(true)
    setError('')
    const { error } = await supabase.rpc('set_trainer_rate', { p_trainer_id: trainer.id, p_pay_type: type, p_amount: Number(amount), p_valid_from: from })
    setBusy(false)
    if (error) return setError(rpcMessage(error))
    onDone()
  }

  return (
    <Modal title={`Tarifa de ${trainer.full_name}`} open onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <div className="grid grid-cols-2 gap-2">
          {(['hourly', 'salary'] as const).map((t) => (
            <button key={t} type="button" className={type === t ? 'btn-primary' : 'btn-ghost'} onClick={() => changeType(t)}>{PAY_TYPE_LABEL[t]}</button>
          ))}
        </div>
        <Field label={type === 'hourly' ? 'Valor por hora' : 'Sueldo mensual'} hint={type === 'salary' ? `Se paga en dos quincenas de ${formatMoney(Number(amount) / 2)}.` : undefined}>
          <input className="input money" inputMode="numeric" value={moneyInput(amount)} onChange={(e) => setAmount(digits(e.target.value))} />
        </Field>
        <Field label="Aplica desde" hint="Los turnos anteriores a esta fecha conservan la tarifa que tenían.">
          <input type="date" className="input" value={from} onChange={(e) => e.target.value && setFrom(e.target.value)} />
        </Field>
        {error && <Notice kind="error">{error}</Notice>}
        <button className="btn-primary w-full" disabled={busy}>{busy ? 'Guardando…' : 'Guardar tarifa'}</button>
      </form>
    </Modal>
  )
}

export function PinForm({ trainerId, name, onClose, onDone }: { trainerId: string; name: string; onClose: () => void; onDone: () => void }) {
  const [pin, setPin] = useState('')
  const [pin2, setPin2] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    if (!/^\d{4,6}$/.test(pin)) return setError('El PIN debe tener de 4 a 6 números.')
    if (pin !== pin2) return setError('Los PIN no coinciden.')
    setBusy(true)
    const { error } = await supabase.rpc('set_trainer_pin', { p_trainer_id: trainerId, p_pin: pin })
    setBusy(false)
    if (error) return setError(rpcMessage(error))
    onDone()
  }

  const input = (v: string, set: (s: string) => void) => (
    <input className="input money text-center text-xl tracking-[0.4em]" type="password" inputMode="numeric" autoComplete="new-password" maxLength={6} value={v} onChange={(e) => set(digits(e.target.value))} />
  )

  return (
    <Modal title={`PIN de ${name}`} open onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <p className="text-sm text-muted">Con este PIN marca entrada y salida en el Reloj. Se guarda cifrado.</p>
        <Field label="Nuevo PIN (4 a 6 números)">{input(pin, setPin)}</Field>
        <Field label="Repite el PIN">{input(pin2, setPin2)}</Field>
        {error && <Notice kind="error">{error}</Notice>}
        <button className="btn-primary w-full" disabled={busy}>{busy ? 'Guardando…' : 'Guardar PIN'}</button>
      </form>
    </Modal>
  )
}

function ShiftForm({ trainerId, shift, onClose, onDone }: { trainerId: string; shift: ShiftRow | null; onClose: () => void; onDone: () => void }) {
  const today = todayBogota()
  const [inV, setIn] = useState(shift ? toBogotaInput(shift.clock_in) : `${today}T06:00`)
  const [outV, setOut] = useState(shift?.clock_out ? toBogotaInput(shift.clock_out) : shift ? '' : `${today}T12:00`)
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    if (!inV || !outV) return setError('Escribe la entrada y la salida.')
    if (!reason.trim()) return setError('El motivo es obligatorio.')
    setBusy(true)
    setError('')
    const args = { p_clock_in: fromBogotaInput(inV), p_clock_out: fromBogotaInput(outV), p_reason: reason.trim() }
    const { error } = shift
      ? await supabase.rpc('correct_shift', { p_shift_id: shift.id, ...args })
      : await supabase.rpc('add_manual_shift', { p_trainer_id: trainerId, ...args })
    setBusy(false)
    if (error) return setError(rpcMessage(error))
    onDone()
  }

  return (
    <Modal title={shift ? 'Corregir turno' : 'Agregar turno a mano'} open onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {shift?.needs_review && <Notice kind="info">Este turno pasó de 12 horas. Corrige la salida o confírmala con un motivo.</Notice>}
        <Field label="Entrada"><input type="datetime-local" className="input" value={inV} onChange={(e) => setIn(e.target.value)} /></Field>
        <Field label="Salida"><input type="datetime-local" className="input" value={outV} onChange={(e) => setOut(e.target.value)} /></Field>
        <Field label="Motivo (obligatorio)"><input className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Ej.: olvidó marcar la salida" /></Field>
        {error && <Notice kind="error">{error}</Notice>}
        <button className="btn-primary w-full" disabled={busy}>{busy ? 'Guardando…' : 'Guardar'}</button>
      </form>
    </Modal>
  )
}

function DefaultsCard() {
  const { settings, reload } = useSettings()
  const [hourly, setHourly] = useState('')
  const [salary, setSalary] = useState('')
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)

  useEffect(() => {
    if (settings) {
      setHourly(String(settings.default_hourly_rate))
      setSalary(String(settings.default_monthly_salary))
    }
  }, [settings])

  async function save(e: FormEvent) {
    e.preventDefault()
    const { error } = await supabase.from('gym_settings').update({ default_hourly_rate: Number(hourly) || 0, default_monthly_salary: Number(salary) || 0 }).eq('id', 1)
    setMsg(error ? { kind: 'error', text: 'No se pudo guardar.' } : { kind: 'ok', text: 'Guardado.' })
    reload()
  }

  return (
    <Card className="mt-5">
      <h2 className="mb-1 text-lg font-semibold">Tarifas por defecto</h2>
      <p className="mb-4 text-sm text-muted">Con estas tarifas arranca cada entrenador nuevo. No cambian las de los que ya existen.</p>
      <form onSubmit={save} className="flex flex-wrap items-end gap-3">
        <Field label="Valor por hora"><input className="input money w-40" inputMode="numeric" value={moneyInput(hourly)} onChange={(e) => setHourly(digits(e.target.value))} /></Field>
        <Field label="Sueldo mensual"><input className="input money w-44" inputMode="numeric" value={moneyInput(salary)} onChange={(e) => setSalary(digits(e.target.value))} /></Field>
        <button className="btn-primary">Guardar</button>
      </form>
      {msg && <div className="mt-3"><Notice kind={msg.kind}>{msg.text}</Notice></div>}
    </Card>
  )
}
