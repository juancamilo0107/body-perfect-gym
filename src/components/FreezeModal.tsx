import { useState, type FormEvent } from 'react'
import { useAuth } from '../auth/AuthContext'
import { addDays, todayBogota } from '../lib/dates'
import { formatDate } from '../lib/format'
import { isManager } from '../lib/roles'
import { rpcMessage } from '../lib/sales'
import { useSettings } from '../lib/settings'
import { supabase } from '../lib/supabase'
import { AuthorizeModal } from './AuthorizeModal'
import { Field, Modal, Notice } from './ui'

export const FREEZE_REASONS = { viaje: 'Viaje', incapacidad: 'Incapacidad', otro: 'Otro' } as const
type ReasonType = keyof typeof FREEZE_REASONS

export function FreezeModal({ member, onClose, onDone }: { member: { id: string; full_name: string; due_date: string | null }; onClose: () => void; onDone: (msg: string) => void }) {
  const { profile } = useAuth()
  const { settings } = useSettings()
  const max = settings?.max_freeze_days ?? 30
  const today = todayBogota()
  const [start, setStart] = useState(today)
  const [days, setDays] = useState('7')
  const [reasonType, setReasonType] = useState<ReasonType>('viaje')
  const [notes, setNotes] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [authorizing, setAuthorizing] = useState(false)

  const daysN = Number(days) || 0
  const reasonText = `${FREEZE_REASONS[reasonType]}${notes.trim() ? `: ${notes.trim()}` : ''}`
  const payload = { member_id: member.id, days: daysN, start_date: start, reason_type: reasonType, notes: notes.trim() }

  async function run(authorizationId: string | null) {
    setBusy(true)
    setError('')
    const { error } = await supabase.rpc('freeze_member', {
      p_member_id: member.id,
      p_start: start,
      p_days: daysN,
      p_reason_type: reasonType,
      p_notes: notes.trim(),
      p_authorization_id: authorizationId,
    })
    setBusy(false)
    if (error) return setError(rpcMessage(error))
    onDone(`Membresía congelada ${daysN} días.`)
  }

  function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    if (daysN < 1 || daysN > max) return setError(`Los días deben estar entre 1 y ${max}.`)
    if (start < today) return setError('La fecha de inicio no puede ser pasada.')
    if (isManager(profile?.role)) run(null)
    else setAuthorizing(true)
  }

  if (authorizing) {
    return (
      <AuthorizeModal
        action="freeze"
        payload={payload}
        summary={`Congelar a ${member.full_name} ${daysN} días desde ${formatDate(start)}`}
        reason={reasonText}
        onClose={() => setAuthorizing(false)}
        onApproved={(id) => {
          setAuthorizing(false)
          run(id)
        }}
        onExecuted={() => onDone('El dueño aprobó: membresía congelada.')}
      />
    )
  }

  return (
    <Modal title="Congelar membresía" open onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <div className="grid grid-cols-2 gap-3">
          <Field label="Desde">
            <input type="date" className="input" value={start} min={today} max={addDays(today, 60)} onChange={(e) => e.target.value && setStart(e.target.value)} />
          </Field>
          <Field label={`Días (máximo ${max})`}>
            <input className="input money" inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value.replace(/\D/g, ''))} />
          </Field>
        </div>
        <Field label="Motivo">
          <select className="input" value={reasonType} onChange={(e) => setReasonType(e.target.value as ReasonType)}>
            {Object.entries(FREEZE_REASONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </Field>
        <Field label="Detalle (opcional)">
          <input className="input" value={notes} onChange={(e) => setNotes(e.target.value)} />
        </Field>
        {member.due_date && daysN > 0 && (
          <p className="rounded-xl bg-violet/10 p-3 text-sm">
            El vencimiento pasa de {formatDate(member.due_date)} a <strong>{formatDate(addDays(member.due_date, daysN))}</strong>.
          </p>
        )}
        {!isManager(profile?.role) && <p className="text-sm text-muted">Necesita autorización del dueño.</p>}
        {error && <Notice kind="error">{error}</Notice>}
        <button className="btn-primary w-full" disabled={busy}>{busy ? 'Guardando…' : 'Congelar'}</button>
      </form>
    </Modal>
  )
}
