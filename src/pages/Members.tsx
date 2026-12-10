import { useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Icon } from '../components/Icon'
import { Badge, Card, EmptyState, PageHeader, PendingBalance, Spinner } from '../components/ui'
import { formatDate } from '../lib/format'
import { normalizeSearch, STATUS_LABEL, STATUS_TONE, type MemberOverview, type MemberStatus } from '../lib/members'
import { supabase } from '../lib/supabase'

const FILTERS: { id: 'all' | MemberStatus | 'pending'; label: string }[] = [
  { id: 'all', label: 'Todos' },
  { id: 'active', label: 'Activos' },
  { id: 'expired', label: 'Vencidos' },
  { id: 'none', label: 'Sin membresía' },
  { id: 'pending', label: 'Con saldo' },
]

export function Members() {
  const [members, setMembers] = useState<MemberOverview[] | null>(null)
  const [query, setQuery] = useState('')
  const [params] = useSearchParams()
  const [filter, setFilter] = useState<(typeof FILTERS)[number]['id']>(params.get('filtro') === 'saldo' ? 'pending' : 'all')

  useEffect(() => {
    supabase
      .from('member_overview')
      .select('*')
      .order('full_name')
      .then(({ data }) => setMembers((data ?? []).map((m) => ({ ...m, balance: Number(m.balance) })) as MemberOverview[]))
  }, [])

  const shown = useMemo(() => {
    if (!members) return []
    const q = normalizeSearch(query)
    const digits = query.replace(/\D/g, '')
    return members.filter((m) => {
      if (filter === 'pending' ? m.balance <= 0 : filter !== 'all' && m.status !== filter) return false
      if (!q) return true
      const hay = normalizeSearch(`${m.full_name} ${m.document_number ?? ''} ${m.guardian_name ?? ''}`)
      return q.split(/\s+/).every((w) => hay.includes(w)) || (digits.length >= 3 && m.phone.includes(digits))
    })
  }, [members, query, filter])

  return (
    <>
      <PageHeader
        title="Usuarios"
        subtitle={members ? `${members.length} registrados` : undefined}
        actions={
          <Link to="/usuarios/nuevo" className="btn-primary">
            <Icon name="plus" /> Nuevo usuario
          </Link>
        }
      />
      <div className="mb-4 space-y-3">
        <input
          className="input text-lg"
          type="search"
          placeholder="Buscar por nombre, teléfono o documento"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          autoFocus
        />
        <div className="flex gap-2 overflow-x-auto pb-1">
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
      </div>
      <Card className="p-2 sm:p-3">
        {members === null ? (
          <Spinner />
        ) : shown.length === 0 ? (
          <EmptyState>{members.length === 0 ? 'Aún no hay usuarios registrados.' : 'No hay usuarios con ese criterio.'}</EmptyState>
        ) : (
          <ul className="divide-y divide-line">
            {shown.map((m) => (
              <li key={m.id}>
                <Link to={`/usuarios/${m.id}`} className="flex min-h-16 flex-wrap items-center gap-x-4 gap-y-1 rounded-xl px-3 py-3 transition hover:bg-violet/5">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold">{m.full_name}</p>
                    <p className="text-sm text-muted">
                      {m.phone}
                      {m.current_plan || m.last_plan ? ` · ${m.current_plan ?? m.last_plan}` : ''}
                    </p>
                  </div>
                  <PendingBalance amount={m.balance} />
                  {m.starts_on && <Badge tone="cyan">Empieza {formatDate(m.starts_on)}</Badge>}
                  {m.entries_left != null && <Badge tone="violet">{m.entries_left} entradas</Badge>}
                  {m.due_date && (
                    <span className={`text-sm ${m.status === 'expired' ? 'text-danger' : 'text-muted'}`}>
                      {m.status === 'expired' ? 'Venció' : 'Vence'} {formatDate(m.due_date)}
                    </span>
                  )}
                  <Badge tone={STATUS_TONE[m.status]}>{STATUS_LABEL[m.status]}</Badge>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  )
}
