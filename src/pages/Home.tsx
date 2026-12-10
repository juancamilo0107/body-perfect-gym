import { useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../auth/AuthContext'
import { GoalRing, Sparkline } from '../components/charts'
import { DueMemberCard } from '../components/DueMemberCard'
import { CountUp, Skeleton, SkeletonCard } from '../components/fx'
import { Card, EmptyState } from '../components/ui'
import { formatMoney } from '../lib/format'
import type { MemberOverview } from '../lib/members'
import { fetchLowStock, type Product } from '../lib/products'
import { useSettings } from '../lib/settings'
import { supabase } from '../lib/supabase'
import { useDueData } from '../lib/useDueData'
import { fillTemplate, openReminder } from '../lib/whatsapp'

interface Stats {
  active_members: number
  active_goal: number
  income_goal: number | null
  due_today: number
  due_trend: number[]
  pending_total: number
  pending_members: number
  pending_trend: number[]
  income_month: number | null
  income_trend: number[] | null
}

interface RecentSale {
  id: string
  receipt_number: number
  created_at: string
  total: number
  status: string
  members: { full_name: string } | null
}

function todayInBogota() {
  return new Intl.DateTimeFormat('es-CO', { timeZone: 'America/Bogota', weekday: 'long', day: 'numeric', month: 'long' }).format(new Date())
}

function timeOf(ts: string) {
  return new Intl.DateTimeFormat('es-CO', { timeZone: 'America/Bogota', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(ts))
}

export function Home() {
  const { profile } = useAuth()
  const { settings } = useSettings()
  const { data, reload } = useDueData()
  const [stats, setStats] = useState<Stats | null>(null)
  const [recent, setRecent] = useState<RecentSale[] | null>(null)
  const [lowStock, setLowStock] = useState<Product[]>([])
  const [reviewShifts, setReviewShifts] = useState(0)
  const manager = profile?.role === 'owner' || profile?.role === 'admin'
  const isTrainer = profile?.role === 'trainer'

  useEffect(() => {
    supabase.rpc('dashboard_stats').then(({ data }) => setStats(data as Stats))
    fetchLowStock().then(setLowStock)
    if (manager) supabase.from('trainer_shift_view').select('id', { count: 'exact', head: true }).eq('needs_review', true).then(({ count }) => setReviewShifts(count ?? 0))
    if (!isTrainer) {
      supabase
        .from('sales')
        .select('id, receipt_number, created_at, total, status, members(full_name)')
        .order('created_at', { ascending: false })
        .limit(6)
        .then(({ data }) => setRecent((data ?? []) as unknown as RecentSale[]))
    }
  }, [isTrainer, manager])

  const days = [...new Set(settings?.reminder_days ?? [3, 2, 0])].sort((a, b) => a - b)
  const candidates = (data?.members ?? []).filter((m) => !m.last_plan_is_day && m.days_left !== null)
  const columns = days.map((d) => ({
    title: d === 0 ? 'Hoy' : d === 1 ? 'Mañana' : `En ${d} días`,
    members: candidates.filter((m) => m.days_left === d),
  }))
  const expired = candidates
    .filter((m) => (m.days_left ?? 0) < 0 && (m.days_left ?? 0) >= -30)
    .sort((a, b) => (b.days_left ?? 0) - (a.days_left ?? 0))

  async function whatsapp(m: MemberOverview) {
    if (!data || !settings) return
    await openReminder(m, fillTemplate(settings.whatsapp_template, m, data.plans, data.methods))
    reload()
  }

  return (
    <>
      <div className="mb-6">
        <p className="text-sm text-muted first-letter:uppercase">{todayInBogota()}</p>
        <h1 className="text-3xl font-bold">Hola, {profile?.full_name.split(' ')[0]}</h1>
      </div>

      {lowStock.length > 0 && (
        <Link to="/productos" className="mb-6 flex flex-wrap items-center gap-3 rounded-2xl border border-danger/50 bg-danger/10 px-4 py-3 text-sm hover:bg-danger/15">
          <span className="font-semibold text-danger">Stock bajo</span>
          <span className="min-w-0 flex-1">{lowStock.map((p) => `${p.name} (${p.stock})`).join(' · ')}</span>
          <span className="text-cyan">Ver productos →</span>
        </Link>
      )}

      {reviewShifts > 0 && (
        <Link to="/entrenadores" className="mb-6 flex flex-wrap items-center gap-3 rounded-2xl border border-danger/50 bg-danger/10 px-4 py-3 text-sm hover:bg-danger/15">
          <span className="font-semibold text-danger">Turnos por revisar</span>
          <span className="min-w-0 flex-1">{reviewShifts} {reviewShifts === 1 ? 'turno de entrenador pasó' : 'turnos de entrenadores pasaron'} de 12 horas.</span>
          <span className="text-cyan">Revisar →</span>
        </Link>
      )}

      {/* Próximos a vencer: lo primero que se ve */}
      <section className="mb-6">
        <div className="mb-3 flex items-end justify-between gap-3">
          <h2 className="text-xl font-semibold">Próximos a vencer</h2>
          <Link to="/vencimientos" className="text-sm text-cyan">Ver todos →</Link>
        </div>
        {!data ? (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
            {[0, 1, 2, 3].map((i) => <SkeletonCard key={i} lines={3} />)}
          </div>
        ) : (
          <div className="fx-stagger grid gap-4 md:grid-cols-2 xl:grid-cols-4">
            {columns.map((col) => (
              <DueColumn key={col.title} title={col.title} count={col.members.length} tone={col.title === 'Hoy' ? 'danger' : 'warn'}>
                {col.members.map((m) => (
                  <DueMemberCard key={m.id} member={m} reminded={data.reminded.has(`${m.id}|${m.due_date}`)} onWhatsApp={() => whatsapp(m)} />
                ))}
              </DueColumn>
            ))}
            <DueColumn title="Vencidos" count={expired.length} tone="danger">
              {expired.slice(0, 6).map((m) => (
                <DueMemberCard key={m.id} member={m} reminded={data.reminded.has(`${m.id}|${m.due_date}`)} onWhatsApp={() => whatsapp(m)} />
              ))}
              {expired.length > 6 && (
                <Link to="/vencimientos" className="block py-2 text-center text-sm text-cyan">Ver {expired.length - 6} más →</Link>
              )}
            </DueColumn>
          </div>
        )}
      </section>

      {/* Indicadores */}
      <section className="fx-stagger mb-6 grid gap-4 lg:grid-cols-[minmax(16rem,20rem)_1fr]">
        <Card>
          <h2 className="mb-2 text-lg font-semibold">Meta de socios activos</h2>
          {stats ? (
            <GoalRing value={stats.active_members} goal={stats.active_goal} />
          ) : (
            <Skeleton className="mx-auto aspect-square w-full max-w-64 rounded-full" />
          )}
        </Card>
        <div className="fx-stagger grid content-start gap-4 sm:grid-cols-2 xl:grid-cols-3">
          <Kpi label="Vencen hoy" value={stats?.due_today} trend={stats?.due_trend} color="#FF5C7A" hint="Próximos 7 días" />
          {!isTrainer && (
            <Kpi
              label="Ingresos del mes"
              value={stats ? (stats.income_month ?? 0) : undefined}
              money
              trend={stats?.income_trend ?? undefined}
              color="#34E3A0"
              hint={stats?.income_goal ? `Meta ${formatMoney(stats.income_goal)} · ${Math.round(((stats.income_month ?? 0) / stats.income_goal) * 100)}%` : 'Últimos 6 meses'}
            />
          )}
          <Kpi
            label="Saldos pendientes"
            value={stats?.pending_total}
            money
            valueClass={stats && stats.pending_total > 0 ? 'text-danger' : ''}
            trend={stats?.pending_trend}
            color="#FFC857"
            hint={stats ? `${stats.pending_members} ${stats.pending_members === 1 ? 'socio' : 'socios'} con saldo` : ''}
            to="/socios?filtro=saldo"
          />
        </div>
      </section>

      {!isTrainer && (
        <section className="fx-stagger grid gap-4 lg:grid-cols-2">
          <Card>
            <h2 className="mb-3 text-lg font-semibold">Últimos cobros</h2>
            {recent === null ? (
              <div className="space-y-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-8" />)}</div>
            ) : recent.length === 0 ? (
              <EmptyState>Aún no hay cobros.</EmptyState>
            ) : (
              <ul className="divide-y divide-line">
                {recent.map((s) => (
                  <li key={s.id}>
                    <Link to={`/ventas/${s.id}`} className={`flex min-h-12 items-center gap-3 py-2 hover:text-cyan ${s.status === 'voided' ? 'line-through opacity-60' : ''}`}>
                      <span className="min-w-0 flex-1 truncate">{s.members?.full_name ?? 'Venta de mostrador'}</span>
                      <span className="text-sm text-muted">{timeOf(s.created_at)}</span>
                      <span className="money w-24 text-right">{formatMoney(s.total)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </section>
      )}
    </>
  )
}

function DueColumn({ title, count, tone, children }: { title: string; count: number; tone: 'danger' | 'warn'; children: ReactNode }) {
  return (
    <Card className="p-3">
      <div className="mb-3 flex items-center justify-between px-1">
        <h3 className="font-semibold">{title}</h3>
        <span className={`money rounded-full px-2.5 text-sm ${tone === 'danger' ? 'bg-danger/15 text-danger' : 'bg-warn/15 text-warn'}`}>{count}</span>
      </div>
      <div className="space-y-3">{count === 0 ? <p className="px-1 py-3 text-sm text-muted">Nadie.</p> : children}</div>
    </Card>
  )
}

function Kpi({ label, value, money = false, trend, color, hint, valueClass = '', to }: { label: string; value: number | undefined; money?: boolean; trend?: number[]; color: string; hint?: string; valueClass?: string; to?: string }) {
  if (value === undefined) return <SkeletonCard />
  const body = (
    <Card className="h-full">
      <p className="text-sm text-muted">{label}</p>
      <div className="mt-2 flex items-end justify-between gap-2">
        <p className={`font-display text-3xl font-bold tabular-nums ${valueClass}`}>
          <CountUp value={Number(value)} format={money ? formatMoney : undefined} />
        </p>
        {trend && <Sparkline values={trend.map(Number)} color={color} />}
      </div>
      {hint && <p className="mt-1 text-xs text-muted">{hint}</p>}
    </Card>
  )
  return to ? <Link to={to}>{body}</Link> : body
}
