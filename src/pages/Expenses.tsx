import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import { useAuth } from '../auth/AuthContext'
import { VoidModal } from '../components/PaymentModal'
import { Badge, Card, EmptyState, Field, Modal, Notice, PageHeader, Spinner } from '../components/ui'
import { addMonths, newKey, todayBogota } from '../lib/dates'
import { monthLabel, toExpense, type Expense, type ExpenseCategory } from '../lib/finance'
import { formatDate, formatMoney } from '../lib/format'
import { rpcMessage } from '../lib/sales'
import { supabase } from '../lib/supabase'

const digits = (v: string) => v.replace(/\D/g, '')
const moneyInput = (v: string) => (v ? Number(v).toLocaleString('es-CO') : '')

function monthEnd(monthStart: string) {
  const next = addMonths(monthStart, 1)
  const [y, m] = next.split('-').map(Number)
  const d = new Date(Date.UTC(y, m - 1, 0))
  return d.toISOString().slice(0, 10)
}

export function Expenses() {
  const { profile } = useAuth()
  const isOwner = profile?.role === 'owner' || profile?.role === 'admin'
  const [month, setMonth] = useState(() => `${todayBogota().slice(0, 7)}-01`)
  const [category, setCategory] = useState('')
  const [expenses, setExpenses] = useState<Expense[] | null>(null)
  const [categories, setCategories] = useState<ExpenseCategory[]>([])
  const [adding, setAdding] = useState(false)
  const [voiding, setVoiding] = useState<Expense | null>(null)
  const [managing, setManaging] = useState(false)
  const [error, setError] = useState('')

  const loadCategories = useCallback(async () => {
    const { data } = await supabase.from('expense_categories').select('*').order('sort_order').order('name')
    setCategories((data ?? []) as ExpenseCategory[])
  }, [])

  const load = useCallback(async () => {
    setExpenses(null)
    const { data, error: err } = await supabase
      .from('expenses')
      .select('*')
      .gte('expense_date', month)
      .lte('expense_date', monthEnd(month))
      .order('expense_date', { ascending: false })
      .order('created_at', { ascending: false })
    if (err) setError(rpcMessage(err))
    setExpenses((data ?? []).map(toExpense))
  }, [month])

  useEffect(() => {
    loadCategories()
  }, [loadCategories])
  useEffect(() => {
    load()
  }, [load])

  const shown = useMemo(() => (expenses ?? []).filter((e) => !category || e.category_id === category), [expenses, category])
  const total = shown.filter((e) => e.status === 'active').reduce((a, e) => a + e.amount, 0)
  const byCategory = useMemo(() => {
    const map = new Map<string, number>()
    for (const e of expenses ?? []) if (e.status === 'active') map.set(e.category_name, (map.get(e.category_name) ?? 0) + e.amount)
    return [...map.entries()].sort((a, b) => b[1] - a[1])
  }, [expenses])
  const monthTotal = byCategory.reduce((a, [, v]) => a + v, 0)
  const thisMonth = `${todayBogota().slice(0, 7)}-01`

  return (
    <>
      <PageHeader
        title="Gastos"
        subtitle="Arriendo, servicios, nómina, compras y otros. Se restan de la ganancia."
        actions={
          <>
            {isOwner && <button type="button" className="btn-ghost" onClick={() => setManaging(true)}>Categorías</button>}
            <button type="button" className="btn-primary" onClick={() => setAdding(true)}>+ Registrar gasto</button>
          </>
        }
      />
      {error && <div className="mb-4"><Notice kind="error">{error}</Notice></div>}

      <div className="grid gap-4 lg:grid-cols-[1fr_20rem]">
        <Card>
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <button type="button" className="btn-ghost size-11 p-0" aria-label="Mes anterior" onClick={() => setMonth(addMonths(month, -1))}>‹</button>
            <h2 className="min-w-40 text-center text-lg font-semibold capitalize">{monthLabel(month)}</h2>
            <button type="button" className="btn-ghost size-11 p-0" aria-label="Mes siguiente" disabled={month >= thisMonth} onClick={() => setMonth(addMonths(month, 1))}>›</button>
            <select className="input ml-auto w-auto min-w-44" value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Filtrar por categoría">
              <option value="">Todas las categorías</option>
              {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
          {expenses === null ? (
            <Spinner />
          ) : shown.length === 0 ? (
            <EmptyState>No hay gastos en este mes.</EmptyState>
          ) : (
            <ul className="divide-y divide-line">
              {shown.map((e) => {
                const voided = e.status === 'voided'
                return (
                  <li key={e.id} className="flex flex-wrap items-center gap-3 py-3">
                    <div className="min-w-0 flex-1">
                      <p className={`font-semibold ${voided ? 'text-muted line-through' : ''}`}>
                        {e.category_name}
                        {e.description && <span className="font-normal text-muted"> · {e.description}</span>}
                      </p>
                      <p className="text-sm text-muted">
                        {formatDate(e.expense_date)}
                        {e.source === 'payroll' && ' · Nómina'}
                        {voided && e.void_reason && ` · Anulado: ${e.void_reason}`}
                      </p>
                    </div>
                    {voided && <Badge tone="danger">Anulado</Badge>}
                    <span className={`money text-lg font-semibold ${voided ? 'text-muted line-through' : ''}`}>{formatMoney(e.amount)}</span>
                    {!voided && e.source === 'manual' && (
                      <button type="button" className="btn-ghost text-danger" onClick={() => setVoiding(e)}>Anular</button>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
          {shown.length > 0 && (
            <div className="mt-3 flex items-center justify-between border-t border-line pt-3">
              <span className="text-muted">Total{category ? ' de la categoría' : ' del mes'}</span>
              <span className="money text-xl font-bold text-danger">{formatMoney(total)}</span>
            </div>
          )}
        </Card>

        <Card>
          <h2 className="mb-3 text-lg font-semibold">Por categoría</h2>
          {byCategory.length === 0 ? (
            <p className="text-sm text-muted">Sin gastos activos este mes.</p>
          ) : (
            <ul className="space-y-3">
              {byCategory.map(([name, v]) => (
                <li key={name}>
                  <div className="flex justify-between text-sm">
                    <span>{name}</span>
                    <span className="money">{formatMoney(v)}</span>
                  </div>
                  <div className="mt-1 h-2 overflow-hidden rounded-full bg-line">
                    <div className="h-full rounded-full bg-gradient-to-r from-brand to-accent" style={{ width: `${Math.max(3, (v / monthTotal) * 100)}%` }} />
                  </div>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-4 text-xs text-muted">Los gastos de nómina se crean al confirmar la nómina en Entrenadores y se anulan desde allí.</p>
        </Card>
      </div>

      {adding && (
        <ExpenseForm
          categories={categories.filter((c) => c.active)}
          onClose={() => setAdding(false)}
          onSaved={(date) => {
            setAdding(false)
            const m = `${date.slice(0, 7)}-01`
            if (m !== month) setMonth(m)
            else load()
          }}
        />
      )}
      {voiding && (
        <VoidModal
          title="Anular gasto"
          warning={`Se anula ${voiding.category_name} por ${formatMoney(voiding.amount)}. Queda registrado quién lo anuló y por qué.`}
          onClose={() => setVoiding(null)}
          onConfirm={async (reason) => {
            const { error: err } = await supabase.rpc('void_expense', { p_id: voiding.id, p_reason: reason })
            if (err) return rpcMessage(err)
            setVoiding(null)
            load()
            return null
          }}
        />
      )}
      {managing && <CategoriesModal categories={categories} onClose={() => setManaging(false)} onChanged={loadCategories} />}
    </>
  )
}

function ExpenseForm({ categories, onClose, onSaved }: { categories: ExpenseCategory[]; onClose: () => void; onSaved: (date: string) => void }) {
  const today = todayBogota()
  const [date, setDate] = useState(today)
  const [categoryId, setCategoryId] = useState(categories[0]?.id ?? '')
  const [amount, setAmount] = useState('')
  const [description, setDescription] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [key] = useState(newKey)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError('')
    if (!date) return setError('Escribe la fecha del gasto.')
    if (date > today) return setError('La fecha del gasto no puede ser futura.')
    if (!categoryId) return setError('Elige una categoría.')
    if (!amount || Number(amount) <= 0) return setError('El valor debe ser mayor que cero.')
    setBusy(true)
    const { error: err } = await supabase.rpc('add_expense', {
      p_idempotency_key: key,
      p_date: date,
      p_category_id: categoryId,
      p_amount: Number(amount),
      p_description: description.trim(),
    })
    setBusy(false)
    if (err) return setError(rpcMessage(err))
    onSaved(date)
  }

  return (
    <Modal title="Registrar gasto" open onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Fecha">
            <input type="date" className="input" value={date} max={today} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label="Categoría">
            <select className="input" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
              {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </Field>
        </div>
        <Field label="Valor">
          <input className="input money text-lg" inputMode="numeric" placeholder="$0" value={moneyInput(amount)} onChange={(e) => setAmount(digits(e.target.value))} autoFocus />
        </Field>
        <Field label="Descripción (opcional)">
          <input className="input" maxLength={200} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Ej.: recibo de luz de noviembre" />
        </Field>
        {error && <Notice kind="error">{error}</Notice>}
        <button className="btn-primary w-full" disabled={busy}>{busy ? 'Guardando…' : `Guardar gasto${amount ? ` de ${formatMoney(Number(amount))}` : ''}`}</button>
      </form>
    </Modal>
  )
}

function CategoriesModal({ categories, onClose, onChanged }: { categories: ExpenseCategory[]; onClose: () => void; onChanged: () => void }) {
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function add(e: FormEvent) {
    e.preventDefault()
    setError('')
    const clean = name.trim()
    if (!clean) return setError('Escribe el nombre de la categoría.')
    if (categories.some((c) => c.name.toLowerCase() === clean.toLowerCase())) return setError('Ya existe una categoría con ese nombre.')
    setBusy(true)
    const next = Math.max(0, ...categories.map((c) => c.sort_order)) + 1
    const { error: err } = await supabase.from('expense_categories').insert({ name: clean, sort_order: next })
    setBusy(false)
    if (err) return setError(err.code === '23505' ? 'Ya existe una categoría con ese nombre.' : rpcMessage(err))
    setName('')
    onChanged()
  }

  async function toggle(c: ExpenseCategory) {
    setError('')
    const { error: err } = await supabase.from('expense_categories').update({ active: !c.active }).eq('id', c.id)
    if (err) return setError(rpcMessage(err))
    onChanged()
  }

  return (
    <Modal title="Categorías de gasto" open onClose={onClose}>
      <form onSubmit={add} className="mb-4 flex gap-2">
        <input className="input flex-1" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} placeholder="Nueva categoría" aria-label="Nueva categoría" />
        <button className="btn-primary" disabled={busy}>Agregar</button>
      </form>
      {error && <div className="mb-3"><Notice kind="error">{error}</Notice></div>}
      <ul className="divide-y divide-line">
        {categories.map((c) => (
          <li key={c.id} className="flex items-center gap-3 py-2.5">
            <span className={`flex-1 ${c.active ? '' : 'text-muted line-through'}`}>{c.name}</span>
            <button type="button" className="btn-ghost" onClick={() => toggle(c)}>{c.active ? 'Desactivar' : 'Activar'}</button>
          </li>
        ))}
      </ul>
      <p className="mt-3 text-xs text-muted">Las categorías no se borran: al desactivarlas dejan de aparecer para gastos nuevos y los anteriores se conservan.</p>
    </Modal>
  )
}
