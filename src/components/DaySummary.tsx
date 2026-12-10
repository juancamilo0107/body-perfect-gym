import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { formatClock, formatMoney } from '../lib/format'
import { supabase } from '../lib/supabase'
import { CountUp, Skeleton } from './fx'
import { Card, EmptyState } from './ui'

interface Buyer {
  sale_id?: string
  receipt?: number
  member_id?: string
  name: string
  host?: string
  quantity?: number
  at: string
}
interface Line {
  key: string
  kind: 'plan' | 'product' | 'ticket' | 'guest'
  name: string
  quantity: number
  buyers: Buyer[]
}
interface Summary {
  lines: Line[]
  sales_count: number
  total_collected: number | null
  total_sold: number | null
  by_method: { name: string; amount: number }[] | null
}

const KIND_LABEL: Record<Line['kind'], string> = { plan: 'Plan', product: 'Producto', ticket: 'Asistencia', guest: 'Invitado' }

/** Resumen de hoy: cantidades sin precios; al tocar una línea se ve quién pagó. El total solo lo ve el jefe. */
export function DaySummary() {
  const [data, setData] = useState<Summary | null>(null)
  const [open, setOpen] = useState<string | null>(null)

  useEffect(() => {
    supabase.rpc('day_summary').then(({ data: d }) => {
      if (!d) return setData({ lines: [], sales_count: 0, total_collected: null, total_sold: null, by_method: null })
      const lines: Line[] = (d.lines as { kind: 'plan' | 'product'; name: string; quantity: number; buyers: Buyer[] }[]).map((l) => ({
        key: `${l.kind}:${l.name}`,
        ...l,
      }))
      if (d.tickets.length) lines.push({ key: 'ticket', kind: 'ticket', name: 'Entradas de tiquetera', quantity: d.tickets.length, buyers: d.tickets })
      if (d.guests.length) lines.push({ key: 'guest', kind: 'guest', name: 'Amigos gratis', quantity: d.guests.length, buyers: d.guests })
      setData({
        lines,
        sales_count: d.sales_count,
        total_collected: d.total_collected === null ? null : Number(d.total_collected),
        total_sold: d.total_sold === null ? null : Number(d.total_sold),
        by_method: d.by_method ? d.by_method.map((m: { name: string; amount: unknown }) => ({ name: m.name, amount: Number(m.amount) })) : null,
      })
    })
  }, [])

  return (
    <Card>
      <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold">Resumen del día</h2>
          <p className="text-sm text-muted">Toca una línea para ver quiénes pagaron.</p>
        </div>
        {data && <span className="text-sm text-muted">{data.sales_count} {data.sales_count === 1 ? 'venta' : 'ventas'}</span>}
      </div>
      {data === null ? (
        <div className="space-y-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-10" />)}</div>
      ) : data.lines.length === 0 ? (
        <EmptyState>Hoy todavía no hay ventas.</EmptyState>
      ) : (
        <ul className="divide-y divide-line">
          {data.lines.map((l) => {
            const expanded = open === l.key
            return (
              <li key={l.key}>
                <button
                  type="button"
                  className="flex min-h-12 w-full items-center gap-3 py-2 text-left hover:text-accent"
                  aria-expanded={expanded}
                  onClick={() => setOpen(expanded ? null : l.key)}
                >
                  <span className="w-20 shrink-0 text-xs text-muted">{KIND_LABEL[l.kind]}</span>
                  <span className="min-w-0 flex-1 truncate font-medium">{l.name}</span>
                  <span className="money rounded-full bg-brand/15 px-3 py-0.5 text-lg font-bold text-ink">×{l.quantity}</span>
                  <span className={`text-muted transition-transform ${expanded ? 'rotate-90' : ''}`} aria-hidden="true">›</span>
                </button>
                {expanded && (
                  <ul className="mb-2 space-y-1 rounded-xl border border-line bg-bg/50 p-2 text-sm">
                    {l.buyers.map((b, i) => (
                      <li key={i} className="flex items-center gap-3 px-1 py-1">
                        <span className="w-20 shrink-0 text-muted">{formatClock(b.at)}</span>
                        {b.sale_id ? (
                          <Link to={`/ventas/${b.sale_id}`} className="min-w-0 flex-1 truncate hover:text-accent">{b.name}</Link>
                        ) : b.member_id ? (
                          <Link to={`/usuarios/${b.member_id}`} className="min-w-0 flex-1 truncate hover:text-accent">
                            {b.name}{b.host && <span className="text-muted"> · invitado de {b.host}</span>}
                          </Link>
                        ) : (
                          <span className="min-w-0 flex-1 truncate">{b.name}</span>
                        )}
                        {b.quantity && b.quantity > 1 && <span className="text-muted">×{b.quantity}</span>}
                        {b.receipt && <span className="text-xs text-muted">N.° {b.receipt}</span>}
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            )
          })}
        </ul>
      )}
      {data && data.total_collected !== null && (
        <div className="mt-4 rounded-xl border border-ok/30 bg-ok/5 p-4">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <span className="text-sm text-muted">Total recibido hoy</span>
            <span className="money text-2xl font-bold text-ok"><CountUp value={data.total_collected} format={formatMoney} /></span>
          </div>
          {data.by_method && data.by_method.length > 0 && (
            <p className="mt-1 text-xs text-muted">{data.by_method.map((m) => `${m.name} ${formatMoney(m.amount)}`).join(' · ')}</p>
          )}
          {data.total_sold !== null && data.total_sold !== data.total_collected && (
            <p className="mt-1 text-xs text-muted">Vendido hoy {formatMoney(data.total_sold)} (incluye saldos pendientes).</p>
          )}
        </div>
      )}
    </Card>
  )
}
