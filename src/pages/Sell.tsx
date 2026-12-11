import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useAuth } from '../auth/AuthContext'
import { AuthorizeModal } from '../components/AuthorizeModal'
import { MethodPicker } from '../components/PaidPlanModal'
import { Icon } from '../components/Icon'
import { Badge, Card, Field, Notice, PageHeader, PendingBalance, Spinner } from '../components/ui'
import { addDays, newKey, planDueDate, todayBogota } from '../lib/dates'
import { formatDate, formatMoney } from '../lib/format'
import { normalizeSearch, STATUS_LABEL, STATUS_TONE, type MemberOverview, type Plan } from '../lib/members'
import { useOpenSession } from '../lib/cash'
import { toProduct, type Product } from '../lib/products'
import { PROMO_SELECT, promoDetail, promoLeft, toPromotion, withUsage, type Promotion } from '../lib/promotions'
import { isManager } from '../lib/roles'
import { rpcMessage, type PaymentMethod } from '../lib/sales'
import { supabase } from '../lib/supabase'

interface ItemDraft {
  planId: string
  periods: number
}
interface PaymentDraft {
  methodId: string
  amount: string
}

const digits = (v: string) => v.replace(/\D/g, '')
const promoCovers = (p: Promotion, planId: string) => p.plan_ids.length === 0 || p.plan_ids.includes(planId)

