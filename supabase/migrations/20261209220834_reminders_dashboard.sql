-- Fase 4: recordatorios de WhatsApp (solo "preparado") y datos del Inicio

create table public.reminders (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references public.members (id),
  due_date date not null,
  days_before integer not null,
  phone text not null,
  message text not null,
  status text not null default 'prepared' check (status = 'prepared'),  -- nunca "enviado": se envía a mano
  prepared_by uuid not null references public.profiles (id) default auth.uid(),
  prepared_at timestamptz not null default now()
);
create index reminders_member_due on public.reminders (member_id, due_date);

revoke all on public.reminders from anon, authenticated;
grant select, insert on public.reminders to authenticated;
alter table public.reminders enable row level security;
create policy reminders_select on public.reminders for select to authenticated using (private.is_staff());
create policy reminders_insert on public.reminders for insert to authenticated
  with check (private.is_staff() and prepared_by = auth.uid() and status = 'prepared');

-- La vista del socio ahora indica si su último plan es "Día" (no genera recordatorios)
create or replace view public.member_overview
with (security_invoker = true)
as
with today as (select public.today_bogota() as d),
cur as (
  select distinct on (m.member_id) m.member_id, m.plan_name, m.counts_as_active
  from public.memberships m, today t
  where m.status = 'active' and m.start_date <= t.d and t.d < m.due_date
  order by m.member_id, m.due_date desc
),
last_due as (
  select m.member_id, max(m.due_date) as due_date, count(*) as memberships_count
  from public.memberships m
  where m.status = 'active'
  group by m.member_id
),
last_plan as (
  select distinct on (m.member_id) m.member_id, m.plan_id, m.plan_name,
    (m.duration_unit = 'days' and m.duration_qty = 1) as is_day_pass
  from public.memberships m
  where m.status = 'active'
  order by m.member_id, m.due_date desc
),
bal as (
  select b.member_id, sum(b.balance)::numeric(12,2) as balance
  from public.sale_balances b
  where b.member_id is not null
  group by b.member_id
)
select
  mb.id,
  mb.full_name,
  mb.phone,
  mb.document_type,
  mb.document_number,
  mb.birth_date,
  mb.guardian_name,
  mb.guardian_phone,
  mb.search_text,
  mb.created_at,
  case
    when cur.member_id is not null then 'active'
    when ld.member_id is not null then 'expired'
    else 'none'
  end as status,
  coalesce(cur.counts_as_active, false) as counts_as_active,
  cur.plan_name as current_plan,
  lp.plan_id as last_plan_id,
  lp.plan_name as last_plan,
  ld.due_date,
  (ld.due_date - (select d from today)) as days_left,
  coalesce(bal.balance, 0)::numeric(12,2) as balance,
  coalesce(lp.is_day_pass, false) as last_plan_is_day
from public.members mb
left join cur on cur.member_id = mb.id
left join last_due ld on ld.member_id = mb.id
left join last_plan lp on lp.member_id = mb.id
left join bal on bal.member_id = mb.id;

grant select on public.member_overview to authenticated;

-- Indicadores del Inicio. Los ingresos solo se devuelven a quien no es entrenador.
create or replace function public.dashboard_stats()
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_role public.app_role := private.current_app_role();
  v_today date := public.today_bogota();
  v_month_start date := date_trunc('month', public.today_bogota())::date;
  v_result jsonb;
begin
  if v_role is null then
    raise exception 'Sin permisos' using errcode = '42501';
  end if;

  select jsonb_build_object(
    'today', v_today,
    'active_members', (
      select count(distinct m.member_id) from public.memberships m
      where m.status = 'active' and m.counts_as_active and m.start_date <= v_today and v_today < m.due_date),
    'active_goal', (select active_members_goal from public.gym_settings where id = 1),
    'income_goal', case when v_role <> 'trainer' then (select monthly_income_goal from public.gym_settings where id = 1) end,
    'due_today', (
      select count(*) from (
        select m.member_id, max(m.due_date) as due from public.memberships m
        where m.status = 'active' and not (m.duration_unit = 'days' and m.duration_qty = 1)
        group by m.member_id) x
      where x.due = v_today),
    -- Vencimientos de los próximos 7 días (tendencia)
    'due_trend', (
      select jsonb_agg(coalesce(c.n, 0) order by g.d)
      from generate_series(v_today, v_today + 6, interval '1 day') as g(d)
      left join (
        select x.due, count(*) as n from (
          select m.member_id, max(m.due_date) as due from public.memberships m
          where m.status = 'active' and not (m.duration_unit = 'days' and m.duration_qty = 1)
          group by m.member_id) x
        group by x.due) c on c.due = g.d::date),
    'pending_total', (select coalesce(sum(balance), 0) from public.sale_balances),
    'pending_members', (select count(distinct member_id) from public.sale_balances where balance > 0),
    -- Saldo pendiente generado por las ventas de cada uno de los últimos 6 meses
    'pending_trend', (
      select jsonb_agg(coalesce(c.v, 0) order by g.m)
      from generate_series(v_month_start - interval '5 months', v_month_start, interval '1 month') as g(m)
      left join (
        select date_trunc('month', s.sale_date) as m, sum(b.balance) as v
        from public.sales s join public.sale_balances b on b.sale_id = s.id
        group by 1) c on c.m = g.m),
    'income_month', case when v_role <> 'trainer' then (
      select coalesce(sum(p.amount), 0) from public.payments p
      join public.sales s on s.id = p.sale_id
      where p.status = 'active' and s.status = 'active' and p.paid_date >= v_month_start and p.paid_date <= v_today) end,
    -- Ingresos de cada uno de los últimos 6 meses
    'income_trend', case when v_role <> 'trainer' then (
      select jsonb_agg(coalesce(c.v, 0) order by g.m)
      from generate_series(v_month_start - interval '5 months', v_month_start, interval '1 month') as g(m)
      left join (
        select date_trunc('month', p.paid_date) as m, sum(p.amount) as v
        from public.payments p join public.sales s on s.id = p.sale_id
        where p.status = 'active' and s.status = 'active'
        group by 1) c on c.m = g.m) end
  ) into v_result;
  return v_result;
end $$;

revoke all on function public.dashboard_stats() from public, anon;
grant execute on function public.dashboard_stats() to authenticated;
