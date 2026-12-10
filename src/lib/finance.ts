import { addDays, addMonths, todayBogota } from './dates'
import { formatDate } from './format'
import { STATUS_LABEL, type MemberStatus } from './members'
import { MOVEMENT_LABEL } from './products'
import { supabase } from './supabase'

export interface Expense {
  id: string
  expense_date: string
  category_id: string
  category_name: string
  amount: number
  description: string
  source: 'manual' | 'payroll'
  status: 'active' | 'voided'
  void_reason: string | null
  created_at: string
}

export interface ExpenseCategory {
  id: string
  name: string
  active: boolean
  sort_order: number
}

export interface FinanceRange {
  income: number
  cogs: number
  expenses: number
  profit: number
}

export interface FinanceSummary extends FinanceRange {
  by_category: { name: string; amount: number }[]
  by_method: { name: string; amount: number }[]
  product_sales: number
  new_members: number
}

export interface MonthRow extends FinanceRange {
  month: string
  active_members: number
  new_members: number
}

export interface MonthlyHistory {
  months: MonthRow[]
  income_goal: number | null
  active_goal: number | null
}

export const toExpense = (r: Record<string, unknown>): Expense => ({ ...(r as unknown as Expense), amount: Number(r.amount) })

const num = (v: unknown) => Number(v ?? 0)

export function toSummary(d: Record<string, unknown>): FinanceSummary {
  const list = (v: unknown) => ((v as { name: string; amount: unknown }[]) ?? []).map((x) => ({ name: x.name, amount: num(x.amount) }))
  return {
    income: num(d.income),
    cogs: num(d.cogs),
    expenses: num(d.expenses),
    profit: num(d.profit),
    by_category: list(d.by_category),
    by_method: list(d.by_method),
    product_sales: num(d.product_sales),
    new_members: num(d.new_members),
  }
}

export function toHistory(d: Record<string, unknown>): MonthlyHistory {
  const months = ((d.months as Record<string, unknown>[]) ?? []).map((m) => ({
    month: String(m.month),
    income: num(m.income),
    cogs: num(m.cogs),
    expenses: num(m.expenses),
    profit: num(m.profit),
    active_members: num(m.active_members),
    new_members: num(m.new_members),
  }))
  return {
    months,
    income_goal: d.income_goal === null || d.income_goal === undefined ? null : num(d.income_goal),
    active_goal: d.active_goal === null || d.active_goal === undefined ? null : num(d.active_goal),
  }
}

const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre']

/** 2026-12-01 → diciembre 2026 */
export function monthLabel(iso: string): string {
  const [y, m] = iso.split('-').map(Number)
  return `${MONTHS[m - 1]} ${y}`
}

export type RangePreset = 'this_month' | 'last_month' | 'this_year' | 'last_30' | 'custom'

export const PRESET_LABEL: Record<RangePreset, string> = {
  this_month: 'Este mes',
  last_month: 'Mes pasado',
  last_30: 'Últimos 30 días',
  this_year: 'Este año',
  custom: 'Personalizado',
}

export function presetRange(p: Exclude<RangePreset, 'custom'>): { from: string; to: string } {
  const today = todayBogota()
  const monthStart = `${today.slice(0, 7)}-01`
  switch (p) {
    case 'this_month':
      return { from: monthStart, to: today }
    case 'last_month': {
      const from = addMonths(monthStart, -1)
      return { from, to: addDays(monthStart, -1) }
    }
    case 'last_30':
      return { from: addDays(today, -29), to: today }
    case 'this_year':
      return { from: `${today.slice(0, 4)}-01-01`, to: today }
  }
}

// ===================== Exportar a Excel =====================

type Cell = string | number | null
type ColumnKind = 'text' | 'money' | 'number' | 'date'

export interface SheetColumn {
  header: string
  kind?: ColumnKind
  width?: number
}

export interface Sheet {
  name: string
  columns: SheetColumn[]
  rows: Cell[][]
  /** Fila final de totales: índice de columna → valor */
  totals?: Record<number, number>
}