export function Sell() {
  const { profile } = useAuth()
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const manager = isManager(profile?.role)
  const { session } = useOpenSession()

  const [members, setMembers] = useState<MemberOverview[] | null>(null)
  const [plans, setPlans] = useState<Plan[]>([])
  const [methods, setMethods] = useState<PaymentMethod[]>([])
  const [memberId, setMemberId] = useState(params.get('usuario') ?? '')
  const [query, setQuery] = useState('')
  const [items, setItems] = useState<ItemDraft[]>([])
  const [discount, setDiscount] = useState('')
  const [discountReason, setDiscountReason] = useState('')
  const [payments, setPayments] = useState<PaymentDraft[]>([])
  const [paymentsTouched, setPaymentsTouched] = useState(false)
  const [notes, setNotes] = useState('')
  const [startDate, setStartDate] = useState('')
  const [promos, setPromos] = useState<Promotion[]>([])
  const [promoId, setPromoId] = useState('')
  const [authId, setAuthId] = useState<string | null>(null)
  const [stockAuthId, setStockAuthId] = useState<string | null>(null)
  const [authorizing, setAuthorizing] = useState<'discount' | 'stock' | null>(null)
  const [products, setProducts] = useState<Product[]>([])
  const [productItems, setProductItems] = useState<{ productId: string; qty: number }[]>([])
  const [productQuery, setProductQuery] = useState('')
  const [key, setKey] = useState(newKey)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    Promise.all([
      supabase.from('member_overview').select('*').order('full_name'),
      supabase.from('plans').select('*').eq('active', true).order('sort_order'),
      supabase.from('payment_methods').select('*').eq('active', true).order('sort_order'),
      supabase.from('products').select('*').eq('active', true).order('name'),
      supabase.from('promotions').select(PROMO_SELECT).eq('active', true).lte('starts_on', todayBogota()).gte('ends_on', todayBogota()).order('name'),
    ]).then(async ([m, p, pm, prod, pr]) => {
      const productList = (prod.data ?? []).map(toProduct)
      setProducts(productList)
      const promoList = await withUsage((pr.data ?? []).map(toPromotion), supabase)
      setPromos(promoList.filter((x) => promoLeft(x) !== 0))
      setMembers((m.data ?? []).map((x) => ({ ...x, balance: Number(x.balance) })) as MemberOverview[])
      const planList = (p.data ?? []).map((x) => ({ ...x, price: Number(x.price) })) as Plan[]
      setPlans(planList)
      const methodList = (pm.data ?? []) as PaymentMethod[]
      setMethods(methodList)
      const wanted = params.get('plan')
      const wantedProduct = params.get('producto')
      if (wantedProduct && productList.some((x) => x.id === wantedProduct)) {
        // Venta de producto: sin plan por defecto
        setProductItems([{ productId: wantedProduct, qty: 1 }])
      } else if (wanted || params.get('usuario')) {
        // Con usuario o plan escogido se arranca con ese plan; sin nada, la venta empieza vacía (bebidas, día…)
        const initial = planList.find((x) => x.id === wanted) ?? planList.find((x) => x.name === 'Mensualidad sin asesoría') ?? planList[0]
        if (initial) setItems([{ planId: initial.id, periods: 1 }])
      }
      const cash = methodList.find((x) => x.is_cash) ?? methodList[0]
      if (cash) setPayments([{ methodId: cash.id, amount: '' }])
    })
  }, [params])

  const member = members?.find((m) => m.id === memberId) ?? null
  // Sin usuario solo se cobra el pase de un día (visitantes)
  const isDayPass = (planId: string) => {
    const p = plans.find((x) => x.id === planId)
    return !!p && p.kind !== 'tickets' && p.duration_unit === 'days' && p.duration_qty === 1
  }
  const needsMember = items.some((it) => !isDayPass(it.planId))
  const dayPlan = plans.find((p) => p.kind !== 'tickets' && p.duration_unit === 'days' && p.duration_qty === 1)

  const productLines = productItems.map((it) => ({ ...it, product: products.find((p) => p.id === it.productId)! })).filter((l) => l.product)
  const shortages = productLines.filter((l) => l.qty > l.product.stock)
  const subtotal =
    items.reduce((s, it) => s + (plans.find((p) => p.id === it.planId)?.price ?? 0) * it.periods, 0) +
    productLines.reduce((s, l) => s + l.product.sale_price * l.qty, 0)
  const discountN = Number(digits(discount)) || 0
  const promo = promos.find((p) => p.id === promoId) ?? null
  // Misma regla que create_sale en la base de datos
  const promoDiscount = useMemo(() => {
    if (!promo) return 0
    let applicable = 0
    let planDiff = 0
    for (const it of items) {
      const plan = plans.find((p) => p.id === it.planId)
      if (!plan || !promoCovers(promo, plan.id)) continue
      applicable += plan.price * it.periods
      if (promo.kind === 'promo_plan' && promo.value < plan.price) planDiff += (plan.price - promo.value) * it.periods
    }
    if (promo.kind === 'percent') return Math.round((applicable * promo.value) / 100)
    if (promo.kind === 'fixed') return Math.min(promo.value, applicable)
    return planDiff
  }, [promo, items, plans])
  const promoApplies = !promo || items.some((it) => promoCovers(promo, it.planId))
  const total = Math.max(subtotal - discountN - promoDiscount, 0)

  // Si cambia el descuento o el usuario, la autorización anterior ya no sirve
  useEffect(() => {
    setAuthId(null)
  }, [discountN, memberId])
  useEffect(() => {
    setStockAuthId(null)
  }, [productItems])

  const productResults = useMemo(() => {
    const q = normalizeSearch(productQuery)
    if (!q) return []
    return products.filter((p) => normalizeSearch(p.name).includes(q) && !productItems.some((i) => i.productId === p.id)).slice(0, 6)
  }, [products, productQuery, productItems])
  const paid = payments.reduce((s, p) => s + (Number(digits(p.amount)) || 0), 0)
  const balance = total - paid

  // Mientras no se toquen los pagos, el primer pago es por el total
  useEffect(() => {
    if (!paymentsTouched) setPayments((ps) => (ps.length ? [{ ...ps[0], amount: total ? String(total) : '' }, ...ps.slice(1)] : ps))
  }, [total, paymentsTouched])

  // Inicio automático: el día siguiente al vencimiento vigente o hoy
  const autoStart = member?.due_date && member.due_date > todayBogota() ? member.due_date : todayBogota()
  const minStart = addDays(todayBogota(), -60)
  const maxStart = addDays(todayBogota(), 90)

  // Vista previa de fechas: misma regla que la base de datos
  const preview = useMemo(() => {
    if (!member) return []
    const today = todayBogota()
    let start = startDate || autoStart
    const tStart = startDate || today
    const rows: { plan: string; start: string; due: string; entries?: number | null }[] = []
    for (const it of items) {
      const plan = plans.find((p) => p.id === it.planId)
      if (!plan) continue
      for (let i = 0; i < it.periods; i++) {
        if (plan.kind === 'tickets') {
          rows.push({ plan: plan.name, start: tStart, due: planDueDate(tStart, plan.duration_unit, plan.duration_qty), entries: plan.entries })
        } else if (plan.duration_unit === 'days' && plan.duration_qty === 1) {
          rows.push({ plan: plan.name, start: tStart, due: planDueDate(tStart, 'days', 1) })
        } else {
          const due = planDueDate(start, plan.duration_unit, plan.duration_qty)
          rows.push({ plan: plan.name, start, due })
          start = due
        }
      }
    }
    return rows
  }, [member, items, plans, startDate, autoStart])

  const results = useMemo(() => {
    if (!members || !query.trim()) return []
    const q = normalizeSearch(query)
    const d = digits(query)
    return members
      .filter((m) => normalizeSearch(`${m.full_name} ${m.document_number ?? ''}`).includes(q) || (d.length >= 3 && m.phone.includes(d)))
      .slice(0, 8)
  }, [members, query])

  async function submit(e?: FormEvent, approved?: { discount?: string; stock?: string }) {
    e?.preventDefault()
    if (busy) return
    const auth = approved?.discount ?? authId
    const stockAuth = approved?.stock ?? stockAuthId
    if (!session) return setError('No hay caja abierta. Abre la caja antes de cobrar.')
    setError('')
    if (items.length === 0 && productLines.length === 0) return setError('Agrega al menos un plan o producto.')
    if (needsMember && !member) return setError('Escoge el usuario para cobrar ese plan. Sin usuario solo se cobra el Día.')
    if (discountN + promoDiscount > subtotal) return setError('Los descuentos no pueden ser mayores que el valor.')
    if (startDate && (startDate < minStart || startDate > maxStart)) return setError('La fecha de inicio debe estar entre 60 días atrás y 90 días adelante.')
    if (!promoApplies) return setError('La promoción no aplica a los planes escogidos.')
    if (discountN > 0 && !discountReason.trim()) return setError('Escribe el motivo del descuento.')
    const pays = payments.filter((p) => Number(digits(p.amount)) > 0).map((p) => ({ method_id: p.methodId, amount: Number(digits(p.amount)) }))
    if (paid > total) return setError('Los pagos superan el total.')
    if (!member && paid < total) return setError('Una venta sin usuario debe pagarse completa.')
    if (pays.length === 0 && !approved && !confirm('No registraste ningún pago. Todo el valor quedará pendiente. ¿Continuar?')) return
    if (discountN > 0 && !manager && !auth) {
      setAuthorizing('discount')
      return
    }
    if (shortages.length > 0 && !manager && !stockAuth) {
      setAuthorizing('stock')
      return
    }

    setBusy(true)
    const { data, error } = await supabase.rpc('create_sale', {
      p_idempotency_key: key,
      p_member_id: member?.id ?? null,
      p_items: [
        ...items.map((i) => ({ plan_id: i.planId, periods: i.periods })),
        ...productLines.map((l) => ({ product_id: l.productId, quantity: l.qty })),
      ],
      p_payments: pays,
      p_discount: discountN,
      p_discount_reason: discountN > 0 ? discountReason.trim() : null,
      p_notes: notes.trim(),
      p_promotion_id: promo?.id ?? null,
      p_authorization_id: discountN > 0 && !manager ? auth : null,
      p_stock_authorization_id: shortages.length > 0 && !manager ? stockAuth : null,
      p_start_date: items.length > 0 && startDate ? startDate : null,
    })
    if (error) {
      setBusy(false)
      setError(rpcMessage(error))
      return
    }
    setKey(newKey())
    navigate(`/ventas/${data}`, { replace: true })
  }

  if (members === null) return <Spinner />

  return (
    <>
      <PageHeader title="Vender" subtitle="Cobro de planes, renovaciones y productos." />
      {session === null && (
        <div className="mb-5">
          <Notice kind="error">
            No hay caja abierta. Sin caja abierta no se puede cobrar.{' '}
            <Link to="/caja" className="font-semibold underline">Abrir caja</Link>
          </Notice>
        </div>
      )}
      <form onSubmit={submit} className="grid gap-5 lg:grid-cols-[1fr_24rem]">
        <div className="space-y-5">
          <Card>
            <h2 className="mb-3 text-lg font-semibold">Usuario</h2>
            {member ? (
              <div className="flex flex-wrap items-center gap-3">
                <div className="min-w-0 flex-1">
                  <p className="text-lg font-semibold">{member.full_name}</p>
                  <p className="text-sm text-muted">
                    {member.phone}
                    {member.due_date && ` · ${member.status === 'expired' ? 'venció' : 'vence'} ${formatDate(member.due_date)}`}
                  </p>
                </div>
                <Badge tone={STATUS_TONE[member.status]}>{STATUS_LABEL[member.status]}</Badge>
                <PendingBalance amount={member.balance} />
                <button type="button" className="btn-ghost" onClick={() => { setMemberId(''); setQuery('') }}>Cambiar</button>
              </div>
            ) : (
              <>
                <input className="input text-lg" type="search" placeholder="Buscar por nombre, teléfono o documento" value={query} onChange={(e) => setQuery(e.target.value)} autoFocus />
                <ul className="mt-2 divide-y divide-line">
                  {results.map((m) => (
                    <li key={m.id}>
                      <button type="button" className="flex min-h-12 w-full items-center gap-3 rounded-lg px-2 text-left hover:bg-brand/10" onClick={() => {
                        setMemberId(m.id)
                        // Al escoger usuario sin nada en la venta, propone la mensualidad
                        const def = plans.find((x) => x.name === 'Mensualidad sin asesoría') ?? plans[0]
                        if (items.length === 0 && productLines.length === 0 && def) setItems([{ planId: def.id, periods: 1 }])
                      }}>
                        <span className="flex-1 font-medium">{m.full_name}</span>
                        <span className="text-sm text-muted">{m.phone}</span>
                        <Badge tone={STATUS_TONE[m.status]}>{STATUS_LABEL[m.status]}</Badge>
                      </button>
                    </li>
                  ))}
                </ul>
                {query.trim() && results.length === 0 && <p className="mt-2 text-sm text-muted">No se encontró. Créalo primero en Usuarios → Nuevo usuario.</p>}
                <div className="mt-3 flex flex-wrap items-center gap-3">
                  {dayPlan && !items.some((it) => it.planId === dayPlan.id) && (
                    <button type="button" className="btn-ghost" onClick={() => setItems([...items.filter((it) => isDayPass(it.planId)), { planId: dayPlan.id, periods: 1 }])}>
                      + Visitante del día ({formatMoney(dayPlan.price)})
                    </button>
                  )}
                  <p className="text-xs text-muted">Sin usuario puedes cobrar el Día o solo bebidas y productos, en Efectivo o Nequi (pago completo).</p>
                </div>
              </>
            )}
            {member && member.balance > 0 && (
              <p className="mt-3 text-sm text-danger">Este usuario tiene saldo pendiente de cobros anteriores. Puedes abonarlo desde su ficha.</p>
            )}
          </Card>

          <Card>
            <h2 className="mb-3 text-lg font-semibold">Planes</h2>
            <div className="space-y-3">
              {items.map((it, i) => {
                const plan = plans.find((p) => p.id === it.planId)
                return (
                  <div key={i} className="flex flex-wrap items-end gap-3 rounded-xl border border-line p-3">
                    <div className="min-w-56 flex-1">
                      <Field label="Plan">
                        <select className="input" value={it.planId} onChange={(e) => setItems(items.map((x, j) => (j === i ? { ...x, planId: e.target.value } : x)))}>
                          {plans.map((p) => (
                            <option key={p.id} value={p.id}>{p.name} · {formatMoney(p.price)}{p.kind === 'tickets' ? ` · ${p.entries} entradas` : ''}</option>
                          ))}
                        </select>
                      </Field>
                      {plan?.description && <p className="mt-1 text-xs text-warn">{plan.description}</p>}
                    </div>
                    <div>
                      <span className="label">Periodos</span>
                      <div className="flex items-center gap-1">
                        <button type="button" className="btn-ghost size-11 p-0" aria-label="Menos" onClick={() => setItems(items.map((x, j) => (j === i ? { ...x, periods: Math.max(1, x.periods - 1) } : x)))}>−</button>
                        <span className="money w-10 text-center text-lg">{it.periods}</span>
                        <button type="button" className="btn-ghost size-11 p-0" aria-label="Más" onClick={() => setItems(items.map((x, j) => (j === i ? { ...x, periods: Math.min(24, x.periods + 1) } : x)))}>+</button>
                      </div>
                    </div>
                    <p className="money min-w-24 pb-2.5 text-right text-lg">{formatMoney((plan?.price ?? 0) * it.periods)}</p>
                    {(
                      <button type="button" className="btn-ghost size-11 p-0" aria-label="Quitar plan" onClick={() => setItems(items.filter((_, j) => j !== i))}>
                        <Icon name="x" className="size-4" />
                      </button>
                    )}
                  </div>
                )
              })}
            </div>
            <button type="button" className="mt-3 text-sm text-accent" onClick={() => plans[0] && setItems([...items, { planId: plans[0].id, periods: 1 }])}>
              {items.length ? '+ Agregar otro plan' : '+ Agregar plan'}
            </button>
            {preview.length > 0 && (
              <div className="mt-4 rounded-xl bg-brand/10 p-3 text-sm">
                {preview.map((r, i) => (
                  <p key={i}>
                    <span className="text-muted">{r.plan}:</span> desde {formatDate(r.start)} · vence <strong>{formatDate(r.due)}</strong>
                    {r.entries ? ` · ${r.entries} entradas` : ''}
                  </p>
                ))}
                {member?.status !== 'active' && preview.some((r) => r.start > todayBogota()) && <p className="mt-1 text-xs text-muted">Pago adelantado: el usuario cuenta como activo desde ya.</p>}
              </div>
            )}
            {items.length > 0 && member && (
              <div className="mt-4 grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
                <Field label="Fecha de inicio" hint={startDate ? undefined : `Automática: ${formatDate(autoStart)}`}>
                  <input className="input" type="date" min={minStart} max={maxStart} value={startDate || autoStart} onChange={(e) => setStartDate(e.target.value === autoStart ? '' : e.target.value)} />
                </Field>
                {startDate && <button type="button" className="btn-ghost" onClick={() => setStartDate('')}>Usar automática</button>}
              </div>
            )}
          </Card>

          {products.length > 0 && (
            <Card>
              <h2 className="mb-3 text-lg font-semibold">Productos</h2>
              {productLines.length > 0 && (
                <div className="mb-3 space-y-2">
                  {productLines.map((l) => {
                    const short = l.qty > l.product.stock
                    const setQty = (q: number) => setProductItems(productItems.map((x) => (x.productId === l.productId ? { ...x, qty: q } : x)))
                    return (
                      <div key={l.productId} className="flex flex-wrap items-center gap-3 rounded-xl border border-line p-3">
                        <div className="min-w-40 flex-1">
                          <p className="font-medium">{l.product.name}</p>
                          <p className={`text-xs ${short ? 'text-danger' : 'text-muted'}`}>
                            {formatMoney(l.product.sale_price)} c/u · stock {l.product.stock}{short ? ' · no alcanza: necesita autorización' : ''}
                          </p>
                        </div>
                        <div className="flex items-center gap-1">
                          <button type="button" className="btn-ghost size-11 p-0" aria-label="Menos" onClick={() => setQty(Math.max(1, l.qty - 1))}>−</button>
                          <span className="money w-10 text-center text-lg">{l.qty}</span>
                          <button type="button" className="btn-ghost size-11 p-0" aria-label="Más" onClick={() => setQty(Math.min(1000, l.qty + 1))}>+</button>
                        </div>
                        <p className="money min-w-20 text-right">{formatMoney(l.product.sale_price * l.qty)}</p>
                        <button type="button" className="btn-ghost size-11 p-0" aria-label="Quitar producto" onClick={() => setProductItems(productItems.filter((x) => x.productId !== l.productId))}>
                          <Icon name="x" className="size-4" />
                        </button>
                      </div>
                    )
                  })}
                </div>
              )}
              <input className="input" type="search" placeholder="Buscar producto para agregar" value={productQuery} onChange={(e) => setProductQuery(e.target.value)} />
              {productResults.length > 0 && (
                <ul className="mt-2 divide-y divide-line">
                  {productResults.map((p) => (
                    <li key={p.id}>
                      <button
                        type="button"
                        className="flex min-h-12 w-full items-center gap-3 rounded-lg px-2 text-left hover:bg-brand/10"
                        onClick={() => { setProductItems([...productItems, { productId: p.id, qty: 1 }]); setProductQuery('') }}
                      >
                        <span className="flex-1 font-medium">{p.name}</span>
                        <span className={`text-sm ${p.stock <= 0 ? 'text-danger' : 'text-muted'}`}>stock {p.stock}</span>
                        <span className="money">{formatMoney(p.sale_price)}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          )}

          {promos.length > 0 && (
            <Card>
              <h2 className="mb-3 text-lg font-semibold">Promoción</h2>
              <select className="input" value={promoId} onChange={(e) => setPromoId(e.target.value)}>
                <option value="">Sin promoción</option>
                {promos.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} · {promoDetail(p, p.plan_ids.length === 1 ? plans.find((x) => x.id === p.plan_ids[0])?.name : undefined)}
                    {promoLeft(p) != null ? ` · quedan ${promoLeft(p)} cupos` : ''}
                  </option>
                ))}
              </select>
              {!promoApplies && <p className="mt-2 text-sm text-danger">Esta promoción no aplica a los planes escogidos.</p>}
            </Card>
          )}

          <Card>
            <h2 className="mb-1 text-lg font-semibold">Descuento</h2>
            {!manager && <p className="mb-3 text-sm text-muted">Necesita autorización del dueño (PIN o aprobación a distancia).</p>}
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Valor del descuento">
                <input className="input" inputMode="numeric" value={discount} onChange={(e) => setDiscount(digits(e.target.value))} placeholder="0" />
              </Field>
              <Field label="Motivo">
                <input className="input" value={discountReason} onChange={(e) => setDiscountReason(e.target.value)} disabled={!discountN} />
              </Field>
            </div>
            {authId && <p className="mt-2 text-sm text-ok">Descuento autorizado por el dueño.</p>}
          </Card>
        </div>

        <div className="space-y-5">
          <Card className="lg:sticky lg:top-6">
            <h2 className="mb-3 text-lg font-semibold">Pago</h2>
            <dl className="space-y-1 text-sm">
              <div className="flex justify-between"><dt className="text-muted">Subtotal</dt><dd className="money">{formatMoney(subtotal)}</dd></div>
              {promoDiscount > 0 && <div className="flex justify-between"><dt className="text-muted">Promoción</dt><dd className="money">−{formatMoney(promoDiscount)}</dd></div>}
              {discountN > 0 && <div className="flex justify-between"><dt className="text-muted">Descuento</dt><dd className="money">−{formatMoney(discountN)}</dd></div>}
              <div className="flex justify-between text-xl font-bold"><dt>Total</dt><dd className="money text-accent">{formatMoney(total)}</dd></div>
            </dl>

            <div className="mt-4 space-y-3">
              {payments.map((p, i) => (
                <div key={i} className="space-y-2">
                  <MethodPicker
                    methods={methods}
                    value={p.methodId}
                    onChange={(id) => { setPaymentsTouched(true); setPayments(payments.map((x, j) => (j === i ? { ...x, methodId: id } : x))) }}
                  />
                  <div className="flex gap-2">
                    <input
                      className="input money"
                      inputMode="numeric"
                      aria-label="Valor"
                      value={p.amount ? Number(p.amount).toLocaleString('es-CO') : ''}
                      placeholder="0"
                      onChange={(e) => { setPaymentsTouched(true); setPayments(payments.map((x, j) => (j === i ? { ...x, amount: digits(e.target.value) } : x))) }}
                    />
                    {payments.length > 1 && (
                      <button type="button" className="btn-ghost size-11 shrink-0 p-0" aria-label="Quitar pago" onClick={() => { setPaymentsTouched(true); setPayments(payments.filter((_, j) => j !== i)) }}>
                        <Icon name="x" className="size-4" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
              {methods.length > 1 && (
                <button
                  type="button"
                  className="text-sm text-accent"
                  onClick={() => {
                    setPaymentsTouched(true)
                    const other = methods.find((m) => !payments.some((p) => p.methodId === m.id)) ?? methods[0]
                    setPayments([...payments, { methodId: other.id, amount: balance > 0 ? String(balance) : '' }])
                  }}
                >
                  + Pagó una parte en otro medio
                </button>
              )}
            </div>

            <div className="mt-4 flex items-center justify-between border-t border-line pt-3">
              <span className="text-muted">{balance > 0 ? 'Queda pendiente' : balance < 0 ? 'Pagos de más' : 'Saldo'}</span>
              <span className={`money text-lg font-bold ${balance > 0 || balance < 0 ? 'text-danger' : 'text-ok'}`}>{formatMoney(Math.abs(balance))}</span>
            </div>
            {balance > 0 && <p className="mt-1 text-xs text-muted">El usuario puede entrenar con saldo pendiente. Quedará marcado en rojo.</p>}

            <div className="mt-4">
              <Field label="Nota (opcional)">
                <input className="input" value={notes} onChange={(e) => setNotes(e.target.value)} />
              </Field>
            </div>

            {error && <div className="mt-4"><Notice kind="error">{error}</Notice></div>}
            <button className="btn-primary mt-4 w-full text-lg" disabled={busy || !session || (needsMember && !member) || (items.length === 0 && productLines.length === 0) || balance < 0}>
              {busy ? 'Registrando…' : `Cobrar ${formatMoney(paid)}`}
            </button>
            {plans.length > 0 && items.some((it) => plans.find((p) => p.id === it.planId)?.duration_qty === 1 && plans.find((p) => p.id === it.planId)?.duration_unit === 'days') && (
              <p className="mt-2 text-xs text-muted">El plan Día vale solo hoy.</p>
            )}
            <p className="mt-2 text-xs text-muted">Los planes por meses vencen el mismo día del mes siguiente.</p>
          </Card>
        </div>
      </form>
      {authorizing === 'discount' && (
        <AuthorizeModal
          action="discount"
          payload={{ member_id: member?.id ?? null, amount: discountN }}
          summary={`Descuento de ${formatMoney(discountN)}${member ? ` a ${member.full_name}` : ''} (venta de ${formatMoney(subtotal)})`}
          reason={discountReason.trim()}
          onClose={() => setAuthorizing(null)}
          onApproved={(id) => {
            setAuthorizing(null)
            setAuthId(id)
            submit(undefined, { discount: id })
          }}
          onExecuted={() => setAuthorizing(null)}
        />
      )}
      {authorizing === 'stock' && (
        <AuthorizeModal
          action="negative_stock"
          payload={{ idempotency_key: key }}
          summary={`Vender sin stock suficiente: ${shortages.map((l) => `${l.product.name} (pide ${l.qty}, hay ${l.product.stock})`).join(', ')}`}
          onClose={() => setAuthorizing(null)}
          onApproved={(id) => {
            setAuthorizing(null)
            setStockAuthId(id)
            submit(undefined, { discount: authId ?? undefined, stock: id })
          }}
          onExecuted={() => setAuthorizing(null)}
        />
      )}
    </>
  )
}
