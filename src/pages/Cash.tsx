import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { useAuth } from '../auth/AuthContext'
import { VoidModal } from '../components/PaymentModal'
import { Badge, Card, EmptyState, Field, Modal, Notice, PageHeader, Spinner } from '../components/ui'
import { expectedOf, toSession, useOpenSession, type CashSession } from '../lib/cash'
import { newKey, todayBogota } from '../lib/dates'
import { formatClock, formatDate, formatMoney } from '../lib/format'
import { isManager } from '../lib/roles'
import { rpcMessage } from '../lib/sales'
import { supabase } from '../lib/supabase'

interface Movement {
  id: string
  kind: 'in' | 'out'
  amount: number
  reason: string
  created_by: string
  created_at: string
  status: 'active' | 'voided'
  void_reason: string | null
}

const digits = (v: string) => v.replace(/\D/g, '')
const moneyInput = (v: string) => (v ? Number(v).toLocaleString('es-CO') : '')

/** Pagos por medio que no es efectivo, agrupados por método. */
async function nonCashByMethod(sessionIds: string[]) {
  if (sessionIds.length === 0) return {} as Record<string, Record<string, number>>
  const { data } = await supabase.from('payments').select('cash_session_id, method_name, amount').in('cash_session_id', sessionIds).eq('status', 'active').eq('is_cash', false)
  const out: Record<string, Record<string, number>> = {}
  for (const p of data ?? []) {
    const bySession = (out[p.cash_session_id] ??= {})
    bySession[p.method_name] = (bySession[p.method_name] ?? 0) + Number(p.amount)
  }
  return out
}

export function Cash() {
  const { profile } = useAuth()
  const manager = isManager(profile?.role)
  const { session, reload } = useOpenSession()
  const [names, setNames] = useState<Record<string, string>>({})
  const [msg, setMsg] = useState('')

  useEffect(() => {
    supabase.from('profiles').select('id, full_name').then(({ data }) => setNames(Object.fromEntries((data ?? []).map((p) => [p.id, p.full_name]))))
  }, [])

  if (session === undefined) return <Spinner />

  return (
    <>
      <PageHeader title="Caja" subtitle="Turnos de caja: apertura, movimientos y cierre." />
      {msg && <div className="mb-4"><Notice kind="ok">{msg}</Notice></div>}
      {session ? (
        <OpenSession session={session} names={names} manager={manager} canClose={manager || session.opened_by === profile?.id} onChange={reload} onClosed={(diff) => { setMsg(diff === 0 ? 'Caja cerrada. Cuadró exacto.' : `Caja cerrada con diferencia de ${diff > 0 ? '+' : '−'}${formatMoney(Math.abs(diff))}.`); reload() }} />
      ) : (
        <OpenForm onOpened={() => { setMsg('Caja abierta. Ya puedes cobrar.'); reload() }} />
      )}
      <DayClose names={names} refreshKey={session?.id ?? 'none'} />
    </>
  )
}

function OpenForm({ onOpened }: { onOpened: () => void }) {
  const [shifts, setShifts] = useState<{ id: string; name: string }[]>([])
  const [shiftId, setShiftId] = useState('')
  const [base, setBase] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    supabase.from('cash_shift_types').select('id, name').eq('active', true).order('sort_order').then(({ data }) => {
      const list = data ?? []
      setShifts(list)
      // Antes del mediodía sugiere el primer turno; después, el segundo
      const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Bogota', hour: 'numeric', hour12: false }).format(new Date()))
      setShiftId((hour >= 12 && list[1] ? list[1] : list[0])?.id ?? '')
    })
  }, [])

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    if (base === '') return setError('Escribe la base (puede ser 0).')
    setBusy(true)
    setError('')
    const { error } = await supabase.rpc('open_cash_session', { p_shift_type_id: shiftId, p_opening_amount: Number(base) })
    setBusy(false)
    if (error) return setError(rpcMessage(error))
    onOpened()
  }

  return (
    <Card className="max-w-lg">
      <h2 className="mb-1 text-lg font-semibold">Abrir caja</h2>
      <p className="mb-4 text-sm text-muted">No hay caja abierta. Sin caja abierta no se puede cobrar.</p>
      <form onSubmit={submit} className="space-y-4">
        <Field label="Turno">
          <select className="input" value={shiftId} onChange={(e) => setShiftId(e.target.value)}>
            {shifts.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </Field>
        <Field label="Base en efectivo" hint="El efectivo con que empieza el turno.">
          <input className="input money" inputMode="numeric" value={moneyInput(base)} onChange={(e) => setBase(digits(e.target.value))} placeholder="0" />
        </Field>
        {error && <Notice kind="error">{error}</Notice>}
        <button className="btn-primary w-full" disabled={busy || !shiftId}>{busy ? 'Abriendo…' : 'Abrir caja'}</button>
      </form>
    </Card>
  )
}