/** "2026-12-07" → Date en UTC para que Excel muestre el mismo día. */
function excelDate(iso: string | null): Date | null {
  if (!iso) return null
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d))
}

export async function downloadWorkbook(fileName: string, sheets: Sheet[], subtitle: string) {
  const { default: ExcelJS } = await import('exceljs')
  const wb = new ExcelJS.Workbook()
  wb.created = new Date()
  for (const s of sheets) {
    const ws = wb.addWorksheet(s.name.slice(0, 31))
    ws.addRow([s.name]).font = { bold: true, size: 14 }
    ws.addRow([subtitle]).font = { italic: true, color: { argb: 'FF666680' } }
    ws.addRow([])
    const header = ws.addRow(s.columns.map((c) => c.header))
    header.font = { bold: true, color: { argb: 'FFFFFFFF' } }
    header.eachCell((cell) => {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF5B3FD9' } }
    })
    const firstData = header.number + 1
    for (const r of s.rows) {
      ws.addRow(r.map((v, i) => (s.columns[i]?.kind === 'date' && typeof v === 'string' ? excelDate(v) : v)))
    }
    if (s.totals && s.rows.length > 0) {
      const row: Cell[] = s.columns.map(() => null)
      row[0] = 'Total'
      for (const [i, v] of Object.entries(s.totals)) row[Number(i)] = v
      ws.addRow(row).font = { bold: true }
    }
    s.columns.forEach((c, i) => {
      const col = ws.getColumn(i + 1)
      col.width = c.width ?? (c.kind === 'money' ? 14 : c.kind === 'date' ? 13 : 20)
      for (let r = firstData; r <= ws.rowCount; r++) {
        const cell = ws.getCell(r, i + 1)
        if (c.kind === 'money') cell.numFmt = '"$"#,##0'
        else if (c.kind === 'date') cell.numFmt = 'dd/mm/yyyy'
      }
    })
    ws.views = [{ state: 'frozen', ySplit: header.number }]
  }
  const buffer = await wb.xlsx.writeBuffer()
  const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}

// ===================== Datos de cada reporte =====================

/** Trae todas las filas en bloques de 1000 (límite de la API). */
async function fetchAll<T>(build: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await build(from, from + 999)
    if (error) throw new Error(error.message)
    out.push(...(data ?? []))
    if (!data || data.length < 1000) break
  }
  return out
}

type Row = Record<string, unknown>
const s = (v: unknown) => (v === null || v === undefined ? '' : String(v))
const n = (v: unknown) => Number(v ?? 0)
const sum = (rows: Cell[][], i: number) => rows.reduce((a, r) => a + n(r[i]), 0)
const yesNo = (v: unknown) => (v ? 'Sí' : 'No')
const STATUS = (v: unknown) => (v === 'voided' ? 'Anulado' : 'Activo')
const bogotaDate = (ts: unknown) => (ts ? new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(new Date(String(ts))) : null)
const bogotaTime = (ts: unknown) =>
  ts ? new Intl.DateTimeFormat('es-CO', { timeZone: 'America/Bogota', hour: '2-digit', minute: '2-digit', hour12: true }).format(new Date(String(ts))) : ''

async function profileNames(): Promise<Map<string, string>> {
  const { data } = await supabase.from('profiles').select('id, full_name')
  return new Map((data ?? []).map((p) => [p.id as string, p.full_name as string]))
}

