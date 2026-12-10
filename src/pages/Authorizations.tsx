import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { useAuth } from '../auth/AuthContext'
import { Badge, Card, EmptyState, Field, Notice, PageHeader, Spinner, type BadgeTone } from '../components/ui'
import { ACTION_LABEL, AUTH_STATUS_LABEL, type AuthorizationRow } from '../lib/authorizations'
import { formatDateTime } from '../lib/format'
import { rpcMessage } from '../lib/sales'
import { supabase } from '../lib/supabase'

const STATUS_TONE: Record<AuthorizationRow['status'], BadgeTone> = {
  pending: 'warn',
  approved: 'accent',
  rejected: 'danger',
  used: 'ok',
  cancelled: 'muted',
}

export function Authorizations() {
  const { profile } = useAuth()
  const isOwner = profile?.role === 'owner'
  const canDecide = profile?.role === 'owner' || profile?.role === 'admin'
  const [rows, setRows] = useState<AuthorizationRow[] | null>(null)
  const [names, setNames] = useState<Record<string, string>>({})
  const [busyId, setBusyId] = useState<string | null>(null)
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)

  const load = useCallback(async () => {
    const { data } = await supabase.from('authorizations').select('*').order('created_at', { ascending: false }).limit(80)
    setRows((data ?? []) as AuthorizationRow[])
  }, [])

  useEffect(() => {
    load()
    supabase.from('profiles').select('id, full_name').then(({ data }) => setNames(Object.fromEntries((data ?? []).map((p) => [p.id, p.full_name]))))
    const channel = supabase
      .channel('authorizations-list')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'authorizations' }, () => load())
      .subscribe()
    return () => {
      supabase.removeChannel(channel)
    }
  }, [load])

  async function decide(row: AuthorizationRow, approve: boolean) {
    if (busyId) return
    setBusyId(row.id)
    setMsg(null)
    const { data, error } = await supabase.rpc('decide_authorization', { p_id: row.id, p_approve: approve })
    setBusyId(null)
    if (error) setMsg({ kind: 'error', text: rpcMessage(error) })
    else setMsg({ kind: 'ok', text: data === 'rejected' ? 'Solicitud rechazada.' : data === 'executed' ? 'Aprobada y aplicada.' : 'Aprobada. El empleado ya puede terminar el cobro.' })
    load()
  }

  if (rows === null) return <Spinner />
  const pending = rows.filter((r) => r.status === 'pending')
  const history = rows.filter((r) => r.status !== 'pending')

  return (
    <>
      <PageHeader title="Autorizaciones" subtitle={canDecide ? 'Aprueba o rechaza lo que pide el personal. Se actualiza solo.' : 'Historial de autorizaciones del dueño.'} />
      {msg && <div className="mb-4"><Notice kind={msg.kind}>{msg.text}</Notice></div>}

      <div className="grid gap-5 lg:grid-cols-[1fr_22rem]">
        <div className="space-y-5">
          <Card>
            <h2 className="mb-3 text-lg font-semibold">Pendientes {pending.length > 0 && <Badge tone="warn">{pending.length}</Badge>}</h2>
            {pending.length === 0 ? (
              <EmptyState>No hay solicitudes pendientes.</EmptyState>
            ) : (
              <ul className="space-y-3">
                {pending.map((r) => (
                  <li key={r.id} className="rounded-xl border border-warn/40 bg-warn/5 p-4">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone="brand">{ACTION_LABEL[r.action]}</Badge>
                      <span className="text-sm text-muted">{names[r.requested_by] ?? '—'} · {formatDateTime(r.created_at)}</span>
                    </div>
                    <p className="mt-2 font-semibold">{r.summary}</p>
                    <p className="text-sm"><span className="text-muted">Motivo:</span> {r.reason}</p>
                    {canDecide && (
                      <div className="mt-3 grid grid-cols-2 gap-2">
                        <button type="button" className="btn-danger" disabled={busyId === r.id} onClick={() => decide(r, false)}>Rechazar</button>
                        <button type="button" className="btn-primary" disabled={busyId === r.id} onClick={() => decide(r, true)}>Aprobar</button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card>
            <h2 className="mb-3 text-lg font-semibold">Historial</h2>
            {history.length === 0 ? (
              <EmptyState>Sin autorizaciones todavía.</EmptyState>
            ) : (
              <ul className="divide-y divide-line">
                {history.map((r) => (
                  <li key={r.id} className="py-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone={STATUS_TONE[r.status]}>{AUTH_STATUS_LABEL[r.status]}</Badge>
                      <span className="text-sm font-semibold">{ACTION_LABEL[r.action]}</span>
                      <span className="text-xs text-muted">{r.method === 'pin' ? 'PIN en mostrador' : 'Aprobación remota'}</span>
                    </div>
                    <p className="mt-1 text-sm">{r.summary}</p>
                    <p className="text-xs text-muted">
                      Pidió {names[r.requested_by] ?? '—'} · {formatDateTime(r.created_at)} · Motivo: {r.reason}
                      {r.decided_by && ` · Decidió ${names[r.decided_by] ?? '—'}`}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
        {isOwner && <PinCard />}
      </div>
    </>
  )
}

function PinCard() {
  const [hasPin, setHasPin] = useState<boolean | null>(null)
  const [pin, setPin] = useState('')
  const [pin2, setPin2] = useState('')
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    supabase.rpc('has_owner_pin').then(({ data }) => setHasPin(Boolean(data)))
  }, [])

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    if (!/^\d{4,6}$/.test(pin)) return setMsg({ kind: 'error', text: 'El PIN debe tener de 4 a 6 números.' })
    if (pin !== pin2) return setMsg({ kind: 'error', text: 'Los PIN no coinciden.' })
    setBusy(true)
    const { error } = await supabase.rpc('set_owner_pin', { p_pin: pin })
    setBusy(false)
    if (error) return setMsg({ kind: 'error', text: rpcMessage(error) })
    setPin('')
    setPin2('')
    setHasPin(true)
    setMsg({ kind: 'ok', text: 'PIN guardado.' })
  }

  const pinInput = (value: string, set: (v: string) => void) => (
    <input className="input money text-center text-xl tracking-[0.4em]" type="password" inputMode="numeric" autoComplete="new-password" maxLength={6} value={value} onChange={(e) => set(e.target.value.replace(/\D/g, ''))} />
  )

  return (
    <Card className="h-fit">
      <h2 className="mb-1 text-lg font-semibold">Mi PIN de autorización</h2>
      <p className="mb-4 text-sm text-muted">
        {hasPin === null ? '' : hasPin ? 'Ya tienes PIN. Puedes cambiarlo.' : 'Aún no tienes PIN. Defínelo para autorizar en el mostrador.'} Se guarda cifrado; nadie puede verlo.
      </p>
      <form onSubmit={submit} className="space-y-3">
        <Field label="Nuevo PIN (4 a 6 números)">{pinInput(pin, setPin)}</Field>
        <Field label="Repite el PIN">{pinInput(pin2, setPin2)}</Field>
        {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
        <button className="btn-primary w-full" disabled={busy}>{busy ? 'Guardando…' : 'Guardar PIN'}</button>
      </form>
    </Card>
  )
}
