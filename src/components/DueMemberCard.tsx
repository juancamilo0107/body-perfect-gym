import { Link } from 'react-router-dom'
import { formatDate } from '../lib/format'
import type { MemberOverview } from '../lib/members'
import { Icon } from './Icon'
import { Badge, PendingBalance } from './ui'

/** Tarjeta de usuario próximo a vencer, con Renovar y WhatsApp. */
export function DueMemberCard({
  member,
  reminded,
  onWhatsApp,
}: {
  member: MemberOverview
  reminded: boolean
  onWhatsApp: () => void
}) {
  const d = member.days_left ?? 0
  const when = d < 0 ? `Venció hace ${-d} ${d === -1 ? 'día' : 'días'}` : d === 0 ? 'Vence hoy' : `Vence en ${d} ${d === 1 ? 'día' : 'días'}`
  return (
    <div className="rounded-xl border border-line bg-bg/50 p-3">
      <div className="flex items-start gap-2">
        <Link to={`/usuarios/${member.id}`} className="min-w-0 flex-1">
          <p className="truncate font-semibold hover:text-accent">{member.full_name}</p>
          <p className="truncate text-sm text-muted">{member.last_plan}</p>
        </Link>
        {d === 0 && <span className="due-pulse mt-1.5 size-2.5 shrink-0 rounded-full bg-danger" aria-hidden="true" />}
      </div>
      <p className={`mt-1 text-sm ${d <= 0 ? 'text-danger' : 'text-warn'}`}>
        {when} · {formatDate(member.due_date)}
      </p>
      <div className="mt-1 flex flex-wrap gap-1.5">
        <PendingBalance amount={member.balance} />
        {reminded && <Badge tone="accent">Recordatorio preparado</Badge>}
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <Link to={`/vender?usuario=${member.id}${member.last_plan_id ? `&plan=${member.last_plan_id}` : ''}`} className="btn-primary min-w-28 flex-1 px-2">
          <Icon name="cart" className="size-4" /> Renovar
        </Link>
        <button type="button" className="btn min-w-28 flex-1 border border-wa/50 bg-wa/10 px-2 text-wa" onClick={onWhatsApp}>
          <Icon name="whatsapp" className="size-4" /> WhatsApp
        </button>
      </div>
    </div>
  )
}