export async function membersSheets(from: string, to: string): Promise<Sheet[]> {
  const [overview, created] = await Promise.all([
    fetchAll<Row>((a, b) => supabase.from('member_overview').select('*').order('full_name').range(a, b)),
    fetchAll<Row>((a, b) => supabase.from('members').select('id, created_at').range(a, b)),
  ])
  const createdAt = new Map(created.map((m) => [m.id as string, bogotaDate(m.created_at)]))
  const rows: Cell[][] = overview.map((m) => [
    s(m.full_name),
    s(m.phone),
    [m.document_type, m.document_number].filter(Boolean).join(' '),
    s(m.birth_date) || null,
    s(m.guardian_name),
    STATUS_LABEL[m.status as MemberStatus] ?? s(m.status),
    s(m.current_plan ?? m.last_plan),
    s(m.due_date) || null,
    n(m.balance),
    createdAt.get(m.id as string) ?? null,
  ])
  const news = rows.filter((r) => r[9] && String(r[9]) >= from && String(r[9]) <= to)
  const columns: SheetColumn[] = [
    { header: 'Nombre', width: 28 },
    { header: 'Teléfono', width: 14 },
    { header: 'Documento', width: 16 },
    { header: 'Nacimiento', kind: 'date' },
    { header: 'Acudiente', width: 22 },
    { header: 'Estado', width: 14 },
    { header: 'Plan', width: 22 },
    { header: 'Vence', kind: 'date' },
    { header: 'Saldo pendiente', kind: 'money', width: 16 },
    { header: 'Registrado', kind: 'date' },
  ]
  return [
    { name: 'Usuarios', columns, rows, totals: { 8: sum(rows, 8) } },
    { name: 'Usuarios nuevos del rango', columns, rows: news },
  ]
}

export async function paymentsSheets(from: string, to: string): Promise<Sheet[]> {
  const [names, payments, sales] = await Promise.all([
    profileNames(),
    fetchAll<Row>((a, b) =>
      supabase.from('payments').select('*, sales!inner(receipt_number, status, members(full_name))').gte('paid_date', from).lte('paid_date', to).order('paid_at').range(a, b),
    ),
    fetchAll<Row>((a, b) =>
      supabase.from('sales').select('*, members(full_name), sale_items(description, quantity, line_total)').gte('sale_date', from).lte('sale_date', to).order('receipt_number').range(a, b),
    ),
  ])
  const pRows: Cell[][] = payments.map((p) => {
    const sale = p.sales as Row
    const member = sale?.members as Row | null
    const counts = p.status === 'active' && sale?.status === 'active'
    return [
      s(p.paid_date),
      bogotaTime(p.paid_at),
      n(sale?.receipt_number),
      s(member?.full_name) || 'Sin usuario',
      s(p.method_name),
      p.is_installment ? 'Abono' : 'Pago al vender',
      names.get(s(p.received_by)) ?? '',
      counts ? 'Activo' : 'Anulado',
      counts ? n(p.amount) : 0,
      s(p.void_reason),
    ]
  })
  const sRows: Cell[][] = sales.map((x) => {
    const items = (x.sale_items as Row[]) ?? []
    const active = x.status === 'active'
    return [
      n(x.receipt_number),
      s(x.sale_date),
      s((x.members as Row | null)?.full_name) || 'Sin usuario',
      items.map((i) => (n(i.quantity) > 1 ? `${n(i.quantity)} × ${s(i.description)}` : s(i.description))).join(', '),
      n(x.subtotal),
      n(x.discount) + n(x.promotion_discount),
      active ? n(x.total) : 0,
      names.get(s(x.cashier_id)) ?? '',
      STATUS(x.status),
      s(x.void_reason),
    ]
  })
  return [
    {
      name: 'Cobros y abonos',
      columns: [
        { header: 'Fecha', kind: 'date' },
        { header: 'Hora', width: 11 },
        { header: 'Recibo', kind: 'number', width: 9 },
        { header: 'Usuario', width: 26 },
        { header: 'Medio', width: 16 },
        { header: 'Tipo', width: 16 },
        { header: 'Recibió', width: 20 },
        { header: 'Estado', width: 10 },
        { header: 'Valor', kind: 'money' },
        { header: 'Motivo de anulación', width: 28 },
      ],
      rows: pRows,
      totals: { 8: sum(pRows, 8) },
    },
    {
      name: 'Ventas',
      columns: [
        { header: 'Recibo', kind: 'number', width: 9 },
        { header: 'Fecha', kind: 'date' },
        { header: 'Usuario', width: 26 },
        { header: 'Detalle', width: 40 },
        { header: 'Subtotal', kind: 'money' },
        { header: 'Descuentos', kind: 'money' },
        { header: 'Total', kind: 'money' },
        { header: 'Cajero', width: 20 },
        { header: 'Estado', width: 10 },
        { header: 'Motivo de anulación', width: 28 },
      ],
      rows: sRows,
      totals: { 6: sum(sRows, 6) },
    },
  ]
}

