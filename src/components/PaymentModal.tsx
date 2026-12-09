import { useEffect, useState, type FormEvent } from 'react'
import { newKey } from '../lib/dates'
import { formatMoney } from '../lib/format'
import { rpcMessage, type PaymentMethod } from '../lib/sales'
import { supabase } from '../lib/supabase'
import { Field, Modal, Notice } from './ui'

/** Abono a una venta con saldo pendiente. */
export function PaymentModal({ saleId, balance, onClose, onDone }: { saleId: string; balance: number; onClose: () => void; onDone: () => void }) {
  const [methods, setMethods] = useState<PaymentMethod[]>([])
  const [methodId, setMethodId] = useState('')
  const [amount, setAmount] = useState(String(balance))
  const [key] = useState(newKey)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    supabase
      .from('payment_methods')
      .select('*')
      .eq('active', true)
      .order('sort_order')
      .then(({ data }) => {
        const list = (data ?? []) as PaymentMethod[]
        setMethods(list)
        setMethodId((list.find((m) => m.is_cash) ?? list[0])?.id ?? '')
      })
  }, [])

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    const n = Number(amount)
    if (!n || n <= 0) return setError('Escribe el valor del abono.')
    if (n > balance) return setError(`El abono no puede superar el saldo (${formatMoney(balance)}).`)
    setBusy(true)
    setError('')
    const { error } = await supabase.rpc('add_payment', { p_idempotency_key: key, p_sale_id: saleId, p_method_id: methodId, p_amount: n })
    if (error) {
      setBusy(false)
      return setError(rpcMessage(error))
    }
    onDone()
  }

  return (
    <Modal title="Registrar abono" open onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <p className="text-sm text-muted">Saldo pendiente: <strong className="text-danger">{formatMoney(balance)}</strong></p>
        <Field label="Método de pago">
          <select className="input" value={methodId} onChange={(e) => setMethodId(e.target.value)}>
            {methods.map((m) => (
              <option key={m.id} value={m.id}>{m.name}</option>
            ))}
          </select>
        </Field>
        <Field label="Valor">
          <input className="input money" inputMode="numeric" value={amount ? Number(amount).toLocaleString('es-CO') : ''} onChange={(e) => setAmount(e.target.value.replace(/\D/g, ''))} />
        </Field>
        {error && <Notice kind="error">{error}</Notice>}
        <button className="btn-primary w-full" disabled={busy}>{busy ? 'Registrando…' : `Abonar ${formatMoney(Number(amount) || 0)}`}</button>
      </form>
    </Modal>
  )
}

/** Pide el motivo y anula una venta o un pago. */
export function VoidModal({ title, warning, onConfirm, onClose }: { title: string; warning: string; onConfirm: (reason: string) => Promise<string | null>; onClose: () => void }) {
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!reason.trim()) return setError('El motivo es obligatorio.')
    setBusy(true)
    const err = await onConfirm(reason.trim())
    if (err) {
      setError(err)
      setBusy(false)
    }
  }

  return (
    <Modal title={title} open onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <Notice kind="error">{warning}</Notice>
        <Field label="Motivo (obligatorio)">
          <textarea className="input min-h-20 py-2.5" value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
        </Field>
        {error && <Notice kind="error">{error}</Notice>}
        <button className="btn-danger w-full" disabled={busy}>{busy ? 'Anulando…' : 'Confirmar anulación'}</button>
      </form>
    </Modal>
  )
}
