import { useCallback, useEffect, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { useAuth } from '../auth/AuthContext'
import { AuthorizeModal } from '../components/AuthorizeModal'
import { Icon } from '../components/Icon'
import { Logo } from '../components/Logo'
import { PaymentModal, VoidModal } from '../components/PaymentModal'
import { Badge, EmptyState, Notice, Spinner } from '../components/ui'
import { formatDate, formatMoney } from '../lib/format'
import { planDuration } from '../lib/members'
import { isManager } from '../lib/roles'
import { num, rpcMessage, type PaymentRow, type SaleItemRow, type SaleRow } from '../lib/sales'
import { copyImage, downloadBlob, receiptPng, shareImage, type ReceiptLine } from '../lib/receiptImage'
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
  const [params, setParams] = useSearchParams()
  const [msg, setMsg] = useState('')
  const [copied, setCopied] = useState(false)
  const [imgBusy, setImgBusy] = useState(false)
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

  // Desde el Historial: abre de una vez la anulación
  useEffect(() => {
    if (data && params.get('anular') === '1') {
      if (data.sale.status === 'active') setModal('void')
      setParams({}, { replace: true })
    }
  }, [data, params, setParams])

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
    member ? `Usuario: ${member.full_name}` : '',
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
  const waChat = member ? `https://wa.me/57${member.phone}` : null
  const fileName = `comprobante-${sale.receipt_number}.png`

  const imageLines: ReceiptLine[] = [
    { kind: 'title', text: settings?.name ?? 'Body Perfect Gym' },
    ...(settings?.address ? [{ kind: 'center' as const, text: settings.address, muted: true }] : []),
    ...(settings?.phone ? [{ kind: 'center' as const, text: `Tel. ${settings.phone}`, muted: true }] : []),
    { kind: 'gap' },
    { kind: 'center', text: `Comprobante interno N.° ${sale.receipt_number}`, bold: true },
    { kind: 'center', text: dateTime(sale.created_at), muted: true },
    ...(voided ? [{ kind: 'center' as const, text: 'ANULADO', bold: true, color: '#dc2626' }] : []),
    { kind: 'rule' },
    ...(member
      ? [
          { kind: 'row' as const, left: `Usuario: ${member.full_name}` },
          ...(member.document_number ? [{ kind: 'row' as const, left: `Documento: ${member.document_type ?? ''} ${member.document_number}`, muted: true }] : []),
          { kind: 'rule' as const },
        ]
      : []),
    ...items.map((i): ReceiptLine => ({
      kind: 'row',
      left: `${i.description}${i.duration_unit && i.duration_qty ? ` (${planDuration({ duration_unit: i.duration_unit, duration_qty: i.duration_qty })}${i.quantity > 1 ? ` × ${i.quantity}` : ''})` : i.quantity > 1 ? ` × ${i.quantity}` : ''}`,
      right: formatMoney(i.line_total),
    })),
    ...dues.filter((d) => d.status === 'active').map((d): ReceiptLine => ({ kind: 'text', text: `Vigencia: ${formatDate(d.start_date)} → vence ${formatDate(d.due_date)}`, muted: true, small: true })),
    { kind: 'rule' },
    ...(sale.discount > 0 || sale.promotion_discount > 0 ? [{ kind: 'row' as const, left: 'Subtotal', right: formatMoney(sale.subtotal), muted: true }] : []),
    ...(sale.promotion_discount > 0 ? [{ kind: 'row' as const, left: `Promoción (${sale.promotion_name})`, right: `−${formatMoney(sale.promotion_discount)}`, muted: true }] : []),
    ...(sale.discount > 0 ? [{ kind: 'row' as const, left: 'Descuento', right: `−${formatMoney(sale.discount)}`, muted: true }] : []),
    { kind: 'row', left: 'Total', right: formatMoney(sale.total), bold: true, big: true },
    { kind: 'rule' },
    ...activePays.map((p): ReceiptLine => ({ kind: 'row', left: `${p.method_name}${p.is_installment ? ' (abono)' : ''}`, right: formatMoney(p.amount) })),
    ...(activePays.length === 0 ? [{ kind: 'text' as const, text: 'Sin pagos.', muted: true }] : []),
    balance > 0
      ? { kind: 'row', left: 'Saldo pendiente', right: formatMoney(balance), bold: true, color: '#dc2626' }
      : { kind: 'row', left: 'Saldo', right: formatMoney(0), bold: true },
    ...(lastDue ? [{ kind: 'gap' as const }, { kind: 'center' as const, text: `Vence: ${formatDate(lastDue)}`, bold: true, color: '#7C5CFF' }] : []),
    { kind: 'rule' },
    { kind: 'center', text: 'Comprobante interno. No es factura.', muted: true },
  ]

  async function sendImage() {
    if (imgBusy) return
    setImgBusy(true)
    setCopied(false)
    const blobPromise = receiptPng(imageLines, voided ? 'ANULADO' : undefined, `${import.meta.env.BASE_URL}logo.png`)
    // Tablet o celular: menú Compartir con WhatsApp
    if (window.matchMedia('(pointer: coarse)').matches) {
      const res = await shareImage(await blobPromise, fileName)
      if (res !== 'unsupported') return setImgBusy(false)
    }
    // Computador: copiar y pegar en el chat
    const ok = await copyImage(blobPromise)
    setImgBusy(false)
    if (ok) return setCopied(true)
    downloadBlob(await blobPromise, fileName)
    setMsg('Este navegador no deja copiar imágenes. Se descargó la imagen para adjuntarla en WhatsApp.')
  }

  return (
    <>
      <div className="no-print mb-4 flex flex-wrap gap-2">
        {member && (
          <Link to={`/usuarios/${member.id}`} className="btn-ghost">← Ficha del usuario</Link>
        )}
        <button type="button" className="btn-ghost" onClick={() => window.print()}>
          <Icon name="receipt" className="size-4" /> Imprimir
        </button>
        <button type="button" className="btn border border-wa/50 bg-wa/10 text-wa" onClick={sendImage} disabled={imgBusy}>
          <Icon name="whatsapp" className="size-4" /> {imgBusy ? 'Creando imagen…' : 'Comprobante en imagen'}
        </button>
        {waUrl && (
          <a href={waUrl} target="_blank" rel="noreferrer" className="btn-ghost">
            Enviar como texto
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
      {copied && (
        <div className="no-print mb-4">
          <Notice kind="ok">
            Imagen copiada. Abre el chat y pégala (Ctrl+V o mantener presionado → Pegar).{' '}
            {waChat && <a href={waChat} target="_blank" rel="noreferrer" className="font-semibold underline">Abrir chat de {member?.full_name.split(' ')[0]}</a>}
          </Notice>
        </div>
      )}

      <article className="receipt glass mx-auto max-w-md p-6">
        <header className="border-b border-dashed border-line pb-4 text-center">
          <Logo className="mx-auto mb-2 h-20 w-24" />
          <h1 className="text-2xl font-bold">{settings?.name}</h1>
          <p className="text-sm text-muted">{settings?.address}</p>
          <p className="text-sm text-muted">Tel. {settings?.phone}</p>
          <p className="mt-3 font-semibold">Comprobante interno N.° {sale.receipt_number}</p>
          <p className="text-sm text-muted">{dateTime(sale.created_at)}</p>
          {voided && <div className="mt-2"><Badge tone="danger">ANULADO</Badge></div>}
        </header>

        {member && (
          <section className="border-b border-dashed border-line py-3 text-sm">
            <p><span className="text-muted">Usuario:</span> {member.full_name}</p>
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
              setPendingVoid({ kind: 'sale', id: sale.id, reason, summary: `Anular venta N.° ${sale.receipt_number} de ${member?.full_name ?? 'sin usuario'} por ${formatMoney(sale.total)}` })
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