export async function cashSheets(from: string, to: string): Promise<Sheet[]> {
  const [names, sessions] = await Promise.all([
    profileNames(),
    fetchAll<Row>((a, b) => supabase.from('cash_session_summary').select('*').gte('business_date', from).lte('business_date', to).order('opened_at').range(a, b)),
  ])
  const rows: Cell[][] = sessions.map((c) => [
    s(c.business_date),
    s(c.shift_name),
    names.get(s(c.opened_by)) ?? '',
    bogotaTime(c.opened_at),
    names.get(s(c.closed_by)) ?? '',
    bogotaTime(c.closed_at),
    n(c.opening_amount),
    n(c.cash_sales),
    n(c.cash_in),
    n(c.cash_out),
    c.status === 'closed' ? n(c.expected_cash) : null,
    c.status === 'closed' ? n(c.counted_cash) : null,
    c.status === 'closed' ? n(c.difference) : null,
    n(c.non_cash_sales),
    c.status === 'closed' ? 'Cerrada' : 'Abierta',
    s(c.close_notes),
  ])
  return [
    {
      name: 'Cierres de caja',
      columns: [
        { header: 'Fecha', kind: 'date' },
        { header: 'Turno', width: 12 },
        { header: 'Abrió', width: 18 },
        { header: 'Hora apertura', width: 13 },
        { header: 'Cerró', width: 18 },
        { header: 'Hora cierre', width: 12 },
        { header: 'Base', kind: 'money' },
        { header: 'Ventas efectivo', kind: 'money', width: 15 },
        { header: 'Entradas', kind: 'money' },
        { header: 'Salidas', kind: 'money' },
        { header: 'Esperado', kind: 'money' },
        { header: 'Contado', kind: 'money' },
        { header: 'Diferencia', kind: 'money' },
        { header: 'Otros medios', kind: 'money' },
        { header: 'Estado', width: 10 },
        { header: 'Notas', width: 28 },
      ],
      rows,
      totals: { 7: sum(rows, 7), 8: sum(rows, 8), 9: sum(rows, 9), 12: sum(rows, 12), 13: sum(rows, 13) },
    },
  ]
}

export async function inventorySheets(from: string, to: string): Promise<Sheet[]> {
  const [names, products, movements] = await Promise.all([
    profileNames(),
    fetchAll<Row>((a, b) => supabase.from('products').select('*').order('name').range(a, b)),
    fetchAll<Row>((a, b) =>
      supabase.from('inventory_movements').select('*, products(name)').gte('created_at', `${from}T00:00:00-05:00`).lt('created_at', `${addDays(to, 1)}T00:00:00-05:00`).order('created_at').range(a, b),
    ),
  ])
  const pRows: Cell[][] = products.map((p) => [
    s(p.name),
    n(p.purchase_price),
    n(p.sale_price),
    n(p.stock),
    n(p.min_stock),
    n(p.stock) * n(p.purchase_price),
    n(p.stock) <= n(p.min_stock) ? 'Sí' : 'No',
    p.active ? 'Activo' : 'Inactivo',
  ])
  const mRows: Cell[][] = movements.map((m) => [
    bogotaDate(m.created_at),
    bogotaTime(m.created_at),
    s((m.products as Row | null)?.name),
    MOVEMENT_LABEL[m.kind as keyof typeof MOVEMENT_LABEL] ?? s(m.kind),
    n(m.quantity),
    n(m.unit_cost),
    n(m.stock_after),
    s(m.reason),
    names.get(s(m.created_by)) ?? '',
  ])
  return [
    {
      name: 'Inventario actual',
      columns: [
        { header: 'Producto', width: 26 },
        { header: 'Costo', kind: 'money' },
        { header: 'Precio venta', kind: 'money' },
        { header: 'Existencias', kind: 'number', width: 12 },
        { header: 'Mínimo', kind: 'number', width: 9 },
        { header: 'Valor en costo', kind: 'money', width: 15 },
        { header: 'Stock bajo', width: 10 },
        { header: 'Estado', width: 10 },
      ],
      rows: pRows,
      totals: { 5: sum(pRows, 5) },
    },
    {
      name: 'Movimientos de inventario',
      columns: [
        { header: 'Fecha', kind: 'date' },
        { header: 'Hora', width: 11 },
        { header: 'Producto', width: 26 },
        { header: 'Tipo', width: 18 },
        { header: 'Cantidad', kind: 'number', width: 10 },
        { header: 'Costo unitario', kind: 'money' },
        { header: 'Quedan', kind: 'number', width: 9 },
        { header: 'Motivo', width: 28 },
        { header: 'Usuario', width: 18 },
      ],
      rows: mRows,
    },
  ]
}

