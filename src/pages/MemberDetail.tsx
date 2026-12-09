import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { Icon } from '../components/Icon'
import { Badge, Card, EmptyState, PageHeader, PendingBalance, Spinner } from '../components/ui'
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
}

const SOURCE_LABEL: Record<Membership['source'], string> = {
  sale: 'Cobro',
  initial_load: 'Carga inicial',
  courtesy: 'Cortesía',
}

export function MemberDetail() {
  const { id } = useParams()
  const [member, setMember] = useState<MemberOverview | null | undefined>(undefined)
  const [extra, setExtra] = useState<{ notes: string; custom_data: Record<string, unknown> } | null>(null)
  const [fields, setFields] = useState<CustomField[]>([])
  const [history, setHistory] = useState<Membership[]>([])

  useEffect(() => {
    if (!id) return
    Promise.all([
      supabase.from('member_overview').select('*').eq('id', id).maybeSingle(),
      supabase.from('members').select('notes, custom_data').eq('id', id).maybeSingle(),
      supabase.from('member_custom_fields').select('*').order('sort_order'),
      supabase.from('memberships').select('*').eq('member_id', id).order('start_date', { ascending: false }),
    ]).then(([o, m, f, h]) => {
      setMember(o.data ? ({ ...o.data, balance: Number(o.data.balance) } as MemberOverview) : null)
      setExtra(m.data as typeof extra)
      setFields((f.data ?? []) as CustomField[])
      setHistory((h.data ?? []) as Membership[])
    })
  }, [id])

  if (member === undefined) return <Spinner />
  if (member === null) return <EmptyState>Socio no encontrado.</EmptyState>

  const age = ageFrom(member.birth_date)
  const docLabel = DOCUMENT_TYPES.find((d) => d.value === member.document_type)?.value
  const customShown = fields.filter((f) => extra?.custom_data?.[f.key] !== undefined && extra?.custom_data?.[f.key] !== null && extra?.custom_data?.[f.key] !== '')

  return (
    <>
      <PageHeader
        title={member.full_name}
        subtitle={member.phone}
        actions={
          <Link to={`/socios/${member.id}/editar`} className="btn-ghost">
            <Icon name="edit" className="size-4" /> Editar datos
          </Link>
        }
      />

      <div className="grid gap-4 sm:grid-cols-3">
        <Card>
          <p className="text-sm text-muted">Estado</p>
          <div className="mt-2"><Badge tone={STATUS_TONE[member.status]}>{STATUS_LABEL[member.status]}</Badge></div>
          {member.current_plan && <p className="mt-2 text-sm">{member.current_plan}</p>}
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
              <a className="text-cyan" href={`tel:${member.phone}`}>{member.phone}</a>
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
                <dd>{member.guardian_name} {member.guardian_phone && <a className="text-cyan" href={`tel:${member.guardian_phone}`}>{member.guardian_phone}</a>}</dd>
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
                      <Badge tone={h.source === 'sale' ? 'violet' : 'cyan'}>{SOURCE_LABEL[h.source]}</Badge>
                      {h.status === 'voided' && <Badge tone="danger">Anulada</Badge>}
                    </div>
                  </div>
                  <p className="text-sm text-muted">
                    {formatDate(h.start_date)} → vence {formatDate(h.due_date)}
                  </p>
                  {h.void_reason && <p className="text-sm text-danger">Motivo: {h.void_reason}</p>}
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </>
  )
}

function formatCustom(f: CustomField, v: unknown): string {
  if (f.field_type === 'boolean') return v ? 'Sí' : 'No'
  if (f.field_type === 'date') return formatDate(String(v))
  return String(v)
}
