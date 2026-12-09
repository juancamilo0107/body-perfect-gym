import { useCallback, useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useAuth } from '../auth/AuthContext'
import { AuthorizeModal } from '../components/AuthorizeModal'
import { Icon } from '../components/Icon'
import { PaymentModal, VoidModal } from '../components/PaymentModal'
import { Badge, EmptyState, Notice, Spinner } from '../components/ui'
import { formatDate, formatMoney } from '../lib/format'
import { planDuration } from '../lib/members'
import { isManager } from '../lib/roles'
import { num, rpcMessage, type PaymentRow, type SaleItemRow, type SaleRow } from '../lib/sales'
import { useSettings } from '../lib/settings'
import { supabase } from '../lib/supabase'

interface Data {
  sale: SaleRow
  items: SaleItemRow[]
  payments: PaymentRow[]
  member: { id: string; full_name: string; phone: string; document_type: string | null; document_number: string | null } | null
  names: Record<string, string>
  dues: { plan_name: string; start_date: string; due_date: string; status: string }[]
}

function dateTime(ts: string) {
  return new Intl.DateTimeFormat('es-CO', { timeZone: 'America/Bogota', dateStyle: 'medium', timeStyle: 'short' }).format(new Date(ts))
}

export function Receipt() {
  const { id } = useParams()
  const { profile } = useAuth()
  const { settings } = useSettings()
  const [data, setData] = useState<Data | null | undefined>(undefined)
  const [modal, setModal] = useState<'pay' | 'void' | { voidPayment: PaymentRow } | null>(null)
  const [msg, setMsg] = useState('')
  const [pendingVoid, setPendingVoid] = useState<{ kind: 'sale' | 'payment'; id: string; reason: string; summary: string } | null>(null)
  const manager = isManager(profile?.role)

  async function runVoid(kind: 'sale' | 'payment', targetId: string, reason: string, authorizationId: string | null) {
    const { error } = kind === 'sale'
      ? await supabase.rpc('void_sale', { p_sale_id: targetId, p_reason: reason, p_authorization_id: authorizationId })
      : await supabase.rpc('void_payment', { p_payment_id: targetId, p_reason: reason, p_authorization_id: authorizationId })
    return error ? rpcMessage(error) : null
  }

  const load = useCallback(async () => {
    if (!id) return
    const { data: sale } = await supabase.from('sales').select('*').eq('id', id).maybeSingle()
    if (!sale) return setData(null)
    const [items, payments, member, dues] = await Promise.all([
      supabase.from('sale_items').select('*').eq('sale_id', id).order('created_at'),
      supabase.from('payments').select('*').eq('sale_id', id).order('paid_at'),
      sale.member_id ? supabase.from('members').select('id, full_name, phone, document_type, document_number').eq('id', sale.member_id).maybeSingle() : Promise.resolve({ data: null }),
      supabase.from('memberships').select('plan_name, start_date, due_date, status, sale_items!inner(sale_id)').eq('sale_items.sale_id', id).order('start_date'),
    ])
    const payRows = (payments.data ?? []).map((p) => num(p, ['amount'])) as PaymentRow[]
    const ids = [...new Set([sale.cashier_id, sale.voided_by, ...payRows.map((p) => p.received_by)].filter(Boolean))]
    const { data: people } = await supabase.from('profiles').select('id, full_name').in('id', ids)
    setData({
      sale: num(sale, ['subtotal', 'discount', 'promotion_discount', 'total']) as SaleRow,
      items: (items.data ?? []).map((i) => num(i, ['unit_price', 'line_total'])) as SaleItemRow[],
      payments: payRows,
      member: member.data,
      names: Object.fromEntries((people ?? []).map((p) => [p.id, p.full_name])),
      dues: (dues.data ?? []) as Data['dues'],
    })
  }, [id])

  useEffect(() => {
    load()
  }, [load])

  if (data === undefined) return <Spinner />
  if (data === null) return <EmptyState>Venta no encontrada.</EmptyState>

  const { sale, items, payments, member, names, dues } = data
  const activePays = payments.filter((p) => p.status === 'active')
  const paid = activePays.reduce((s, p) => s + p.amount, 0)
  const balance = sale.status === 'active' ? sale.total - paid : 0
  const voided = sale.status === 'voided'
  const lastDue = dues.filter((d) => d.status === 'active').at(-1)?.due_date

  const whatsappText = [
    `*${settings?.name ?? 'Body Perfect Gym'}*`,
    `Comprobante interno N.° ${sale.receipt_number}${voided ? ' (ANULADO)' : ''}`,
    `Fecha: ${dateTime(sale.created_at)}`,
    member ? `Socio: ${member.full_name}` : '',
    '',
    ...items.map((i) => `• ${i.description}${i.quantity > 1 ? ` x${i.quantity}` : ''}: ${formatMoney(i.line_total)}`),
    sale.promotion_discount > 0 ? `Promoción ${sale.promotion_name}: −${formatMoney(sale.promotion_discount)}` : '',
    sale.discount > 0 ? `Descuento: −${formatMoney(sale.discount)}` : '',
    `Total: ${formatMoney(sale.total)}`,
    ...activePays.map((p) => `Pago ${p.method_name}: ${formatMoney(p.amount)}`),
    balance > 0 ? `Saldo pendiente: ${formatMoney(balance)}` : 'Saldo: $0',
    lastDue ? `Vence: ${formatDate(lastDue)}` : '',
    '',
    'Este comprobante es interno y no es factura.',
  ]
    .filter((l, i, arr) => l !== '' || (arr[i - 1] ?? '') !== '')
    .join('\n')
  const waUrl = member ? `https://wa.me/57${member.phone}?text=${encodeURIComponent(whatsappText)}` : null

  return (
    <>
      <div className="no-print mb-4 flex flex-wrap gap-2">
        {member && (
          <Link to={`/socios/${member.id}`} className="btn-ghost">← Ficha del socio</Link>
        )}
        <button type="button" className="btn-ghost" onClick={() => window.print()}>
          <Icon name="receipt" className="size-4" /> Imprimir
        </button>
        {waUrl && (
          <a href={waUrl} target="_blank" rel="noreferrer" className="btn border border-wa/50 bg-wa/10 text-wa">
            <Icon name="whatsapp" className="size-4" /> Enviar por WhatsApp
          </a>
        )}
        {balance > 0 && (
          <button type="button" className="btn-primary" onClick={() => setModal('pay')}>Registrar abono</button>
        )}
        {!voided && (
          <button type="button" className="btn-danger ml-auto" onClick={() => setModal('void')}>Anular venta</button>
        )}
      </div>
      {msg && <div className="no-print mb-4"><Notice kind="ok">{msg}</Notice></div>}

      <article className="receipt glass mx-auto max-w-md p-6">
        <header className="border-b border-dashed border-line pb-4 text-center">
          <h1 className="text-2xl font-bold">{settings?.name}</h1>
          <p className="text-sm text-muted">{settings?.address}</p>
          <p className="text-sm text-muted">Tel. {settings?.phone}</p>
          <p className="mt-3 font-semibold">Comprobante interno N.° {sale.receipt_number}</p>
          <p className="text-sm text-muted">{dateTime(sale.created_at)}</p>
          {voided && <div className="mt-2"><Badge tone="danger">ANULADO</Badge></div>}
        </header>

        {member && (
          <section className="border-b border-dashed border-line py-3 text-sm">
            <p><span className="text-muted">Socio:</span> {member.full_name}</p>
            {member.document_number && <p><span className="text-muted">Documento:</span> {member.document_type} {member.document_number}</p>}
            <p><span className="text-muted">Teléfono:</span> {member.phone}</p>
          </section>
        )}

        <section className="border-b border-dashed border-line py-3 text-sm">
          {items.map((i) => (
            <div key={i.id} className="flex justify-between gap-3 py-0.5">
              <span>
                {i.description}
                {i.duration_unit && i.duration_qty && <span className="text-muted"> ({planDuration({ duration_unit: i.duration_unit, duration_qty: i.duration_qty })}{i.quantity > 1 ? ` × ${i.quantity}` : ''})</span>}
                {!i.duration_unit && i.quantity > 1 && <span className="text-muted"> × {i.quantity}</span>}
              </span>
              <span className="money">{formatMoney(i.line_total)}</span>
            </div>
          ))}
          {dues.length > 0 && (
            <div className="mt-2 text-xs text-muted">
              {dues.map((d, k) => (
                <p key={k} className={d.status === 'voided' ? 'line-through' : ''}>Vigencia: {formatDate(d.start_date)} → vence {formatDate(d.due_date)}</p>
              ))}
            </div>
          )}
        </section>

        <section className="space-y-1 border-b border-dashed border-line py-3 text-sm">
          {(sale.discount > 0 || sale.promotion_discount > 0) && (
            <div className="flex justify-between"><span className="text-muted">Subtotal</span><span className="money">{formatMoney(sale.subtotal)}</span></div>
          )}
          {sale.promotion_discount > 0 && (
            <div className="flex justify-between"><span className="text-muted">Promoción ({sale.promotion_name})</span><span className="money">−{formatMoney(sale.promotion_discount)}</span></div>
          )}
          {sale.discount > 0 && (
            <div className="flex justify-between"><span className="text-muted">Descuento{sale.discount_reason ? ` (${sale.discount_reason})` : ''}</span><span className="money">−{formatMoney(sale.discount)}</span></div>
          )}
          <div className="flex justify-between text-lg font-bold"><span>Total</span><span className="money">{formatMoney(sale.total)}</span></div>
        </section>

        <section className="py-3 text-sm">
          <p className="mb-1 font-semibold">Pagos</p>
          {payments.length === 0 && <p className="text-muted">Sin pagos.</p>}
          {payments.map((p) => (
            <div key={p.id} className={`flex items-center justify-between gap-2 py-0.5 ${p.status === 'voided' ? 'line-through opacity-60' : ''}`}>
              <span>
                {p.method_name}{p.is_installment ? ' (abono)' : ''} <span className="text-xs text-muted">· {dateTime(p.paid_at)}</span>
              </span>
              <span className="flex items-center gap-2">
                <span className="money">{formatMoney(p.amount)}</span>
                {p.status === 'active' && !voided && (
                  <button type="button" className="no-print text-xs text-danger" onClick={() => setModal({ voidPayment: p })}>Anular</button>
                )}
              </span>
            </div>
          ))}
          <div className="mt-2 flex justify-between font-bold">
            <span>Saldo</span>
            <span className={`money ${balance > 0 ? 'text-danger' : ''}`}>{balance > 0 ? `Pendiente ${formatMoney(balance)}` : formatMoney(0)}</span>
          </div>
        </section>

        <footer className="border-t border-dashed border-line pt-3 text-xs text-muted">
          <p>Cobró: {names[sale.cashier_id] ?? '—'}</p>
          {voided && <p className="text-danger">Anulada por {names[sale.voided_by ?? ''] ?? '—'}: {sale.void_reason}</p>}
          {sale.notes && <p>Nota: {sale.notes}</p>}
          <p className="mt-2 text-center">Comprobante interno. No es factura.</p>
        </footer>
      </article>

      {modal === 'pay' && <PaymentModal saleId={sale.id} balance={balance} onClose={() => setModal(null)} onDone={() => { setModal(null); setMsg('Abono registrado.'); load() }} />}
      {modal === 'void' && (
        <VoidModal
          title="Anular venta"
          warning="La venta, sus pagos y las membresías que generó quedan sin efecto. Queda registrado quién la anuló."
          onClose={() => setModal(null)}
          onConfirm={async (reason) => {
            if (!manager) {
              setModal(null)
              setPendingVoid({ kind: 'sale', id: sale.id, reason, summary: `Anular venta N.° ${sale.receipt_number} de ${member?.full_name ?? 'sin socio'} por ${formatMoney(sale.total)}` })
              return null
            }
            const err = await runVoid('sale', sale.id, reason, null)
            if (err) return err
            setModal(null)
            setMsg('Venta anulada.')
            load()
            return null
          }}
        />
      )}
      {modal && typeof modal === 'object' && (
        <VoidModal
          title="Anular pago"
          warning={`Se anula el pago de ${formatMoney(modal.voidPayment.amount)} (${modal.voidPayment.method_name}). El saldo de la venta vuelve a subir.`}
          onClose={() => setModal(null)}
          onConfirm={async (reason) => {
            if (!manager) {
              const pay = modal.voidPayment
              setModal(null)
              setPendingVoid({ kind: 'payment', id: pay.id, reason, summary: `Anular pago de ${formatMoney(pay.amount)} (${pay.method_name}) de la venta N.° ${sale.receipt_number}${member ? ` de ${member.full_name}` : ''}` })
              return null
            }
            const err = await runVoid('payment', modal.voidPayment.id, reason, null)
            if (err) return err
            setModal(null)
            setMsg('Pago anulado.')
            load()
            return null
          }}
        />
      )}
      {pendingVoid && (
        <AuthorizeModal
          action={pendingVoid.kind === 'sale' ? 'void_sale' : 'void_payment'}
          payload={pendingVoid.kind === 'sale' ? { sale_id: pendingVoid.id } : { payment_id: pendingVoid.id }}
          summary={pendingVoid.summary}
          reason={pendingVoid.reason}
          onClose={() => setPendingVoid(null)}
          onApproved={async (authId) => {
            const err = await runVoid(pendingVoid.kind, pendingVoid.id, pendingVoid.reason, authId)
            setPendingVoid(null)
            setMsg(err ?? (pendingVoid.kind === 'sale' ? 'Venta anulada.' : 'Pago anulado.'))
            load()
          }}
          onExecuted={() => {
            setPendingVoid(null)
            setMsg(pendingVoid.kind === 'sale' ? 'El dueño aprobó: venta anulada.' : 'El dueño aprobó: pago anulado.')
            load()
          }}
        />
      )}
    </>
  )
}