export async function trainerSheets(from: string, to: string): Promise<Sheet[]> {
  const [shifts, payrolls] = await Promise.all([
    fetchAll<Row>((a, b) => supabase.from('trainer_shift_view').select('*').gte('work_date', from).lte('work_date', to).order('clock_in').range(a, b)),
    fetchAll<Row>((a, b) => supabase.from('payrolls').select('*').lte('period_start', to).gte('period_end', from).order('period_start').range(a, b)),
  ])
  const sRows: Cell[][] = shifts.map((x) => {
    const active = x.status === 'active'
    const minutes = active && x.minutes !== null ? n(x.minutes) : 0
    return [
      s(x.trainer_name),
      s(x.work_date),
      bogotaTime(x.clock_in),
      x.clock_out ? bogotaTime(x.clock_out) : 'En turno',
      Math.round((minutes / 60) * 100) / 100,
      x.source === 'manual' ? 'A mano' : 'Reloj',
      x.corrected_at ? `Sí: ${s(x.correction_reason)}` : 'No',
      active ? (x.needs_review ? 'Por revisar' : 'Activo') : 'Anulado',
      yesNo(x.payroll_id),
    ]
  })
  const pRows: Cell[][] = payrolls.map((p) => [
    s(p.trainer_name),
    s(p.period_start),
    s(p.period_end),
    p.pay_type === 'salary' ? 'Sueldo fijo' : 'Por horas',
    Math.round((n(p.total_minutes) / 60) * 100) / 100,
    p.status === 'active' ? n(p.amount) : 0,
    STATUS(p.status),
    s(p.void_reason),
  ])
  return [
    {
      name: 'Horas de entrenadores',
      columns: [
        { header: 'Entrenador', width: 24 },
        { header: 'Fecha', kind: 'date' },
        { header: 'Entrada', width: 11 },
        { header: 'Salida', width: 11 },
        { header: 'Horas', kind: 'number', width: 9 },
        { header: 'Origen', width: 10 },
        { header: 'Corregido', width: 26 },
        { header: 'Estado', width: 12 },
        { header: 'Pagado', width: 9 },
      ],
      rows: sRows,
      totals: { 4: Math.round(sum(sRows, 4) * 100) / 100 },
    },
    {
      name: 'Nóminas',
      columns: [
        { header: 'Entrenador', width: 24 },
        { header: 'Desde', kind: 'date' },
        { header: 'Hasta', kind: 'date' },
        { header: 'Forma de pago', width: 14 },
        { header: 'Horas', kind: 'number', width: 9 },
        { header: 'Valor', kind: 'money' },
        { header: 'Estado', width: 10 },
        { header: 'Motivo de anulación', width: 28 },
      ],
      rows: pRows,
      totals: { 5: sum(pRows, 5) },
    },
  ]
}

