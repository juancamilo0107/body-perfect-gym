import { useEffect, useState } from 'react'
import { useAuth } from '../auth/AuthContext'
import { Badge, Card, EmptyState, Notice, PageHeader, Spinner } from '../components/ui'
import { todayBogota } from '../lib/dates'
import { formatClock, formatDate } from '../lib/format'
import { supabase } from '../lib/supabase'
import { currentFortnight, fortnightEnd, fortnightLabel, formatHours, nextFortnight, prevFortnight, toShift, type ShiftRow } from '../lib/trainers'
import { PinForm } from './Trainers'

/** El entrenador ve sus propios turnos y horas. */
export function MyShifts() {
  const { profile } = useAuth()
  const [period, setPeriod] = useState(currentFortnight)
  const [shifts, setShifts] = useState<ShiftRow[] | null>(null)
  const [pinOpen, setPinOpen] = useState(false)
  const [msg, setMsg] = useState('')

  useEffect(() => {
    if (!profile) return
    supabase
      .from('trainer_shift_view')
      .select('*')
      .eq('trainer_id', profile.id)
      .gte('work_date', period)
      .lte('work_date', fortnightEnd(period))
      .order('clock_in')
      .then(({ data }) => setShifts((data ?? []).map(toShift)))
  }, [profile, period])

  const active = (shifts ?? []).filter((s) => s.status === 'active')
  const total = active.reduce((a, s) => a + (s.minutes ?? 0), 0)

  return (
    <>
      <PageHeader title="Mis turnos" subtitle="Tus entradas, salidas y horas por quincena." actions={<button type="button" className="btn-ghost" onClick={() => setPinOpen(true)}>Cambiar mi PIN</button>} />
      {msg && <div className="mb-4"><Notice kind="ok">{msg}</Notice></div>}
      <Card>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <button type="button" className="btn-ghost size-11 p-0" aria-label="Quincena anterior" onClick={() => setPeriod(prevFortnight(period))}>‹</button>
            <h2 className="min-w-56 text-center text-lg font-semibold">{fortnightLabel(period)}</h2>
            <button type="button" className="btn-ghost size-11 p-0" aria-label="Quincena siguiente" disabled={nextFortnight(period) > todayBogota()} onClick={() => setPeriod(nextFortnight(period))}>›</button>
          </div>
          <p className="text-right"><span className="text-sm text-muted">Total </span><span className="money text-2xl font-bold text-accent">{formatHours(total)}</span></p>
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
                  <p className={`font-medium ${s.status === 'voided' ? 'line-through' : ''}`}>{formatDate(s.work_date)} · {formatClock(s.clock_in)} → {s.clock_out ? formatClock(s.clock_out) : '…'}</p>
                  {s.correction_reason && <p className="text-xs text-muted">{s.status === 'voided' ? 'Anulado' : 'Corregido'}: {s.correction_reason}</p>}
                </div>
                {!s.clock_out && s.status === 'active' && <Badge tone="ok">En turno</Badge>}
                {s.needs_review && <Badge tone="danger">Por revisar</Badge>}
                <span className="money w-24 text-right">{formatHours(s.minutes)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {pinOpen && profile && (
        <PinForm trainerId={profile.id} name={profile.full_name} onClose={() => setPinOpen(false)} onDone={() => { setPinOpen(false); setMsg('PIN cambiado.') }} />
      )}
    </>
  )
}
