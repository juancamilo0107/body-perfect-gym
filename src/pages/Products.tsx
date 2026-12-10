import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../auth/AuthContext'
import { Badge, Card, EmptyState, Field, Modal, Notice, PageHeader, Spinner } from '../components/ui'
import { newKey } from '../lib/dates'
import { formatDateTime, formatMoney } from '../lib/format'
import { normalizeSearch } from '../lib/members'
import { isLowStock, MOVEMENT_LABEL, toProduct, type InventoryMovement, type Product } from '../lib/products'
import { isManager } from '../lib/roles'
import { rpcMessage } from '../lib/sales'
import { supabase } from '../lib/supabase'

type Action = { kind: 'edit'; product: Product | null } | { kind: 'purchase' | 'waste' | 'adjust' | 'history'; product: Product }

const digits = (v: string) => v.replace(/\D/g, '')
const moneyInput = (v: string) => (v ? Number(v).toLocaleString('es-CO') : '')

export function Products() {
  const { profile } = useAuth()
  const manager = isManager(profile?.role)
  const showCost = profile?.role !== 'trainer'
  const [products, setProducts] = useState<Product[] | null>(null)
  const [query, setQuery] = useState('')
  const [onlyLow, setOnlyLow] = useState(false)
  const [showInactive, setShowInactive] = useState(false)
  const [action, setAction] = useState<Action | null>(null)
  const [msg, setMsg] = useState('')

  const load = useCallback(async () => {
    const { data } = await supabase.from('products').select('*').order('name')
    setProducts((data ?? []).map(toProduct))
  }, [])

  useEffect(() => {
    load()
  }, [load])

  const low = (products ?? []).filter(isLowStock)
  const list = useMemo(() => {
    const q = normalizeSearch(query)
    return (products ?? []).filter(
      (p) => (showInactive || p.active) && (!onlyLow || isLowStock(p)) && (!q || normalizeSearch(p.name).includes(q)),
    )
  }, [products, query, onlyLow, showInactive])

  function done(text: string) {
    setAction(null)
    setMsg(text)
    load()
  }

  if (products === null) return <Spinner />

  return (
    <>
      <PageHeader
        title="Productos"
        subtitle="Inventario de lo que se vende en el mostrador."
        actions={manager && <button type="button" className="btn-primary" onClick={() => setAction({ kind: 'edit', product: null })}>+ Nuevo producto</button>}
      />
      {msg && <div className="mb-4"><Notice kind="ok">{msg}</Notice></div>}
      {low.length > 0 && (
        <div className="mb-4">
          <Notice kind="error">
            Stock bajo: {low.map((p) => `${p.name} (${p.stock})`).join(', ')}.
          </Notice>
        </div>
      )}

      <Card>
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <input className="input max-w-sm flex-1" type="search" placeholder="Buscar producto" value={query} onChange={(e) => setQuery(e.target.value)} />
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" className="size-5 accent-violet" checked={onlyLow} onChange={(e) => setOnlyLow(e.target.checked)} /> Solo stock bajo
          </label>
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" className="size-5 accent-violet" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} /> Ver inactivos
          </label>
        </div>
        {list.length === 0 ? (
          <EmptyState>{products.length === 0 ? (manager ? 'No hay productos. Crea el primero.' : 'No hay productos todavía.') : 'Ningún producto coincide.'}</EmptyState>
        ) : (
          <ul className="divide-y divide-line">
            {list.map((p) => {
              const lowStock = isLowStock(p)
              return (
                <li key={p.id} className={`flex flex-wrap items-center gap-3 py-3 ${p.active ? '' : 'opacity-60'}`}>
                  <div className="min-w-48 flex-1">
                    <p className="font-semibold">{p.name} {!p.active && <Badge>Inactivo</Badge>}</p>
                    <p className="text-sm text-muted">
                      Venta <span className="money text-ink">{formatMoney(p.sale_price)}</span>
                      {showCost && <> · Compra <span className="money">{formatMoney(p.purchase_price)}</span></>}
                      {' '}· Mínimo {p.min_stock}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className={`money text-2xl font-bold ${p.stock < 0 || lowStock ? 'text-danger' : ''}`}>{p.stock}</p>
                    {lowStock && <Badge tone="danger">Stock bajo</Badge>}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {p.active && <Link to={`/vender?producto=${p.id}`} className="btn-primary">Vender</Link>}
                    {manager && <button type="button" className="btn-ghost" onClick={() => setAction({ kind: 'purchase', product: p })}>Compra</button>}
                    <button type="button" className="btn-ghost" onClick={() => setAction({ kind: 'waste', product: p })}>Merma</button>
                    {manager && <button type="button" className="btn-ghost" onClick={() => setAction({ kind: 'adjust', product: p })}>Ajuste</button>}
                    <button type="button" className="btn-ghost" onClick={() => setAction({ kind: 'history', product: p })}>Movimientos</button>
                    {manager && <button type="button" className="btn-ghost" onClick={() => setAction({ kind: 'edit', product: p })}>Editar</button>}
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </Card>

      {action?.kind === 'edit' && <ProductForm product={action.product} onClose={() => setAction(null)} onSaved={() => done(action.product ? 'Producto actualizado.' : 'Producto creado. Registra una compra para darle stock.')} />}
      {(action?.kind === 'purchase' || action?.kind === 'waste' || action?.kind === 'adjust') && (
        <StockForm kind={action.kind} product={action.product} onClose={() => setAction(null)} onDone={done} />
      )}
      {action?.kind === 'history' && <History product={action.product} showCost={showCost} onClose={() => setAction(null)} />}
    </>
  )
}

function ProductForm({ product, onClose, onSaved }: { product: Product | null; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(product?.name ?? '')
  const [sale, setSale] = useState(product ? String(product.sale_price) : '')
  const [cost, setCost] = useState(product ? String(product.purchase_price) : '')
  const [min, setMin] = useState(product ? String(product.min_stock) : '5')
  const [active, setActive] = useState(product?.active ?? true)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    if (!name.trim()) return setError('Escribe el nombre.')
    if (sale === '') return setError('Escribe el precio de venta.')
    setBusy(true)
    setError('')
    const row = { name: name.trim(), sale_price: Number(sale), purchase_price: Number(cost) || 0, min_stock: Number(min) || 0, active }
    const { error } = product ? await supabase.from('products').update(row).eq('id', product.id) : await supabase.from('products').insert(row)
    setBusy(false)
    if (error) return setError(error.code === '23505' ? 'Ya existe un producto con ese nombre.' : rpcMessage(error))
    onSaved()
  }

  return (
    <Modal title={product ? 'Editar producto' : 'Nuevo producto'} open onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <Field label="Nombre"><input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Ej.: Agua 600 ml" /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Precio de venta"><input className="input money" inputMode="numeric" value={moneyInput(sale)} onChange={(e) => setSale(digits(e.target.value))} /></Field>
          <Field label="Precio de compra"><input className="input money" inputMode="numeric" value={moneyInput(cost)} onChange={(e) => setCost(digits(e.target.value))} /></Field>
        </div>
        <Field label="Stock mínimo" hint="Por debajo de este número sale la alerta de stock bajo.">
          <input className="input money" inputMode="numeric" value={min} onChange={(e) => setMin(digits(e.target.value))} />
        </Field>
        {product && (
          <label className="flex min-h-11 items-center gap-3">
            <input type="checkbox" className="size-5 accent-violet" checked={active} onChange={(e) => setActive(e.target.checked)} /> Activo (se puede vender)
          </label>
        )}
        {!product && <p className="text-sm text-muted">El stock empieza en 0. Después registra la compra.</p>}
        {error && <Notice kind="error">{error}</Notice>}
        <button className="btn-primary w-full" disabled={busy}>{busy ? 'Guardando…' : 'Guardar'}</button>
      </form>
    </Modal>
  )
}

const STOCK_TITLE = { purchase: 'Registrar compra', waste: 'Registrar merma', adjust: 'Ajuste por conteo' }

function StockForm({ kind, product, onClose, onDone }: { kind: 'purchase' | 'waste' | 'adjust'; product: Product; onClose: () => void; onDone: (msg: string) => void }) {
  const [qty, setQty] = useState('')
  const [cost, setCost] = useState(String(product.purchase_price || ''))
  const [reason, setReason] = useState('')
  const [key] = useState(newKey)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const n = qty === '' ? null : Number(qty)

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    if (n === null || (kind !== 'adjust' && n < 1)) return setError('Escribe la cantidad.')
    if (kind !== 'purchase' && !reason.trim()) return setError('El motivo es obligatorio.')
    setBusy(true)
    setError('')
    const { data, error } =
      kind === 'purchase'
        ? await supabase.rpc('register_purchase', { p_idempotency_key: key, p_product_id: product.id, p_quantity: n, p_unit_cost: Number(cost) || 0, p_notes: reason.trim() })
        : kind === 'waste'
          ? await supabase.rpc('register_waste', { p_idempotency_key: key, p_product_id: product.id, p_quantity: n, p_reason: reason.trim() })
          : await supabase.rpc('adjust_stock', { p_idempotency_key: key, p_product_id: product.id, p_counted: n, p_reason: reason.trim() })
    if (error) {
      setBusy(false)
      return setError(rpcMessage(error))
    }
    onDone(`${product.name}: stock actual ${data}.`)
  }

  return (
    <Modal title={STOCK_TITLE[kind]} open onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <p className="text-sm">{product.name} · stock actual <strong className="money">{product.stock}</strong></p>
        <Field label={kind === 'adjust' ? 'Cantidad contada' : kind === 'purchase' ? 'Unidades compradas' : 'Unidades perdidas'}>
          <input className="input money" inputMode="numeric" value={qty} onChange={(e) => setQty(digits(e.target.value))} autoFocus />
        </Field>
        {kind === 'purchase' && (
          <Field label="Costo por unidad" hint="Actualiza el precio de compra del producto.">
            <input className="input money" inputMode="numeric" value={moneyInput(cost)} onChange={(e) => setCost(digits(e.target.value))} />
          </Field>
        )}
        {kind === 'adjust' && n !== null && n !== product.stock && (
          <p className="text-sm text-muted">Diferencia: <strong className={n < product.stock ? 'text-danger' : 'text-ok'}>{n - product.stock > 0 ? '+' : ''}{n - product.stock}</strong></p>
        )}
        <Field label={kind === 'purchase' ? 'Nota (opcional)' : 'Motivo (obligatorio)'}>
          <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder={kind === 'waste' ? 'Ej.: vencido, dañado' : kind === 'adjust' ? 'Ej.: conteo de fin de mes' : 'Ej.: proveedor'} />
        </Field>
        {kind === 'purchase' && n !== null && n > 0 && <p className="text-sm text-muted">Total compra: <strong className="money">{formatMoney(n * (Number(cost) || 0))}</strong></p>}
        {error && <Notice kind="error">{error}</Notice>}
        <button className="btn-primary w-full" disabled={busy}>{busy ? 'Guardando…' : 'Guardar'}</button>
      </form>
    </Modal>
  )
}

function History({ product, showCost, onClose }: { product: Product; showCost: boolean; onClose: () => void }) {
  const [rows, setRows] = useState<InventoryMovement[] | null>(null)
  const [names, setNames] = useState<Record<string, string>>({})

  useEffect(() => {
    Promise.all([
      supabase.from('inventory_movements').select('*').eq('product_id', product.id).order('created_at', { ascending: false }).limit(100),
      supabase.from('profiles').select('id, full_name'),
    ]).then(([m, p]) => {
      setRows((m.data ?? []).map((x) => ({ ...x, unit_cost: Number(x.unit_cost) })) as InventoryMovement[])
      setNames(Object.fromEntries((p.data ?? []).map((x) => [x.id, x.full_name])))
    })
  }, [product.id])

  return (
    <Modal title={`Movimientos · ${product.name}`} open onClose={onClose}>
      {rows === null ? (
        <Spinner />
      ) : rows.length === 0 ? (
        <EmptyState>Sin movimientos.</EmptyState>
      ) : (
        <ul className="divide-y divide-line">
          {rows.map((m) => (
            <li key={m.id} className="flex items-center gap-3 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="font-medium">{MOVEMENT_LABEL[m.kind]}{m.reason && <span className="text-muted"> · {m.reason}</span>}</p>
                <p className="text-xs text-muted">
                  {formatDateTime(m.created_at)} · {names[m.created_by] ?? '—'}
                  {showCost && m.kind === 'purchase' && ` · costo ${formatMoney(m.unit_cost)}`}
                </p>
              </div>
              <span className={`money font-bold ${m.quantity > 0 ? 'text-ok' : 'text-danger'}`}>{m.quantity > 0 ? '+' : ''}{m.quantity}</span>
              <span className="money w-12 text-right text-muted">{m.stock_after}</span>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  )
}
