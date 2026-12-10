import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Badge, Card, EmptyState, Notice, PageHeader, Spinner } from '../components/ui'
import { todayBogota } from '../lib/dates'
import { formatDateTime } from '../lib/format'
import { rpcMessage } from '../lib/sales'
import { supabase } from '../lib/supabase'

interface RaffleRow {
  id: string
  raffle_month: string
  winner_member_id: string
  winner_name: string
  participants: number
  drawn_by: string
  drawn_at: string
  prize_membership_id: string | null
  awarded_at: string | null
}

const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre']
const monthLabel = (iso: string) => `${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`

export function Raffle() {
  const [rows, setRows] = useState<RaffleRow[] | null>(null)
  const [names, setNames] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)

  const load = useCallback(async () => {
    const [{ data }, { data: people }] = await Promise.all([
      supabase.from('raffles').select('*').order('raffle_month', { ascending: false }),
      supabase.from('profiles').select('id, full_name'),
    ])
    setRows((data ?? []) as RaffleRow[])
    setNames(Object.fromEntries((people ?? []).map((p) => [p.id, p.full_name])))
  }, [])

  useEffect(() => {
    load()
  }, [load])

  const month = `${todayBogota().slice(0, 7)}-01`
  const current = rows?.find((r) => r.raffle_month === month)

  async function draw() {
    if (busy) return
    if (!confirm(`¿Hacer la rifa de ${monthLabel(month)}? Solo se puede hacer una vez al mes.`)) return
    setBusy(true)
    setMsg(null)
    const { error } = await supabase.rpc('draw_raffle')
    setBusy(false)
    if (error) setMsg({ kind: 'error', text: rpcMessage(error) })
    load()
  }

  async function award(r: RaffleRow) {
    if (busy) return
    if (!confirm(`¿Registrar la Mensualidad de cortesía para ${r.winner_name}? Se suma a su vencimiento, a $0 y sin pasar por caja.`)) return
    setBusy(true)
    setMsg(null)
    const { error } = await supabase.rpc('award_raffle_prize', { p_raffle_id: r.id })
    setBusy(false)
    setMsg(error ? { kind: 'error', text: rpcMessage(error) } : { kind: 'ok', text: 'Premio registrado.' })
    load()
  }

  if (rows === null) return <Spinner />

  return (
    <>
      <PageHeader title="Rifa mensual" subtitle="Un ganador al azar entre los usuarios activos. Premio: Mensualidad de cortesía." />
      {msg && <div className="mb-4"><Notice kind={msg.kind}>{msg.text}</Notice></div>}

      <Card className="mb-5 text-center">
        <p className="text-sm text-muted">Rifa de {monthLabel(month)}</p>
        {current ? (
          <>
            <p className="mt-3 text-sm text-muted">Ganador</p>
            <Link to={`/usuarios/${current.winner_member_id}`} className="font-display block text-3xl font-bold text-accent hover:underline">{current.winner_name}</Link>
            <p className="mt-1 text-sm text-muted">Entre {current.participants} usuarios activos · {formatDateTime(current.drawn_at)}</p>
            <div className="mt-4">
              {current.prize_membership_id ? (
                <Badge tone="ok">Premio registrado</Badge>
              ) : (
                <button type="button" className="btn-primary" disabled={busy} onClick={() => award(current)}>Registrar premio</button>
              )}
            </div>
          </>
        ) : (
          <button type="button" className="btn-primary mt-4 px-8 text-lg" disabled={busy} onClick={draw}>{busy ? 'Rifando…' : 'Hacer la rifa'}</button>
        )}
      </Card>

      <Card>
        <h2 className="mb-3 text-lg font-semibold">Historial</h2>
        {rows.length === 0 ? (
          <EmptyState>Aún no se ha hecho ninguna rifa.</EmptyState>
        ) : (
          <ul className="divide-y divide-line">
            {rows.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-3 py-3">
                <div className="min-w-0 flex-1">
                  <p className="font-semibold capitalize">{monthLabel(r.raffle_month)}</p>
                  <p className="text-sm text-muted">
                    <Link to={`/usuarios/${r.winner_member_id}`} className="text-accent">{r.winner_name}</Link> · {r.participants} participantes · rifó {names[r.drawn_by] ?? '—'} · {formatDateTime(r.drawn_at)}
                  </p>
                </div>
                <Badge tone={r.prize_membership_id ? 'ok' : 'warn'}>{r.prize_membership_id ? 'Premio registrado' : 'Premio pendiente'}</Badge>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  )
}
