import { useEffect, useState, type FormEvent } from 'react'
import { useAuth } from '../auth/AuthContext'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { Icon } from '../components/Icon'
import { FREEZE_REASONS, FreezeModal } from '../components/FreezeModal'
import { PaidPlanModal } from '../components/PaidPlanModal'
import { ChangePlanModal } from '../components/ChangePlanModal'
import { PaymentModal, VoidModal } from '../components/PaymentModal'
import { useSettings } from '../lib/settings'
import { Badge, Card, EmptyState, Field, Modal, Notice, PageHeader, PendingBalance, Spinner } from '../components/ui'
import { newKey, todayBogota } from '../lib/dates'
import { isManager } from '../lib/roles'
import { rpcMessage } from '../lib/sales'
import { formatDate, formatMoney } from '../lib/format'
import { ageFrom, DOCUMENT_TYPES, STATUS_LABEL, STATUS_TONE, type CustomField, type MemberOverview } from '../lib/members'
import { supabase } from '../lib/supabase'

interface Membership {
  id: string
  plan_name: string
  plan_price: number
  start_date: string
  due_date: string
  source: 'sale' | 'initial_load' | 'courtesy'
  status: 'active' | 'voided'
  void_reason: string | null
  created_at: string
  duration_unit: 'months' | 'days'
  entries_total: number | null
}

interface TicketUse {
  id: string
  used_at: string
  used_date: string
  status: 'active' | 'voided'
  void_reason: string | null
}

interface GuestPass {
  id: string
  guest_name: string
  guest_phone: string
  used_on: string
  month: string
  status: 'active' | 'voided'
  void_reason: string | null
}

interface SaleSummary {
  id: string
  receipt_number: number
  created_at: string
  total: number
  status: 'active' | 'voided'
  items: string
  balance: number
}

const SOURCE_LABEL: Record<Membership['source'], string> = {
  sale: 'Cobro',
  initial_load: 'Carga inicial',
  courtesy: 'Cortesía',
}

