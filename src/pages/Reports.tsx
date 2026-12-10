import { useEffect, useState } from 'react'
import { Card, Notice, PageHeader, Spinner } from '../components/ui'
import { todayBogota } from '../lib/dates'
import {
  downloadWorkbook,
  monthLabel,
  PRESET_LABEL,
  presetRange,
  rangeLabel,
  REPORTS,
  toHistory,
  toSummary,
  type FinanceSummary,
  type MonthlyHistory,
  type RangePreset,
} from '../lib/finance'
import { formatMoney } from '../lib/format'
import { rpcMessage } from '../lib/sales'
import { supabase } from '../lib/supabase'

const PRESETS: RangePreset[] = ['this_month', 'last_month', 'last_30', 'this_year', 'custom']

function Progress({ value, goal }: { value: number; goal: number | null }) {
  if (!goal) return <span className="text-muted">—</span>
  const pct = Math.round((value / goal) * 100)
  return (
    <div className="flex min-w-28 items-center gap-2">
      <div className="h-2 flex-1 overflow-hidden rounded-full bg-line">
        <div className={`h-full rounded-full ${pct >= 100 ? 'bg-ok' : 'bg-gradient-to-r from-brand to-accent'}`} style={{ width: `${Math.min(100, Math.max(2, pct))}%` }} />
      </div>
      <span className={`w-11 text-right text-xs font-semibold ${pct >= 100 ? 'text-ok' : 'text-muted'}`}>{pct}%</span>
    </div>
  )
}

