import { useCallback, useEffect, useState } from 'react'
import { Card, EmptyState, Modal, Notice, PageHeader, Spinner } from '../components/ui'
import { formatClock } from '../lib/format'
import { rpcMessage } from '../lib/sales'
import { supabase } from '../lib/supabase'
import { formatHours } from '../lib/trainers'

interface BoardRow {
  trainer_id: string
  full_name: string
  has_pin: boolean
  open_since: string | null
}

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'borrar', '0', 'ok']

/** Entrada y salida de entrenadores en la tablet del mostrador: nombre + PIN. */
export function Clock() {
  const [board, setBoard] = useState<BoardRow[] | null>(null)
  const [selected, setSelected] = useState<BoardRow | null>(null)
  const [pin, setPin] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ name: string; text: string } | null>(null)
  const [now, setNow] = useState(() => new Date())

  const load = useCallback(async () => {
    const { data } = await supabase.rpc('clock_board')
    setBoard((data ?? []) as BoardRow[])
  }, [])

  useEffect(() => {
    load()
    const t = setInterval(() => setNow(new Date()), 30000)
    return () => clearInterval(t)
  }, [load])

  useEffect(() => {
    if (!result) return
    const t = setTimeout(() => setResult(null), 5000)
    return () => clearTimeout(t)
  }, [result])

  function close() {
    setSelected(null)
    setPin('')
    setError('')
  }

  async function submit(value = pin) {
    if (!selected || busy || value.length < 4) return
    setBusy(true)
    setError('')
    const { data, error } = await supabase.rpc('clock_punch', { p_trainer_id: selected.trainer_id, p_pin: value })
    setBusy(false)
    setPin('')
    if (error) return setError(rpcMessage(error))
    const r = data as { ok: boolean; message?: string; action?: 'in' | 'out'; at?: string; minutes?: number }
    if (!r.ok) return setError(r.message ?? 'No se pudo registrar.')
    setResult({
      name: selected.full_name,
      text: r.action === 'in' ? `Entrada registrada a las ${formatClock(r.at!)}` : `Salida registrada a las ${formatClock(r.at!)} · trabajaste ${formatHours(r.minutes)}`,
    })
    close()
    load()
  }

  // Teclado físico también sirve
  useEffect(() => {
    if (!selected) return
    const onKey = (e: KeyboardEvent) => {
      if (/^[0-9]$/.test(e.key)) setPin((p) => (p.length >= 6 ? p : p + e.key))
      else if (e.key === 'Backspace') setPin((p) => p.slice(0, -1))
      else if (e.key === 'Enter') document.getElementById('clock-ok')?.click()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [selected])

  function press(k: string) {
    if (k === 'borrar') return setPin((p) => p.slice(0, -1))
    if (k === 'ok') return submit()
    if (pin.length >= 6) return
    setPin(pin + k)
  }

  if (board === null) return <Spinner />

  return (
    <>
      <PageHeader title="Reloj de entrenadores" subtitle="Toca tu nombre y escribe tu PIN para marcar entrada o salida." />
      {result && (
        <div className="mb-5">
          <Notice kind="ok"><strong>{result.name}:</strong> {result.text}</Notice>
        </div>
      )}
      {board.length === 0 ? (
        <Card><EmptyState>No hay entrenadores activos. Créalos en Personal con el rol Entrenador.</EmptyState></Card>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {board.map((t) => {
            const minutes = t.open_since ? Math.floor((now.getTime() - new Date(t.open_since).getTime()) / 60000) : null
            return (
              <button
                key={t.trainer_id}
                type="button"
                onClick={() => { setSelected(t); setError('') }}
                className={`glass flex min-h-32 flex-col items-start justify-between p-5 text-left transition hover:-translate-y-[3px] hover:border-violet/70 ${t.open_since ? 'border-ok/50' : ''}`}
              >
                <span className="font-display text-2xl font-bold">{t.full_name}</span>
                {t.open_since ? (
                  <span className="text-sm text-ok">En turno desde las {formatClock(t.open_since)} · {formatHours(minutes)}{minutes! > 720 && <span className="text-danger"> · más de 12 h</span>}</span>
                ) : (
                  <span className="text-sm text-muted">{t.has_pin ? 'Fuera de turno' : 'Sin PIN asignado'}</span>
                )}
                <span className={`mt-2 rounded-full px-3 py-1 text-sm font-semibold ${t.open_since ? 'bg-danger/15 text-danger' : 'bg-ok/15 text-ok'}`}>
                  {t.open_since ? 'Marcar salida' : 'Marcar entrada'}
                </span>
              </button>
            )
          })}
        </div>
      )}

      {selected && (
        <Modal title={`${selected.full_name} · ${selected.open_since ? 'Salida' : 'Entrada'}`} open onClose={close}>
          <div className="mx-auto max-w-xs">
            <div className="mb-4 flex h-14 items-center justify-center gap-3 rounded-xl border border-line" aria-label="PIN">
              {Array.from({ length: Math.max(4, pin.length) }).map((_, i) => (
                <span key={i} className={`size-3.5 rounded-full ${i < pin.length ? 'bg-violet' : 'bg-line'}`} />
              ))}
            </div>
            {error && <div className="mb-3"><Notice kind="error">{error}</Notice></div>}
            <div className="grid grid-cols-3 gap-2">
              {KEYS.map((k) => (
                <button
                  key={k}
                  id={k === 'ok' ? 'clock-ok' : undefined}
                  type="button"
                  disabled={busy || (k === 'ok' && pin.length < 4)}
                  onClick={() => press(k)}
                  className={`h-16 rounded-xl text-2xl font-semibold transition active:scale-95 ${k === 'ok' ? 'btn-primary text-lg' : k === 'borrar' ? 'btn-ghost text-base' : 'btn-ghost money'}`}
                >
                  {k === 'ok' ? (busy ? '…' : 'Listo') : k === 'borrar' ? 'Borrar' : k}
                </button>
              ))}
            </div>
          </div>
        </Modal>
      )}
    </>
  )
}