export function MemberDetail() {
  const { id } = useParams()
  const { profile } = useAuth()
  const manager = isManager(profile?.role)
  const [tickets, setTickets] = useState<TicketUse[]>([])
  const [guests, setGuests] = useState<GuestPass[]>([])
  const [guestOpen, setGuestOpen] = useState(false)
  const [paidOpen, setPaidOpen] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const navigate = useNavigate()
  const { settings } = useSettings()
  const [voiding, setVoiding] = useState<{ kind: 'ticket' | 'guest'; id: string; label: string } | null>(null)
  const [ticketBusy, setTicketBusy] = useState(false)
  const [err, setErr] = useState('')
  const [member, setMember] = useState<MemberOverview | null | undefined>(undefined)
  const [extra, setExtra] = useState<{ notes: string; custom_data: Record<string, unknown> } | null>(null)
  const [fields, setFields] = useState<CustomField[]>([])
  const [history, setHistory] = useState<Membership[]>([])
  const [changing, setChanging] = useState<Membership | null>(null)
  const [sales, setSales] = useState<SaleSummary[]>([])
  const [paying, setPaying] = useState<SaleSummary | null>(null)
  const [reload, setReload] = useState(0)
  const [freezes, setFreezes] = useState<{ id: string; start_date: string; end_date: string; days: number; reason_type: keyof typeof FREEZE_REASONS; notes: string }[]>([])
  const [freezing, setFreezing] = useState(false)
  const [msg, setMsg] = useState('')

  useEffect(() => {
    if (!id) return
    Promise.all([
      supabase.from('member_overview').select('*').eq('id', id).maybeSingle(),
      supabase.from('members').select('notes, custom_data').eq('id', id).maybeSingle(),
      supabase.from('member_custom_fields').select('*').order('sort_order'),
      supabase.from('memberships').select('*').eq('member_id', id).order('start_date', { ascending: false }),
      supabase
        .from('sales')
        .select('id, receipt_number, created_at, sale_date, total, status, sale_items(description, quantity)')
        .eq('member_id', id)
        .order('created_at', { ascending: false }),
      supabase.from('sale_balances').select('sale_id, balance').eq('member_id', id),
      supabase.from('member_freezes').select('*').eq('member_id', id).order('start_date', { ascending: false }),
      supabase.from('ticket_uses').select('id, used_at, used_date, status, void_reason').eq('member_id', id).order('used_at', { ascending: false }).limit(60),
      supabase.from('guest_passes').select('*').eq('member_id', id).order('created_at', { ascending: false }),
    ]).then(([o, m, f, h, s, sb, fz, tu, gp]) => {
      setTickets((tu.data ?? []) as TicketUse[])
      setGuests((gp.data ?? []) as GuestPass[])
      setFreezes((fz.data ?? []) as typeof freezes)
      const balances = new Map((sb.data ?? []).map((x) => [x.sale_id, Number(x.balance)]))
      setSales(
        (s.data ?? []).map((x) => {
          return {
            id: x.id,
            receipt_number: x.receipt_number,
            created_at: x.sale_date,
            total: Number(x.total),
            status: x.status,
            items: (x.sale_items ?? []).map((i: { description: string; quantity: number }) => (i.quantity > 1 ? `${i.description} ×${i.quantity}` : i.description)).join(', '),
            balance: balances.get(x.id) ?? 0,
          }
        }),
      )
      setMember(o.data ? ({ ...o.data, balance: Number(o.data.balance) } as MemberOverview) : null)
      setExtra(m.data as typeof extra)
      setFields((f.data ?? []) as CustomField[])
      setHistory((h.data ?? []) as Membership[])
    })
  }, [id, reload])

  if (member === undefined) return <Spinner />
  if (member === null) return <EmptyState>Usuario no encontrado.</EmptyState>

  const age = ageFrom(member.birth_date)
  const docLabel = DOCUMENT_TYPES.find((d) => d.value === member.document_type)?.value
  const today = todayBogota()
  const monthStart = `${today.slice(0, 7)}-01`
  const hasMonthly = history.some((h) => h.status === 'active' && h.entries_total === null && h.duration_unit === 'months' && h.start_date <= today && today < h.due_date)
  const guestUsed = guests.find((g) => g.status === 'active' && g.month === monthStart)
  const usedToday = tickets.some((t) => t.status === 'active' && t.used_date === today)
  const refresh = () => setReload((r) => r + 1)

  async function registerEntry() {
    setErr('')
    setMsg('')
    setTicketBusy(true)
    const { data, error } = await supabase.rpc('use_ticket', { p_member_id: member!.id, p_idempotency_key: newKey() })
    setTicketBusy(false)
    if (error) return setErr(rpcMessage(error))
    const left = Number(data?.entries_left ?? 0)
    setMsg(`Entrada registrada. ${left === 0 ? 'Era la última entrada.' : `Le ${left === 1 ? 'queda 1 entrada' : `quedan ${left} entradas`}.`}`)
    refresh()
  }

  const customShown = fields.filter((f) => extra?.custom_data?.[f.key] !== undefined && extra?.custom_data?.[f.key] !== null && extra?.custom_data?.[f.key] !== '')

  return (
    <>
      <PageHeader
        title={member.full_name}
        subtitle={member.phone}
        actions={
          <>
            {(member.status === 'active' || member.status === 'frozen') && (
              <button type="button" className="btn-ghost" onClick={() => setFreezing(true)}>Congelar</button>
            )}
            {manager && (
              <button type="button" className="btn-danger" onClick={() => setDeleting(true)}>
                <Icon name="trash" className="size-4" /> Eliminar
              </button>
            )}
            <Link to={`/usuarios/${member.id}/editar`} className="btn-ghost">
              <Icon name="edit" className="size-4" /> Editar datos
            </Link>
            {manager && settings?.initial_load_enabled && member.status !== 'active' && (
              <button type="button" className="btn-ghost" onClick={() => setPaidOpen(true)}>Cargar plan pagado</button>
            )}
            {hasMonthly && !guestUsed && (
              <button type="button" className="btn-ghost" onClick={() => setGuestOpen(true)}>Amigo gratis</button>
            )}
            {(member.entries_left ?? 0) > 0 && (
              <button type="button" className="btn-primary" disabled={ticketBusy || usedToday} onClick={registerEntry}>
                <Icon name="check" className="size-4" /> {usedToday ? 'Ya entró hoy' : ticketBusy ? 'Registrando…' : 'Registrar entrada'}
              </button>
            )}
            <Link to={`/vender?usuario=${member.id}${member.last_plan_id ? `&plan=${member.last_plan_id}` : ''}`} className="btn-primary">
              <Icon name="cart" className="size-4" /> {member.status === 'none' ? 'Cobrar plan' : 'Cobrar'}
            </Link>
          </>
        }
      />

      {msg && <div className="mb-4"><Notice kind="ok">{msg}</Notice></div>}
      {err && <div className="mb-4"><Notice kind="error">{err}</Notice></div>}
      <div className="grid gap-4 sm:grid-cols-3">
        <Card>
          <p className="text-sm text-muted">Estado</p>
          <div className="mt-2"><Badge tone={STATUS_TONE[member.status]}>{STATUS_LABEL[member.status]}</Badge></div>
          {member.current_plan && <p className="mt-2 text-sm">{member.current_plan}</p>}
          {member.frozen_until && <p className="mt-1 text-sm text-accent">Congelado hasta el {formatDate(member.frozen_until)}</p>}
          {member.starts_on && <p className="mt-1 text-sm text-accent">Pagó por adelantado: arranca el {formatDate(member.starts_on)}</p>}
          {member.entries_left !== null && member.entries_left !== undefined && (
            <p className="mt-1 text-sm">Tiquetera: <span className="font-bold text-accent">{member.entries_left}</span> {member.entries_left === 1 ? 'entrada' : 'entradas'} disponibles</p>
          )}
          {hasMonthly && <p className="mt-1 text-xs text-muted">Amigo gratis de este mes: {guestUsed ? `usado (${guestUsed.guest_name})` : 'disponible'}</p>}
        </Card>
        <Card>
          <p className="text-sm text-muted">{member.status === 'expired' ? 'Venció' : 'Vence'}</p>
          <p className={`money mt-1 text-2xl font-bold ${member.status === 'expired' ? 'text-danger' : ''}`}>{formatDate(member.due_date)}</p>
          {member.days_left !== null && member.status === 'active' && (
            <p className="text-sm text-muted">{member.days_left === 0 ? 'Hoy' : `En ${member.days_left} ${member.days_left === 1 ? 'día' : 'días'}`}</p>
          )}
        </Card>
        <Card>
          <p className="text-sm text-muted">Saldo pendiente</p>
          {member.balance > 0 ? (
            <p className="money mt-1 text-2xl font-bold text-danger">{formatMoney(member.balance)}</p>
          ) : (
            <p className="money mt-1 text-2xl font-bold text-ok">Al día</p>
          )}
          <PendingBalance amount={member.balance} className="mt-2" />
        </Card>
      </div>

      <div className="mt-5 grid gap-5 lg:grid-cols-2">
        <Card>
          <h2 className="mb-3 text-lg font-semibold">Datos</h2>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
            <dt className="text-muted">Teléfono</dt>
            <dd>
              <a className="text-accent" href={`tel:${member.phone}`}>{member.phone}</a>
            </dd>
            {member.document_number && (
              <>
                <dt className="text-muted">Documento</dt>
                <dd>{docLabel} {member.document_number}</dd>
              </>
            )}
            {member.birth_date && (
              <>
                <dt className="text-muted">Nacimiento</dt>
                <dd>
                  {formatDate(member.birth_date)} {age !== null && `(${age} años)`} {age !== null && age < 18 && <Badge tone="warn">Menor de edad</Badge>}
                </dd>
              </>
            )}
            {(member.guardian_name || member.guardian_phone) && (
              <>
                <dt className="text-muted">Acudiente</dt>
                <dd>{member.guardian_name} {member.guardian_phone && <a className="text-accent" href={`tel:${member.guardian_phone}`}>{member.guardian_phone}</a>}</dd>
              </>
            )}
            {customShown.map((f) => (
              <div key={f.id} className="contents">
                <dt className="text-muted">{f.label}</dt>
                <dd>{formatCustom(f, extra!.custom_data[f.key])}</dd>
              </div>
            ))}
          </dl>
          {extra?.notes && <p className="mt-4 rounded-xl border border-line p-3 text-sm whitespace-pre-wrap">{extra.notes}</p>}
        </Card>

        <Card className="lg:col-span-2">
          <h2 className="mb-3 text-lg font-semibold">Cobros</h2>
          {sales.length === 0 ? (
            <EmptyState>Sin cobros todavía.</EmptyState>
          ) : (
            <ul className="divide-y divide-line">
              {sales.map((s) => (
                <li key={s.id} className={`flex flex-wrap items-center gap-3 py-3 ${s.status === 'voided' ? 'opacity-60' : ''}`}>
                  <Link to={`/ventas/${s.id}`} className="min-w-0 flex-1 hover:text-accent">
                    <p className={`font-semibold ${s.status === 'voided' ? 'line-through' : ''}`}>{s.items}</p>
                    <p className="text-sm text-muted">N.° {s.receipt_number} · {formatDate(s.created_at)}</p>
                  </Link>
                  <span className="money">{formatMoney(s.total)}</span>
                  {s.status === 'voided' && <Badge tone="danger">Anulada</Badge>}
                  <PendingBalance amount={s.balance} />
                  {s.balance > 0 && (
                    <button type="button" className="btn-primary" onClick={() => setPaying(s)}>Abonar</button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card>
          <h2 className="mb-3 text-lg font-semibold">Historial de membresías</h2>
          {history.length === 0 ? (
            <EmptyState>Sin membresías todavía.</EmptyState>
          ) : (
            <ul className="divide-y divide-line">
              {history.map((h) => (
                <li key={h.id} className={`py-3 ${h.status === 'voided' ? 'opacity-60' : ''}`}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className={`font-semibold ${h.status === 'voided' ? 'line-through' : ''}`}>{h.plan_name}</p>
                    <div className="flex gap-2">
                      <Badge tone={h.source === 'sale' ? 'brand' : 'accent'}>{SOURCE_LABEL[h.source]}</Badge>
                      {h.status === 'voided' && <Badge tone="danger">Anulada</Badge>}
                    </div>
                  </div>
                  {manager && h.status === 'active' && (
                    <button type="button" className="mt-1 text-sm font-semibold text-accent" onClick={() => setChanging(h)}>Cambiar plan</button>
                  )}
                  <p className="text-sm text-muted">
                    {formatDate(h.start_date)} → vence {formatDate(h.due_date)}
                  </p>
                  {h.void_reason && <p className="text-sm text-danger">Motivo: {h.void_reason}</p>}
                </li>
              ))}
            </ul>
          )}
        </Card>

        {tickets.length > 0 && (
          <Card>
            <h2 className="mb-3 text-lg font-semibold">Entradas de tiquetera</h2>
            <ul className="divide-y divide-line">
              {tickets.map((t) => (
                <li key={t.id} className={`flex items-center gap-3 py-2 ${t.status === 'voided' ? 'opacity-60' : ''}`}>
                  <span className={`flex-1 ${t.status === 'voided' ? 'line-through' : ''}`}>{formatDate(t.used_date)}</span>
                  {t.status === 'voided' && <Badge tone="danger">Anulada</Badge>}
                  {manager && t.status === 'active' && (
                    <button type="button" className="text-sm text-danger" onClick={() => setVoiding({ kind: 'ticket', id: t.id, label: `la entrada del ${formatDate(t.used_date)}` })}>Anular</button>
                  )}
                </li>
              ))}
            </ul>
          </Card>
        )}

        {guests.length > 0 && (
          <Card>
            <h2 className="mb-3 text-lg font-semibold">Amigos gratis</h2>
            <ul className="divide-y divide-line">
              {guests.map((g) => (
                <li key={g.id} className={`flex flex-wrap items-center gap-3 py-2 ${g.status === 'voided' ? 'opacity-60' : ''}`}>
                  <div className="min-w-0 flex-1">
                    <p className={`font-semibold ${g.status === 'voided' ? 'line-through' : ''}`}>{g.guest_name}</p>
                    <p className="text-sm text-muted"><a className="text-accent" href={`tel:${g.guest_phone}`}>{g.guest_phone}</a> · {formatDate(g.used_on)}</p>
                  </div>
                  {g.status === 'voided' && <Badge tone="danger">Anulado</Badge>}
                  {manager && g.status === 'active' && (
                    <button type="button" className="text-sm text-danger" onClick={() => setVoiding({ kind: 'guest', id: g.id, label: `el pase de ${g.guest_name}` })}>Anular</button>
                  )}
                </li>
              ))}
            </ul>
          </Card>
        )}

        {freezes.length > 0 && (
          <Card>
            <h2 className="mb-3 text-lg font-semibold">Congelamientos</h2>
            <ul className="divide-y divide-line">
              {freezes.map((f) => (
                <li key={f.id} className="py-3">
                  <p className="font-semibold">{f.days} días · {FREEZE_REASONS[f.reason_type]}</p>
                  <p className="text-sm text-muted">{formatDate(f.start_date)} → {formatDate(f.end_date)}{f.notes && ` · ${f.notes}`}</p>
                </li>
              ))}
            </ul>
          </Card>
        )}
      </div>
      {freezing && (
        <FreezeModal
          member={member}
          onClose={() => setFreezing(false)}
          onDone={(text) => {
            setFreezing(false)
            setMsg(text)
            setReload((r) => r + 1)
          }}
        />
      )}
      {deleting && (
        <DeleteMemberModal
          memberId={member.id}
          name={member.full_name}
          onClose={() => setDeleting(false)}
          onDone={() => navigate('/usuarios', { replace: true })}
        />
      )}
      {changing && (
        <ChangePlanModal
          membership={changing}
          onClose={() => setChanging(null)}
          onDone={() => {
            setChanging(null)
            setMsg('Plan cambiado.')
            refresh()
          }}
        />
      )}
      {paidOpen && (
        <PaidPlanModal
          memberId={member.id}
          onClose={() => setPaidOpen(false)}
          onDone={() => {
            setPaidOpen(false)
            setMsg('Plan cargado.')
            refresh()
          }}
        />
      )}
      {guestOpen && (
        <GuestModal
          memberId={member.id}
          onClose={() => setGuestOpen(false)}
          onDone={(name) => {
            setGuestOpen(false)
            setMsg(`Amigo gratis registrado: ${name}.`)
            refresh()
          }}
        />
      )}
      {voiding && (
        <VoidModal
          title="Anular"
          warning={`Se anula ${voiding.label}. Queda registrado quién lo anuló y por qué.`}
          onClose={() => setVoiding(null)}
          onConfirm={async (reason) => {
            const { error } = voiding.kind === 'ticket'
              ? await supabase.rpc('void_ticket_use', { p_id: voiding.id, p_reason: reason })
              : await supabase.rpc('void_guest_pass', { p_id: voiding.id, p_reason: reason })
            if (error) return rpcMessage(error)
            setVoiding(null)
            refresh()
            return null
          }}
        />
      )}
      {paying && (
        <PaymentModal
          saleId={paying.id}
          balance={paying.balance}
          onClose={() => setPaying(null)}
          onDone={() => {
            setPaying(null)
            setReload((r) => r + 1)
          }}
        />
      )}
    </>
  )
}

function formatCustom(f: CustomField, v: unknown): string {
  if (f.field_type === 'boolean') return v ? 'Sí' : 'No'
  if (f.field_type === 'date') return formatDate(String(v))
  return String(v)
}

function GuestModal({ memberId, onClose, onDone }: { memberId: string; onClose: () => void; onDone: (name: string) => void }) {
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError('')
    if (name.trim().length < 2) return setError('Escribe el nombre del amigo.')
    if (!/^[0-9]{7,15}$/.test(phone)) return setError('Escribe un teléfono válido (solo números).')
    setBusy(true)
    const { error: err } = await supabase.rpc('register_guest', { p_member_id: memberId, p_guest_name: name.trim(), p_guest_phone: phone })
    setBusy(false)
    if (err) return setError(rpcMessage(err))
    onDone(name.trim())
  }

  return (
    <Modal title="Amigo gratis del mes" open onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <p className="text-sm text-muted">Una vez al mes, solo con plan mensual vigente. Queda guardado el contacto del amigo.</p>
        <Field label="Nombre del amigo"><input className="input" value={name} onChange={(e) => setName(e.target.value)} autoFocus /></Field>
        <Field label="Teléfono del amigo"><input className="input" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value.replace(/\D/g, ''))} /></Field>
        {error && <Notice kind="error">{error}</Notice>}
        <button className="btn-primary w-full" disabled={busy}>{busy ? 'Guardando…' : 'Registrar amigo'}</button>
      </form>
    </Modal>
  )
}

function DeleteMemberModal({ memberId, name, onClose, onDone }: { memberId: string; name: string; onClose: () => void; onDone: () => void }) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function remove() {
    setBusy(true)
    setError('')
    const { error: err } = await supabase.rpc('delete_member', { p_member_id: memberId })
    setBusy(false)
    if (err) return setError(rpcMessage(err))
    onDone()
  }

  return (
    <Modal title="Eliminar usuario" open onClose={onClose}>
      <div className="space-y-4">
        <p>¿Eliminar a <strong>{name}</strong>? Esto no se puede deshacer.</p>
        <p className="text-sm text-muted">Solo se puede eliminar si fue creado por error: sin cobros activos, congelaciones ni amigos registrados. Los cobros anulados se guardan en el historial con su nombre. El plan cargado como "ya pagado" se borra con él.</p>
        {error && <Notice kind="error">{error}</Notice>}
        <div className="flex gap-3">
          <button type="button" className="btn-danger flex-1" disabled={busy} onClick={remove}>{busy ? 'Eliminando…' : 'Sí, eliminar'}</button>
          <button type="button" className="btn-ghost flex-1" onClick={onClose}>Cancelar</button>
        </div>
      </div>
    </Modal>
  )
}
