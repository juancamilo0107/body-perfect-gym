import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../auth/AuthContext'
import { Badge, Card, EmptyState, Field, Notice, PageHeader, Spinner } from '../components/ui'
import { addDays, todayBogota } from '../lib/dates'
import { downloadWorkbook, rangeLabel } from '../lib/finance'
import { formatClock, formatDate, formatMoney } from '../lib/format'
import { matchesMember, normalizeSearch } from '../lib/members'
import { isManager } from '../lib/roles'
import { supabase } from '../lib/supabase'

interface Row {
  id: string
  receipt_number: number
  created_at: string
  sale_date: string
  total: number
  status: 'active' | 'voided'
  void_reason: string | null
  cashier_id: string
  member: { id: string; full_name: string; phone: string; document_number: string | null } | null
  items: { description: string; quantity: number; plan_id: string | null; product_id: string | null }[]
  payments: { amount: number; method_name: string; payment_method_id: string; status: string }[]
}

const LIMIT = 2000

export function History() {
  const { profile } = useAuth()
  const manager = isManager(profile?.role)
  const today = todayBogota()
  const [from, setFrom] = useState(addDays(today, -6))
  const [to, setTo] = useState(today)
  const [status, setStatus] = useState<'all' | 'active' | 'voided'>('all')
  const [cashier, setCashier] = useState('')
  const [method, setMethod] = useState('')
  const [item, setItem] = useState('')
  const [query, setQuery] = useState('')
  const [rows, setRows] = useState<Row[] | null>(null)
  const [names, setNames] = useState<Record<string, string>>({})
  const [methods, setMethods] = useState<{ id: string; name: string }[]>([])
  const [catalog, setCatalog] = useState<{ key: string; name: string }[]>([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    Promise.all([
      supabase.from('profiles').select('id, full_name').order('full_name'),
      supabase.from('payment_methods').select('id, name').order('sort_order'),
      supabase.from('plans').select('id, name').order('sort_order'),
      supabase.from('products').select('id, name').order('name'),
    ]).then(([pr, pm, pl, prod]) => {
      setNames(Object.fromEntries((pr.data ?? []).map((p) => [p.id, p.full_name])))
      setMethods(pm.data ?? [])
      setCatalog([
        ...(pl.data ?? []).map((p) => ({ key: `plan:${p.id}`, name: `Plan · ${p.name}` })),
        ...(prod.data ?? []).map((p) => ({ key: `product:${p.id}`, name: `Producto · ${p.name}` })),
      ])
    })
  }, [])

  const load = useCallback(async () => {
    if (from > to) return setError('La fecha inicial no puede ser después de la final.')
    setError('')
    setRows(null)
    let q = supabase
      .from('sales')
      .select(
        'id, receipt_number, created_at, sale_date, total, status, void_reason, cashier_id, member:members(id, full_name, phone, document_number), items:sale_items(description, quantity, plan_id, product_id), payments(amount, method_name, payment_method_id, status)',
      )
      .gte('sale_date', from)
      .lte('sale_date', to)
      .order('created_at', { ascending: false })
      .limit(LIMIT)
    if (status !== 'all') q = q.eq('status', status)
    if (cashier) q = q.eq('cashier_id', cashier)
    const { data, error } = await q
    if (error) {
      setRows([])
      return setError('No se pudo cargar el historial.')
    }
    setRows(
      (data ?? []).map((r) => ({
        ...(r as unknown as Row),
        total: Number(r.total),
        payments: ((r.payments ?? []) as Row['payments']).map((p) => ({ ...p, amount: Number(p.amount) })),
      })),
    )
  }, [from, to, status, cashier])

  useEffect(() => {
    load()
  }, [load])

  const filtered = useMemo(() => {
    if (!rows) return []
    const q = normalizeSearch(query)
    return rows.filter((r) => {
      if (q && !(String(r.receipt_number) === q.replace(/^#/, '') || (r.member && matchesMember(r.member, query)))) return false
      if (method && !r.payments.some((p) => p.status === 'active' && p.payment_method_id === method)) return false
      if (item) {
        const [kind, id] = item.split(':')
        if (!r.items.some((i) => (kind === 'plan' ? i.plan_id === id : i.product_id === id))) return false
      }
      return true
    })
  }, [rows, query, method, item])

  const paidOf = (r: Row) => r.payments.filter((p) => p.status === 'active').reduce((s, p) => s + p.amount, 0)
  const active = filtered.filter((r) => r.status === 'active')
  const totalSold = active.reduce((s, r) => s + r.total, 0)
  const totalPaid = active.reduce((s, r) => s + paidOf(r), 0)
  const cashiers = Object.entries(names)

  async function exportExcel() {
    setBusy(true)
    try {
      await downloadWorkbook(
        `historial-${from}-a-${to}.xlsx`,
        [
          {
            name: 'Historial de cobros y ventas',
            columns: [
              { header: 'N.°', kind: 'number', width: 8 },
              { header: 'Fecha', kind: 'date', width: 12 },
              { header: 'Hora', width: 9 },
              { header: 'Usuario', width: 28 },
              { header: 'Detalle', width: 44 },
              { header: 'Total', kind: 'money', width: 14 },
              { header: 'Pagado', kind: 'money', width: 14 },
              { header: 'Pendiente', kind: 'money', width: 14 },
              { header: 'Medios de pago', width: 26 },
              { header: 'Cobró', width: 22 },
              { header: 'Estado', width: 12 },
              { header: 'Motivo de anulación', width: 30 },
            ],
            rows: filtered.map((r) => {
              const paid = paidOf(r)
              return [
                r.receipt_number,
                r.sale_date,
                formatClock(r.created_at),
                r.member?.full_name ?? 'Sin usuario',
                r.items.map((i) => `${i.description}${i.quantity > 1 ? ` x${i.quantity}` : ''}`).join(', '),
                r.total,
                paid,
                r.status === 'active' ? Math.max(r.total - paid, 0) : 0,
                [...new Set(r.payments.filter((p) => p.status === 'active').map((p) => p.method_name))].join(', '),
                names[r.cashier_id] ?? '',
                r.status === 'active' ? 'Activa' : 'Anulada',
                r.void_reason ?? '',
              ]
            }),
            totals: { 5: totalSold, 6: totalPaid },
          },
        ],
        `${rangeLabel(from, to)} · ${filtered.length} registros (los totales no suman las anuladas)`,
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <PageHeader
        title="Historial"
        subtitle="Cobros y ventas con filtros. Toca un registro para ver el comprobante."
        actions={manager && (
          <button type="button" className="btn-primary" onClick={exportExcel} disabled={busy || !rows || filtered.length === 0}>
            {busy ? 'Preparando…' : 'Descargar Excel'}
          </button>
        )}
      />
      <Card className="mb-5">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Desde"><input type="date" className="input" value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></Field>
          <Field label="Hasta"><input type="date" className="input" value={to} min={from} max={today} onChange={(e) => setTo(e.target.value)} /></Field>
          <Field label="Usuario o N.°"><input type="search" className="input" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Nombre, teléfono o N.°" /></Field>
          <Field label="Plan o producto">
            <select className="input" value={item} onChange={(e) => setItem(e.target.value)}>
              <option value="">Todos</option>
              {catalog.map((c) => <option key={c.key} value={c.key}>{c.name}</option>)}
            </select>
          </Field>
          <Field label="Medio de pago">
            <select className="input" value={method} onChange={(e) => setMethod(e.target.value)}>
              <option value="">Todos</option>
              {methods.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
          </Field>
          <Field label="Cobró">
            <select className="input" value={cashier} onChange={(e) => setCashier(e.target.value)}>
              <option value="">Todos</option>
              {cashiers.map(([id, n]) => <option key={id} value={id}>{n}</option>)}
            </select>
          </Field>
          <Field label="Estado">
            <select className="input" value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
              <option value="all">Todos</option>
              <option value="active">Activos</option>
              <option value="voided">Anulados</option>
            </select>
          </Field>
          <div className="flex items-end">
            <button
              type="button"
              className="btn-ghost w-full"
              onClick={() => { setFrom(addDays(today, -6)); setTo(today); setQuery(''); setItem(''); setMethod(''); setCashier(''); setStatus('all') }}
            >
              Limpiar filtros
            </button>
          </div>
        </div>
      </Card>

      {error && <div className="mb-4"><Notice kind="error">{error}</Notice></div>}

      {manager && rows && filtered.length > 0 && (
        <div className="mb-4 grid gap-3 sm:grid-cols-3">
          <Card><p className="text-sm text-muted">Registros</p><p className="money text-2xl font-bold">{filtered.length}</p></Card>
          <Card><p className="text-sm text-muted">Total vendido</p><p className="money text-2xl font-bold">{formatMoney(totalSold)}</p></Card>
          <Card><p className="text-sm text-muted">Total recibido</p><p className="money text-2xl font-bold text-accent">{formatMoney(totalPaid)}</p></Card>
        </div>
      )}

      <Card>
        {rows === null ? (
          <Spinner />
        ) : filtered.length === 0 ? (
          <EmptyState>No hay cobros ni ventas con estos filtros.</EmptyState>
        ) : (
          <>
            {rows.length >= LIMIT && <p className="mb-3 text-sm text-warn">Se muestran los {LIMIT} más recientes. Acorta las fechas para ver el resto.</p>}
            <ul className="divide-y divide-line">
              {filtered.map((r) => {
                const paid = paidOf(r)
                const pending = r.status === 'active' ? r.total - paid : 0
                const voided = r.status === 'voided'
                return (
                  <li key={r.id} className="flex flex-wrap items-center gap-3 py-3">
                    <Link to={`/ventas/${r.id}`} className="min-w-0 flex-1 rounded-lg hover:bg-brand/10">
                      <p className={`font-semibold ${voided ? 'line-through opacity-60' : ''}`}>
                        N.° {r.receipt_number} · {r.member?.full_name ?? 'Sin usuario'}
                      </p>
                      <p className="text-sm text-muted">
                        {r.items.map((i) => `${i.description}${i.quantity > 1 ? ` ×${i.quantity}` : ''}`).join(', ')}
                      </p>
                      <p className="text-xs text-muted">
                        {formatDate(r.sale_date)} · {formatClock(r.created_at)} · cobró {names[r.cashier_id] ?? '—'}
                        {r.payments.some((p) => p.status === 'active') && ` · ${[...new Set(r.payments.filter((p) => p.status === 'active').map((p) => p.method_name))].join(', ')}`}
                      </p>
                      {voided && r.void_reason && <p className="text-xs text-danger">Anulada: {r.void_reason}</p>}
                    </Link>
                    <div className="text-right">
                      <p className={`money text-lg font-semibold ${voided ? 'line-through opacity-60' : ''}`}>{formatMoney(r.total)}</p>
                      {pending > 0 && <p className="money text-xs text-danger">Debe {formatMoney(pending)}</p>}
                    </div>
                    {voided ? (
                      <Badge tone="danger">Anulada</Badge>
                    ) : (
                      <Link to={`/ventas/${r.id}?anular=1`} className="btn-danger">Anular</Link>
                    )}
                  </li>
                )
              })}
            </ul>
          </>
        )}
      </Card>
    </>
  )
}