export async function expenseSheets(from: string, to: string): Promise<Sheet[]> {
  const [names, expenses, summary, history] = await Promise.all([
    profileNames(),
    fetchAll<Row>((a, b) => supabase.from('expenses').select('*').gte('expense_date', from).lte('expense_date', to).order('expense_date').range(a, b)),
    supabase.rpc('finance_summary', { p_from: from, p_to: to }),
    supabase.rpc('finance_monthly', { p_months: 12 }),
  ])
  if (summary.error) throw new Error(summary.error.message)
  const sm = toSummary(summary.data as Row)
  const eRows: Cell[][] = expenses.map((e) => [
    s(e.expense_date),
    s(e.category_name),
    s(e.description),
    e.source === 'payroll' ? 'Nómina' : 'Manual',
    names.get(s(e.created_by)) ?? '',
    STATUS(e.status),
    e.status === 'active' ? n(e.amount) : 0,
    s(e.void_reason),
  ])
  const sheets: Sheet[] = [
    {
      name: 'Ganancia',
      columns: [{ header: 'Concepto', width: 34 }, { header: 'Valor', kind: 'money', width: 16 }],
      rows: [
        ['Ingresos (pagos y abonos recibidos)', sm.income],
        ['Costo de los productos vendidos', -sm.cogs],
        ['Gastos', -sm.expenses],
        ['Ganancia neta', sm.profit],
        [null, null],
        ...sm.by_category.map((c): Cell[] => [`Gasto: ${c.name}`, c.amount]),
        ...sm.by_method.map((c): Cell[] => [`Ingreso: ${c.name}`, c.amount]),
      ],
    },
    {
      name: 'Gastos',
      columns: [
        { header: 'Fecha', kind: 'date' },
        { header: 'Categoría', width: 22 },
        { header: 'Descripción', width: 36 },
        { header: 'Origen', width: 10 },
        { header: 'Registró', width: 18 },
        { header: 'Estado', width: 10 },
        { header: 'Valor', kind: 'money' },
        { header: 'Motivo de anulación', width: 28 },
      ],
      rows: eRows,
      totals: { 6: sum(eRows, 6) },
    },
  ]
  if (!history.error) {
    const h = toHistory(history.data as Row)
    sheets.push({
      name: 'Historial mensual',
      columns: [
        { header: 'Mes', width: 18 },
        { header: 'Ingresos', kind: 'money' },
        { header: 'Costo productos', kind: 'money', width: 15 },
        { header: 'Gastos', kind: 'money' },
        { header: 'Ganancia', kind: 'money' },
        { header: 'Meta de ingresos', kind: 'money', width: 16 },
        { header: '% de la meta', kind: 'number', width: 12 },
        { header: 'Usuarios activos', kind: 'number', width: 14 },
        { header: 'Usuarios nuevos', kind: 'number', width: 13 },
      ],
      rows: h.months.map((m) => [
        monthLabel(m.month),
        m.income,
        m.cogs,
        m.expenses,
        m.profit,
        h.income_goal,
        h.income_goal ? Math.round((m.income / h.income_goal) * 100) : null,
        m.active_members,
        m.new_members,
      ]),
    })
  }
  return sheets
}

export interface ReportDef {
  key: string
  title: string
  description: string
  build: (from: string, to: string) => Promise<Sheet[]>
}

export const REPORTS: ReportDef[] = [
  { key: 'usuarios', title: 'Usuarios', description: 'Todos los usuarios con estado, plan, vencimiento y saldo; y los nuevos del rango.', build: membersSheets },
  { key: 'cobros', title: 'Cobros y abonos', description: 'Cada pago recibido y cada venta del rango, con anulaciones.', build: paymentsSheets },
  { key: 'caja', title: 'Cierres de caja', description: 'Turnos de caja: base, ventas, entradas, salidas y diferencias.', build: cashSheets },
  { key: 'inventario', title: 'Inventario', description: 'Existencias actuales y movimientos del rango.', build: inventorySheets },
  { key: 'entrenadores', title: 'Horas y nómina', description: 'Turnos de los entrenadores y nóminas del rango.', build: trainerSheets },
  { key: 'gastos', title: 'Gastos y ganancia', description: 'Gastos, ganancia neta e historial de los últimos 12 meses.', build: expenseSheets },
]

export function rangeLabel(from: string, to: string) {
  return `Del ${formatDate(from)} al ${formatDate(to)}`
}
