import { useEffect, useRef, useState, type FormEvent } from 'react'
import { type AuthAction, EXECUTES_ON_APPROVAL } from '../lib/authorizations'
import { rpcMessage } from '../lib/sales'
import { useSettings } from '../lib/settings'
import { supabase } from '../lib/supabase'
import { waNumber } from '../lib/whatsapp'
import { Icon } from './Icon'
import { Field, Modal, Notice } from './ui'

interface Props {
  action: AuthAction
  payload: Record<string, unknown>
  /** Texto corto que verá el dueño, p. ej. "Descuento de $10.000 a Ana Pérez" */
  summary: string
  /** Motivo ya escrito (anulaciones, congelamientos); si no viene, se pide aquí */
  reason?: string
  onClose: () => void
  /** PIN o aprobación de un descuento: devuelve el id para usarlo en la operación */
  onApproved: (authorizationId: string) => void
  /** Aprobación remota de anulación o congelamiento: la base ya la ejecutó */
  onExecuted: () => void
}

/** Autorización del dueño: PIN en el mostrador o solicitud remota (el dueño aprueba en su celular). */
export function AuthorizeModal({ action, payload, summary, reason: givenReason, onClose, onApproved, onExecuted }: Props) {
  const { settings } = useSettings()
  const [mode, setMode] = useState<'pin' | 'remote'>('pin')
  const [reason, setReason] = useState(givenReason ?? '')
  const [pin, setPin] = useState('')
  const [requestId, setRequestId] = useState<string | null>(null)
  const [status, setStatus] = useState<string>('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const callbacks = useRef({ onApproved, onExecuted })
  useEffect(() => {
    callbacks.current = { onApproved, onExecuted }
  })

  // Espera la respuesta del dueño en tiempo real (y revisa cada 15 s por si se cae la conexión)
  useEffect(() => {
    if (!requestId) return
    let done = false
    const handle = (st: string) => {
      if (done) return
      if (st !== 'pending') done = true
      setStatus(st)
      if (st === 'approved') callbacks.current.onApproved(requestId)
      if (st === 'used') callbacks.current.onExecuted()
    }
    const channel = supabase
      .channel(`auth-${requestId}`)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'authorizations', filter: `id=eq.${requestId}` }, (p) =>
        handle((p.new as { status: string }).status),
      )
      .subscribe()
    const timer = setInterval(async () => {
      const { data } = await supabase.from('authorizations').select('status').eq('id', requestId).maybeSingle()
      if (data && data.status !== 'pending') handle(data.status)
    }, 15000)
    return () => {
      clearInterval(timer)
      supabase.removeChannel(channel)
    }
  }, [requestId])

  async function submitPin(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    if (!reason.trim()) return setError('Escribe el motivo.')
    setBusy(true)
    setError('')
    const { data, error } = await supabase.rpc('authorize_with_pin', { p_action: action, p_payload: payload, p_summary: summary, p_reason: reason.trim(), p_pin: pin })
    setBusy(false)
    setPin('')
    if (error) return setError(rpcMessage(error))
    const res = data as { ok: boolean; id?: string; message?: string }
    if (!res.ok) return setError(res.message ?? 'No se pudo autorizar.')
    onApproved(res.id!)
  }

  async function sendRequest() {
    if (busy) return
    if (!reason.trim()) return setError('Escribe el motivo.')
    setBusy(true)
    setError('')
    const { data, error } = await supabase.rpc('request_authorization', { p_action: action, p_payload: payload, p_summary: summary, p_reason: reason.trim() })
    setBusy(false)
    if (error) return setError(rpcMessage(error))
    setRequestId(data as string)
    setStatus('pending')
  }

  async function cancelRequest() {
    if (requestId && status === 'pending') await supabase.rpc('cancel_authorization', { p_id: requestId })
    onClose()
  }

  const waText = `Solicitud de autorización en ${settings?.name ?? 'el gimnasio'}:\n${summary}\nMotivo: ${reason.trim()}\nRevísala en la app, en Autorizaciones.`
  const waUrl = settings?.whatsapp ? `https://wa.me/${waNumber(settings.whatsapp)}?text=${encodeURIComponent(waText)}` : null
  const executes = EXECUTES_ON_APPROVAL.includes(action)

  return (
    <Modal title="Autorización del dueño" open onClose={requestId ? cancelRequest : onClose}>
      <p className="mb-4 rounded-xl bg-violet/10 p-3 text-sm">{summary}</p>

      {requestId ? (
        <div className="space-y-4">
          {status === 'pending' && (
            <>
              <Notice kind="info">Solicitud enviada. Esperando la respuesta del dueño…</Notice>
              {waUrl && (
                <a href={waUrl} target="_blank" rel="noreferrer" className="btn w-full border border-wa/50 bg-wa/10 text-wa">
                  <Icon name="whatsapp" className="size-4" /> Avisar al dueño por WhatsApp
                </a>
              )}
              <button type="button" className="btn-ghost w-full" onClick={cancelRequest}>Cancelar solicitud</button>
            </>
          )}
          {status === 'rejected' && (
            <>
              <Notice kind="error">El dueño rechazó la solicitud.</Notice>
              <button type="button" className="btn-ghost w-full" onClick={onClose}>Cerrar</button>
            </>
          )}
          {(status === 'approved' || status === 'used') && <Notice kind="ok">Aprobada.</Notice>}
        </div>
      ) : (
        <>
          <div className="mb-4 grid grid-cols-2 gap-2" role="tablist">
            {(['pin', 'remote'] as const).map((m) => (
              <button
                key={m}
                type="button"
                role="tab"
                aria-selected={mode === m}
                className={mode === m ? 'btn-primary' : 'btn-ghost'}
                onClick={() => { setMode(m); setError('') }}
              >
                {m === 'pin' ? 'PIN del dueño' : 'Pedir a distancia'}
              </button>
            ))}
          </div>
          {givenReason === undefined && (
            <div className="mb-4">
              <Field label="Motivo (obligatorio)">
                <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} />
              </Field>
            </div>
          )}
          {mode === 'pin' ? (
            <form onSubmit={submitPin} className="space-y-4">
              <Field label="PIN del dueño" hint="Lo digita el dueño. Tras 5 intentos fallidos se bloquea 15 minutos.">
                <input
                  className="input money text-center text-2xl tracking-[0.5em]"
                  type="password"
                  inputMode="numeric"
                  autoComplete="off"
                  maxLength={6}
                  value={pin}
                  onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
                  autoFocus
                />
              </Field>
              {error && <Notice kind="error">{error}</Notice>}
              <button className="btn-primary w-full" disabled={busy || pin.length < 4}>{busy ? 'Verificando…' : 'Autorizar'}</button>
            </form>
          ) : (
            <div className="space-y-4">
              <p className="text-sm text-muted">
                El dueño recibe la solicitud en la pantalla Autorizaciones. {executes ? 'Si la aprueba, la operación se hace sola.' : 'Si la aprueba, podrás terminar el cobro.'}
              </p>
              {error && <Notice kind="error">{error}</Notice>}
              <button type="button" className="btn-primary w-full" disabled={busy} onClick={sendRequest}>{busy ? 'Enviando…' : 'Enviar solicitud'}</button>
            </div>
          )}
        </>
      )}
    </Modal>
  )
}
