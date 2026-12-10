import { useMemo, useState } from 'react'
import { DueMemberCard } from '../components/DueMemberCard'
import { Card, EmptyState, Field, PageHeader, Spinner } from '../components/ui'
import { addDays, todayBogota } from '../lib/dates'
import { normalizeSearch, type MemberOverview } from '../lib/members'
import { useSettings } from '../lib/settings'
import { useDueData } from '../lib/useDueData'
import { fillTemplate, openReminder } from '../lib/whatsapp'

const FILTERS = [
  { id: 'today', label: 'Hoy' },
  { id: 'next3', label: 'Próximos 3 días' },
  { id: 'next7', label: 'Próximos 7 días' },
  { id: 'month', label: 'Este mes' },
  { id: 'expired', label: 'Vencidos' },
  { id: 'range', label: 'Rango de fechas' },
] as const
type FilterId = (typeof FILTERS)[number]['id']

export function Expirations() {
  const { settings } = useSettings()
  const { data, reload } = useDueData()
  const [filter, setFilter] = useState<FilterId>('next3')
  const today = todayBogota()
  const [from, setFrom] = useState(today)
  const [to, setTo] = useState(addDays(today, 7))
  const [query, setQuery] = useState('')
  const [onlyPending, setOnlyPending] = useState(false)
  const [hideReminded, setHideReminded] = useState(false)

  const shown = useMemo(() => {
    if (!data) return []
    const monthEnd = `${today.slice(0, 8)}31`
    const q = normalizeSearch(query)
    return data.members
      .filter((m) => !m.last_plan_is_day && m.due_date)
      .filter((m) => {
        const due = m.due_date!
        switch (filter) {
          case 'today': return due === today
          case 'next3': return due >= today && due <= addDays(today, 3)
          case 'next7': return due >= today && due <= addDays(today, 7)
          case 'month': return due >= `${today.slice(0, 8)}01` && due <= monthEnd
          case 'expired': return due < today
          case 'range': return due >= from && due <= to
        }
      })
      .filter((m) => !onlyPending || m.balance > 0)
      .filter((m) => !hideReminded || !data.reminded.has(`${m.id}|${m.due_date}`))
      .filter((m) => !q || normalizeSearch(m.full_name).includes(q) || m.phone.includes(q))
      .sort((a, b) => (filter === 'expired' ? (b.due_date! < a.due_date! ? -1 : 1) : a.due_date! < b.due_date! ? -1 : 1))
  }, [data, filter, from, to, query, onlyPending, hideReminded, today])

  async function whatsapp(m: MemberOverview) {
    if (!data || !settings) return
    await openReminder(m, fillTemplate(settings.whatsapp_template, m, data.plans, data.methods))
    reload()
  }

  return (
    <>
      <PageHeader title="Vencimientos" subtitle="El botón de WhatsApp abre el mensaje listo; tú lo envías. Queda registrado como preparado." />
      <div className="mb-4 flex gap-2 overflow-x-auto pb-1">
        {FILTERS.map((f) => (
          <button
            key={f.id}
            type="button"
            onClick={() => setFilter(f.id)}
            className={`btn shrink-0 border ${filter === f.id ? 'border-violet/70 bg-violet/15 text-ink' : 'border-line bg-card/60 text-muted'}`}
          >
            {f.label}
          </button>
        ))}
      </div>
      <Card className="mb-4">
        <div className="flex flex-wrap items-end gap-4">
          {filter === 'range' && (
            <>
              <Field label="Desde"><input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
              <Field label="Hasta"><input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
            </>
          )}
          <div className="min-w-56 flex-1">
            <Field label="Buscar"><input className="input" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Nombre o teléfono" /></Field>
          </div>
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" className="size-5 accent-[#7C5CFF]" checked={onlyPending} onChange={(e) => setOnlyPending(e.target.checked)} />
            Solo con saldo pendiente
          </label>
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" className="size-5 accent-[#7C5CFF]" checked={hideReminded} onChange={(e) => setHideReminded(e.target.checked)} />
            Ocultar ya recordados
          </label>
        </div>
      </Card>
      {!data ? (
        <Spinner />
      ) : shown.length === 0 ? (
        <Card><EmptyState>No hay usuarios en este filtro.</EmptyState></Card>
      ) : (
        <>
          <p className="mb-3 text-sm text-muted">{shown.length} {shown.length === 1 ? 'usuario' : 'usuarios'}</p>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {shown.map((m) => (
              <DueMemberCard key={m.id} member={m} reminded={data.reminded.has(`${m.id}|${m.due_date}`)} onWhatsApp={() => whatsapp(m)} />
            ))}
          </div>
        </>
      )}
    </>
  )
}