export function Reports() {
  const [preset, setPreset] = useState<RangePreset>('this_month')
  const [range, setRange] = useState(() => presetRange('this_month'))
  const [summary, setSummary] = useState<FinanceSummary | null>(null)
  const [history, setHistory] = useState<MonthlyHistory | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [done, setDone] = useState('')
  const today = todayBogota()
  const validRange = range.from && range.to && range.from <= range.to && range.to <= today

  useEffect(() => {
    if (!validRange) return
    let alive = true
    setSummary(null)
    supabase.rpc('finance_summary', { p_from: range.from, p_to: range.to }).then(({ data, error: err }) => {
      if (!alive) return
      if (err) setError(rpcMessage(err))
      else {
        setError('')
        setSummary(toSummary(data))
      }
    })
    return () => {
      alive = false
    }
  }, [range.from, range.to, validRange])

  useEffect(() => {
    supabase.rpc('finance_monthly', { p_months: 12 }).then(({ data, error: err }) => {
      if (err) setError(rpcMessage(err))
      else setHistory(toHistory(data))
    })
  }, [])

  function choose(p: RangePreset) {
    setPreset(p)
    if (p !== 'custom') setRange(presetRange(p))
  }

  async function exportReports(keys: string[], fileName: string) {
    setBusy(keys.length > 1 ? 'all' : keys[0])
    setError('')
    setDone('')
    try {
      const sheets = (await Promise.all(REPORTS.filter((r) => keys.includes(r.key)).map((r) => r.build(range.from, range.to)))).flat()
      await downloadWorkbook(`${fileName} ${range.from} a ${range.to}.xlsx`, sheets, `Body Perfect Gym · ${rangeLabel(range.from, range.to)}`)
      setDone('Archivo descargado.')
    } catch (e) {
      setError(e instanceof Error && !e.message.includes('fetch') ? e.message : 'No se pudo generar el archivo. Revisa la conexión e intenta de nuevo.')
    } finally {
      setBusy(null)
    }
  }

  const margin = summary && summary.income > 0 ? Math.round((summary.profit / summary.income) * 100) : null

  return (
    <>
      <PageHeader title="Reportes" subtitle="Ganancia, historial mensual, metas y archivos de Excel." />

      <Card className="mb-4">
        <div className="flex flex-wrap gap-2">
          {PRESETS.map((p) => (
            <button key={p} type="button" className={preset === p ? 'btn-primary' : 'btn-ghost'} aria-pressed={preset === p} onClick={() => choose(p)}>
              {PRESET_LABEL[p]}
            </button>
          ))}
        </div>
        {preset === 'custom' && (
          <div className="mt-4 flex flex-wrap gap-3">
            <label className="block">
              <span className="label">Desde</span>
              <input type="date" className="input" value={range.from} max={today} onChange={(e) => setRange((r) => ({ ...r, from: e.target.value }))} />
            </label>
            <label className="block">
              <span className="label">Hasta</span>
              <input type="date" className="input" value={range.to} max={today} onChange={(e) => setRange((r) => ({ ...r, to: e.target.value }))} />
            </label>
          </div>
        )}
        <p className="mt-3 text-sm text-muted">{validRange ? rangeLabel(range.from, range.to) : 'Revisa las fechas: "Desde" debe ser anterior a "Hasta" y no pueden ser futuras.'}</p>
      </Card>

      {error && <div className="mb-4"><Notice kind="error">{error}</Notice></div>}

      <div className="mb-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {[
          { label: 'Ingresos', value: summary?.income, tone: 'text-accent', hint: 'Pagos y abonos recibidos' },
          { label: 'Costo de productos', value: summary?.cogs, tone: 'text-text', hint: summary ? `Ventas de productos ${formatMoney(summary.product_sales)}` : '' },
          { label: 'Gastos', value: summary?.expenses, tone: 'text-danger', hint: 'Incluye nómina confirmada' },
          { label: 'Ganancia neta', value: summary?.profit, tone: summary && summary.profit < 0 ? 'text-danger' : 'text-ok', hint: margin === null ? 'Ingresos − costo − gastos' : `Margen ${margin}%` },
        ].map((k) => (
          <Card key={k.label}>
            <p className="text-sm text-muted">{k.label}</p>
            <p className={`money mt-1 text-3xl font-bold ${k.tone}`}>{k.value === undefined ? '—' : formatMoney(k.value)}</p>
            <p className="mt-1 text-xs text-muted">{k.hint}</p>
          </Card>
        ))}
      </div>

      {summary && (
        <div className="mb-4 grid gap-4 lg:grid-cols-2">
          <Card>
            <h2 className="mb-3 text-lg font-semibold">Gastos por categoría</h2>
            {summary.by_category.length === 0 ? (
              <p className="text-sm text-muted">Sin gastos en el rango.</p>
            ) : (
              <ul className="space-y-2.5">
                {summary.by_category.map((c) => (
                  <li key={c.name}>
                    <div className="flex justify-between text-sm"><span>{c.name}</span><span className="money">{formatMoney(c.amount)}</span></div>
                    <div className="mt-1 h-2 overflow-hidden rounded-full bg-line">
                      <div className="h-full rounded-full bg-danger/70" style={{ width: `${Math.max(3, (c.amount / summary.expenses) * 100)}%` }} />
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card>
            <h2 className="mb-3 text-lg font-semibold">Ingresos por medio de pago</h2>
            {summary.by_method.length === 0 ? (
              <p className="text-sm text-muted">Sin ingresos en el rango.</p>
            ) : (
              <ul className="space-y-2.5">
                {summary.by_method.map((c) => (
                  <li key={c.name}>
                    <div className="flex justify-between text-sm"><span>{c.name}</span><span className="money">{formatMoney(c.amount)}</span></div>
                    <div className="mt-1 h-2 overflow-hidden rounded-full bg-line">
                      <div className="h-full rounded-full bg-accent/80" style={{ width: `${Math.max(3, (c.amount / summary.income) * 100)}%` }} />
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-4 text-sm text-muted">Usuarios nuevos en el rango: <span className="font-semibold text-text">{summary.new_members}</span></p>
          </Card>
        </div>
      )}

      <Card className="mb-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">Descargar en Excel</h2>
            <p className="text-sm text-muted">Con las fechas elegidas arriba.</p>
          </div>
          <button type="button" className="btn-primary" disabled={!validRange || busy !== null} onClick={() => exportReports(REPORTS.map((r) => r.key), 'Reporte completo')}>
            {busy === 'all' ? 'Generando…' : 'Descargar todo en un archivo'}
          </button>
        </div>
        <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {REPORTS.map((r) => (
            <li key={r.key} className="flex flex-col gap-2 rounded-xl border border-line p-4">
              <p className="font-semibold">{r.title}</p>
              <p className="flex-1 text-sm text-muted">{r.description}</p>
              <button type="button" className="btn-ghost" disabled={!validRange || busy !== null} onClick={() => exportReports([r.key], r.title)}>
                {busy === r.key ? 'Generando…' : 'Descargar Excel'}
              </button>
            </li>
          ))}
        </ul>
        {done && <div className="mt-3"><Notice kind="ok">{done}</Notice></div>}
      </Card>

      <Card>
        <h2 className="mb-1 text-lg font-semibold">Historial mensual y metas</h2>
        <p className="mb-3 text-sm text-muted">
          Meta de ingresos: {history?.income_goal ? formatMoney(history.income_goal) : 'sin definir'} · Meta de usuarios activos: {history?.active_goal ?? '—'}
          <span className="block text-xs">Las metas se cambian en Configuración.</span>
        </p>
        {history === null ? (
          <Spinner />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[52rem] text-sm [&_td]:px-2 [&_td]:py-2.5 [&_th]:px-2 [&_th]:py-2">
              <thead className="text-left text-muted">
                <tr className="border-b border-line">
                  <th>Mes</th>
                  <th className="text-right">Ingresos</th>
                  <th className="text-right">Costo</th>
                  <th className="text-right">Gastos</th>
                  <th className="text-right">Ganancia</th>
                  <th>Meta de ingresos</th>
                  <th className="text-right">Activos</th>
                  <th>Meta de usuarios</th>
                  <th className="text-right">Nuevos</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {history.months.map((m) => (
                  <tr key={m.month}>
                    <td className="capitalize">{monthLabel(m.month)}</td>
                    <td className="money text-right">{formatMoney(m.income)}</td>
                    <td className="money text-right text-muted">{formatMoney(m.cogs)}</td>
                    <td className="money text-right text-muted">{formatMoney(m.expenses)}</td>
                    <td className={`money text-right font-semibold ${m.profit < 0 ? 'text-danger' : 'text-ok'}`}>{formatMoney(m.profit)}</td>
                    <td><Progress value={m.income} goal={history.income_goal} /></td>
                    <td className="text-right">{m.active_members}</td>
                    <td><Progress value={m.active_members} goal={history.active_goal} /></td>
                    <td className="text-right">{m.new_members}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  )
}