function OpenSession({ session, names, manager, canClose, onChange, onClosed }: {
  session: CashSession
  names: Record<string, string>
  manager: boolean
  canClose: boolean
  onChange: () => void
  onClosed: (diff: number) => void
}) {
  const [movements, setMovements] = useState<Movement[]>([])
  const [others, setOthers] = useState<Record<string, number>>({})
  const [modal, setModal] = useState<'in' | 'out' | { void: Movement } | null>(null)
  const [counted, setCounted] = useState('')
  const [notes, setNotes] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const [{ data }, byMethod] = await Promise.all([
      supabase.from('cash_movements').select('*').eq('cash_session_id', session.id).order('created_at'),
      nonCashByMethod([session.id]),
    ])
    setMovements((data ?? []).map((m) => ({ ...m, amount: Number(m.amount) })) as Movement[])
    setOthers(byMethod[session.id] ?? {})
  }, [session.id])

  useEffect(() => {
    load()
  }, [load, session])

  const expected = expectedOf(session)
  const countedN = counted === '' ? null : Number(counted)
  const diff = countedN === null ? null : countedN - expected

  async function close(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    if (countedN === null) return setError('Cuenta el efectivo y escribe el total.')
    if (diff !== 0 && !notes.trim() && !confirm('Hay diferencia y no escribiste nota. ¿Cerrar de todos modos?')) return
    setBusy(true)
    setError('')
    const { data, error } = await supabase.rpc('close_cash_session', { p_session_id: session.id, p_counted: countedN, p_notes: notes.trim() || null })
    setBusy(false)
    if (error) return setError(rpcMessage(error))
    onClosed(Number(data))
  }

  return (
    <div className="grid gap-5 lg:grid-cols-[1fr_22rem]">
      <div className="space-y-5">
        <Card>
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <h2 className="text-lg font-semibold">Turno {session.shift_name}</h2>
            <Badge tone="ok">Abierta</Badge>
            <span className="text-sm text-muted">
              {formatDate(session.business_date)} · abrió {names[session.opened_by] ?? '—'} a las {formatClock(session.opened_at)}
            </span>
          </div>
          <dl className="grid gap-2 text-sm sm:grid-cols-2">
            <Row label="Base" value={session.opening_amount} />
            <Row label="Ventas en efectivo" value={session.cash_sales} />
            <Row label="Entradas de efectivo" value={session.cash_in} />
            <Row label="Salidas de efectivo" value={session.cash_out ? -session.cash_out : 0} />
          </dl>
          <div className="mt-4 flex items-center justify-between rounded-xl bg-brand/10 p-3">
            <span className="font-semibold">Efectivo esperado en caja</span>
            <span className="money text-2xl font-bold text-accent">{formatMoney(expected)}</span>
          </div>
          <div className="mt-4">
            <p className="mb-1 text-sm font-semibold">Otros medios <span className="font-normal text-muted">(van aparte, no entran al conteo)</span></p>
            {Object.keys(others).length === 0 ? (
              <p className="text-sm text-muted">Sin pagos por otros medios.</p>
            ) : (
              Object.entries(others).map(([m, v]) => (
                <div key={m} className="flex justify-between text-sm"><span>{m}</span><span className="money">{formatMoney(v)}</span></div>
              ))
            )}
          </div>
        </Card>

        <Card>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-semibold">Movimientos de efectivo</h2>
            <div className="flex gap-2">
              <button type="button" className="btn-ghost" onClick={() => setModal('in')}>+ Entrada</button>
              <button type="button" className="btn-ghost" onClick={() => setModal('out')}>− Salida</button>
            </div>
          </div>
          {movements.length === 0 ? (
            <EmptyState>Sin entradas ni salidas en este turno.</EmptyState>
          ) : (
            <ul className="divide-y divide-line">
              {movements.map((m) => (
                <li key={m.id} className={`flex flex-wrap items-center gap-3 py-2.5 ${m.status === 'voided' ? 'opacity-60' : ''}`}>
                  <div className="min-w-0 flex-1">
                    <p className={m.status === 'voided' ? 'line-through' : ''}>{m.reason}</p>
                    <p className="text-xs text-muted">{formatClock(m.created_at)} · {names[m.created_by] ?? '—'}{m.void_reason ? ` · Anulado: ${m.void_reason}` : ''}</p>
                  </div>
                  <span className={`money ${m.kind === 'in' ? 'text-ok' : 'text-danger'}`}>{m.kind === 'in' ? '+' : '−'}{formatMoney(m.amount)}</span>
                  {manager && m.status === 'active' && (
                    <button type="button" className="text-xs text-danger" onClick={() => setModal({ void: m })}>Anular</button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <Card className="h-fit lg:sticky lg:top-6">
        <h2 className="mb-3 text-lg font-semibold">Cerrar turno</h2>
        {canClose ? (
          <form onSubmit={close} className="space-y-4">
            <Field label="Efectivo contado" hint="Cuenta billetes y monedas. Nequi y otros medios no se cuentan aquí.">
              <input className="input money text-lg" inputMode="numeric" value={moneyInput(counted)} onChange={(e) => setCounted(digits(e.target.value))} placeholder="0" />
            </Field>
            {diff !== null && (
              <div className={`rounded-xl border p-3 text-sm ${diff === 0 ? 'border-ok/40 text-ok' : 'border-danger/40 text-danger'}`}>
                {diff === 0 ? 'Cuadra exacto.' : `${diff > 0 ? 'Sobran' : 'Faltan'} ${formatMoney(Math.abs(diff))}`}
              </div>
            )}
            <Field label="Nota (opcional)">
              <input className="input" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Explica la diferencia si la hay" />
            </Field>
            {error && <Notice kind="error">{error}</Notice>}
            <button className="btn-primary w-full" disabled={busy}>{busy ? 'Cerrando…' : 'Cerrar caja'}</button>
          </form>
        ) : (
          <p className="text-sm text-muted">Solo quien abrió la caja, el Dueño o un Administrador pueden cerrarla.</p>
        )}
      </Card>

      {(modal === 'in' || modal === 'out') && (
        <MovementModal kind={modal} onClose={() => setModal(null)} onDone={() => { setModal(null); onChange(); load() }} />
      )}
      {modal && typeof modal === 'object' && (
        <VoidModal
          title="Anular movimiento"
          warning={`Se anula ${modal.void.kind === 'in' ? 'la entrada' : 'la salida'} de ${formatMoney(modal.void.amount)}.`}
          onClose={() => setModal(null)}
          onConfirm={async (reason) => {
            const { error } = await supabase.rpc('void_cash_movement', { p_id: modal.void.id, p_reason: reason })
            if (error) return rpcMessage(error)
            setModal(null)
            onChange()
            load()
            return null
          }}
        />
      )}
    </div>
  )
}

function Row({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex justify-between rounded-lg border border-line px-3 py-2">
      <dt className="text-muted">{label}</dt>
      <dd className="money">{value < 0 ? `−${formatMoney(-value)}` : formatMoney(value)}</dd>
    </div>
  )
}

function MovementModal({ kind, onClose, onDone }: { kind: 'in' | 'out'; onClose: () => void; onDone: () => void }) {
  const [amount, setAmount] = useState('')
  const [reason, setReason] = useState('')
  const [key] = useState(newKey)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    if (!Number(amount)) return setError('Escribe el valor.')
    if (!reason.trim()) return setError('El motivo es obligatorio.')
    setBusy(true)
    setError('')
    const { error } = await supabase.rpc('add_cash_movement', { p_idempotency_key: key, p_kind: kind, p_amount: Number(amount), p_reason: reason.trim() })
    if (error) {
      setBusy(false)
      return setError(rpcMessage(error))
    }
    onDone()
  }

  return (
    <Modal title={kind === 'in' ? 'Entrada de efectivo' : 'Salida de efectivo'} open onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <Field label="Valor">
          <input className="input money" inputMode="numeric" value={moneyInput(amount)} onChange={(e) => setAmount(digits(e.target.value))} autoFocus />
        </Field>
        <Field label="Motivo (obligatorio)">
          <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder={kind === 'in' ? 'Ej.: cambio traído del banco' : 'Ej.: compra de agua para el gimnasio'} />
        </Field>
        {error && <Notice kind="error">{error}</Notice>}
        <button className="btn-primary w-full" disabled={busy}>{busy ? 'Guardando…' : 'Guardar'}</button>
      </form>
    </Modal>
  )
}

/** Cierre del día: suma los turnos de una fecha. */
function DayClose({ names, refreshKey }: { names: Record<string, string>; refreshKey: string }) {
  const [date, setDate] = useState(todayBogota)
  const [sessions, setSessions] = useState<CashSession[] | null>(null)
  const [others, setOthers] = useState<Record<string, Record<string, number>>>({})

  useEffect(() => {
    supabase.from('cash_session_summary').select('*').eq('business_date', date).order('opened_at').then(async ({ data }) => {
      const list = (data ?? []).map(toSession)
      setOthers(await nonCashByMethod(list.map((s) => s.id)))
      setSessions(list)
    })
  }, [date, refreshKey])

  const closed = sessions?.filter((s) => s.status === 'closed') ?? []
  const totalOthers: Record<string, number> = {}
  for (const s of sessions ?? []) for (const [m, v] of Object.entries(others[s.id] ?? {})) totalOthers[m] = (totalOthers[m] ?? 0) + v
  const sum = (f: (s: CashSession) => number) => (sessions ?? []).reduce((a, s) => a + f(s), 0)

  return (
    <Card className="mt-5">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <h2 className="text-lg font-semibold">Cierre del día</h2>
        <label className="flex items-center gap-2 text-sm">
          <span className="text-muted">Fecha</span>
          <input type="date" className="input w-44" value={date} max={todayBogota()} onChange={(e) => e.target.value && setDate(e.target.value)} />
        </label>
      </div>
      {sessions === null ? (
        <Spinner />
      ) : sessions.length === 0 ? (
        <EmptyState>No hubo turnos de caja el {formatDate(date)}.</EmptyState>
      ) : (
        <>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[44rem] text-sm [&_td]:px-2 [&_th]:px-2">
              <thead className="text-left text-muted">
                <tr>
                  <th className="py-2 font-medium">Turno</th>
                  <th className="font-medium">Abrió / cerró</th>
                  <th className="text-right font-medium">Base</th>
                  <th className="text-right font-medium">Ventas efectivo</th>
                  <th className="text-right font-medium">Esperado</th>
                  <th className="text-right font-medium">Contado</th>
                  <th className="text-right font-medium">Diferencia</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {sessions.map((s) => (
                  <tr key={s.id}>
                    <td className="py-2.5">{s.shift_name} {s.status === 'open' && <Badge tone="ok">Abierta</Badge>}</td>
                    <td className="text-muted">{names[s.opened_by] ?? '—'} {formatClock(s.opened_at)}{s.closed_at && ` · ${names[s.closed_by ?? ''] ?? '—'} ${formatClock(s.closed_at)}`}</td>
                    <td className="money text-right">{formatMoney(s.opening_amount)}</td>
                    <td className="money text-right">{formatMoney(s.cash_sales)}</td>
                    <td className="money text-right">{formatMoney(s.status === 'closed' ? s.expected_cash ?? 0 : expectedOf(s))}</td>
                    <td className="money text-right">{s.counted_cash === null ? '—' : formatMoney(s.counted_cash)}</td>
                    <td className={`money text-right ${s.difference ? 'text-danger' : 'text-ok'}`}>{s.difference === null ? '—' : `${s.difference > 0 ? '+' : s.difference < 0 ? '−' : ''}${formatMoney(Math.abs(s.difference))}`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {sessions.some((s) => s.close_notes) && (
            <ul className="mt-2 space-y-1 text-xs text-muted">
              {sessions.filter((s) => s.close_notes).map((s) => <li key={s.id}>{s.shift_name}: {s.close_notes}</li>)}
            </ul>
          )}
          <div className="mt-4 grid gap-3 sm:grid-cols-3">
            <Total label="Ventas en efectivo" value={sum((s) => s.cash_sales)} />
            <Total label="Otros medios" value={Object.values(totalOthers).reduce((a, b) => a + b, 0)} detail={Object.entries(totalOthers).map(([m, v]) => `${m}: ${formatMoney(v)}`).join(' · ')} />
            <Total label="Diferencia de caja" value={closed.reduce((a, s) => a + (s.difference ?? 0), 0)} tone />
          </div>
        </>
      )}
    </Card>
  )
}

function Total({ label, value, detail, tone }: { label: string; value: number; detail?: string; tone?: boolean }) {
  return (
    <div className="rounded-xl border border-line p-3">
      <p className="text-sm text-muted">{label}</p>
      <p className={`money text-xl font-bold ${tone ? (value === 0 ? 'text-ok' : 'text-danger') : ''}`}>{value < 0 ? `−${formatMoney(-value)}` : formatMoney(value)}</p>
      {detail && <p className="text-xs text-muted">{detail}</p>}
    </div>
  )
}
