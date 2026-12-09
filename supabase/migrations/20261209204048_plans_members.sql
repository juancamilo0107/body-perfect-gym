-- Fase 2: planes, socios, campos extra, membresías y carga inicial

-- ===== Planes =====
create type public.duration_unit as enum ('months', 'days');

create table public.plans (
  id uuid primary key default gen_random_uuid(),
  name text not null unique check (length(trim(name)) > 0),
  description text not null default '',
  duration_unit public.duration_unit not null,
  duration_qty integer not null check (duration_qty between 1 and 366),
  price numeric(12,2) not null check (price >= 0),
  includes_coaching boolean not null default false,
  counts_as_active boolean not null default false,
  active boolean not null default true,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- Solo los planes de un mes o más cuentan como socio activo
  constraint plans_active_needs_month check (
    not counts_as_active
    or (duration_unit = 'months')
    or (duration_unit = 'days' and duration_qty >= 30)
  )
);

create trigger plans_updated_at before update on public.plans
  for each row execute function public.set_updated_at();
create trigger audit_plans after insert or update or delete on public.plans
  for each row execute function public.audit_trigger();

-- Fecha en que vence un plan que arranca en p_start.
-- Meses: mes calendario (31 ene + 1 mes = último día de febrero). Días: días fijos.
create or replace function public.plan_due_date(p_start date, p_unit public.duration_unit, p_qty integer)
returns date
language sql immutable
set search_path = ''
as $$
  select case p_unit
    when 'months' then (p_start + make_interval(months => p_qty))::date
    else p_start + p_qty
  end
$$;

-- Inverso: fecha de inicio de un plan que vence en p_due (para la carga inicial).
create or replace function public.plan_start_date(p_due date, p_unit public.duration_unit, p_qty integer)
returns date
language sql immutable
set search_path = ''
as $$
  select case p_unit
    when 'months' then (p_due - make_interval(months => p_qty))::date
    else p_due - p_qty
  end
$$;

-- ===== Campos extra de socios (los define el dueño) =====
create type public.custom_field_type as enum ('text', 'number', 'date', 'boolean');

create table public.member_custom_fields (
  id uuid primary key default gen_random_uuid(),
  key text not null unique check (key ~ '^[a-z][a-z0-9_]{0,39}$'),
  label text not null check (length(trim(label)) > 0),
  field_type public.custom_field_type not null,
  active boolean not null default true,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger member_custom_fields_updated_at before update on public.member_custom_fields
  for each row execute function public.set_updated_at();
create trigger audit_member_custom_fields after insert or update or delete on public.member_custom_fields
  for each row execute function public.audit_trigger();

-- ===== Socios =====
create table public.members (
  id uuid primary key default gen_random_uuid(),
  full_name text not null check (length(trim(full_name)) between 2 and 120),
  phone text not null check (phone ~ '^[0-9]{7,15}$'),
  document_type text check (document_type in ('CC', 'TI', 'CE', 'PA', 'RC', 'PPT')),
  document_number text check (document_number is null or document_number ~ '^[A-Za-z0-9]{3,20}$'),
  birth_date date check (birth_date is null or birth_date between '1900-01-01' and '2100-01-01'),
  notes text not null default '',
  guardian_name text,
  guardian_phone text check (guardian_phone is null or guardian_phone ~ '^[0-9]{7,15}$'),
  custom_data jsonb not null default '{}'::jsonb check (jsonb_typeof(custom_data) = 'object'),
  search_text text generated always as (
    lower(translate(
      full_name || ' ' || phone || ' ' || coalesce(document_number, '') || ' ' || coalesce(guardian_name, ''),
      'ÁÉÍÓÚÜÑáéíóúüñ', 'AEIOUUNaeiouun'))
  ) stored,
  created_at timestamptz not null default now(),
  created_by uuid references public.profiles (id) default auth.uid(),
  updated_at timestamptz not null default now()
);

create unique index members_document_unique on public.members (document_number) where document_number is not null;
create index members_phone on public.members (phone);
create index members_full_name on public.members (lower(full_name));

create trigger members_updated_at before update on public.members
  for each row execute function public.set_updated_at();
create trigger audit_members after insert or update or delete on public.members
  for each row execute function public.audit_trigger();

-- ===== Membresías =====
-- Se generan desde un cobro (Fase 3), desde la carga inicial o como cortesía (rifa).
-- Guardan una copia fija del plan: cambiar el catálogo no altera lo ya vendido.
create type public.membership_source as enum ('sale', 'initial_load', 'courtesy');
create type public.record_status as enum ('active', 'voided');

create table public.memberships (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references public.members (id),
  plan_id uuid references public.plans (id),
  plan_name text not null,
  duration_unit public.duration_unit not null,
  duration_qty integer not null,
  plan_price numeric(12,2) not null check (plan_price >= 0),
  counts_as_active boolean not null,
  start_date date not null,
  due_date date not null,
  source public.membership_source not null,
  sale_item_id uuid,
  status public.record_status not null default 'active',
  void_reason text,
  voided_at timestamptz,
  voided_by uuid references public.profiles (id),
  created_at timestamptz not null default now(),
  created_by uuid references public.profiles (id) default auth.uid(),
  constraint memberships_dates check (due_date > start_date),
  constraint memberships_void check (
    (status = 'active' and voided_at is null)
    or (status = 'voided' and voided_at is not null and length(trim(coalesce(void_reason, ''))) > 0)
  )
);

create index memberships_member on public.memberships (member_id, due_date desc);
create index memberships_due on public.memberships (due_date) where status = 'active';

create trigger audit_memberships after insert or update or delete on public.memberships
  for each row execute function public.audit_trigger();

-- ===== Configuración: carga inicial =====
alter table public.gym_settings add column initial_load_enabled boolean not null default true;

-- ===== Estado del socio =====
-- Vigente: start_date <= hoy < due_date. Vencimiento: fin de la cadena de membresías.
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
  select distinct on (m.member_id) m.member_id, m.plan_id, m.plan_name
  from public.memberships m
  where m.status = 'active'
  order by m.member_id, m.due_date desc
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
  0::numeric(12,2) as balance
from public.members mb
left join cur on cur.member_id = mb.id
left join last_due ld on ld.member_id = mb.id
left join last_plan lp on lp.member_id = mb.id;

-- ===== Carga inicial (socios del cuaderno) =====
-- Crea (o usa) el socio y su membresía vigente sin cobro ni movimiento de caja.
create or replace function public.initial_load_member(
  p_plan_id uuid,
  p_due_date date,
  p_member_id uuid default null,
  p_full_name text default null,
  p_phone text default null
)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_member uuid := p_member_id;
  v_plan public.plans;
  v_start date;
begin
  if not private.is_manager() then
    raise exception 'Solo el Dueño o un Administrador pueden hacer la carga inicial' using errcode = '42501';
  end if;
  if not (select initial_load_enabled from public.gym_settings where id = 1) then
    raise exception 'La carga inicial está desactivada';
  end if;

  select * into v_plan from public.plans where id = p_plan_id;
  if not found then
    raise exception 'Plan no encontrado';
  end if;
  if p_due_date is null then
    raise exception 'Falta la fecha de vencimiento';
  end if;
  if p_due_date > public.today_bogota() + 400 then
    raise exception 'La fecha de vencimiento está demasiado lejos';
  end if;

  if v_member is null then
    if coalesce(trim(p_full_name), '') = '' or coalesce(trim(p_phone), '') = '' then
      raise exception 'Faltan el nombre y el teléfono';
    end if;
    insert into public.members (full_name, phone, created_by)
    values (trim(p_full_name), regexp_replace(p_phone, '\D', '', 'g'), auth.uid())
    returning id into v_member;
  elsif not exists (select 1 from public.members where id = v_member) then
    raise exception 'Socio no encontrado';
  end if;

  v_start := public.plan_start_date(p_due_date, v_plan.duration_unit, v_plan.duration_qty);

  insert into public.memberships (member_id, plan_id, plan_name, duration_unit, duration_qty, plan_price,
    counts_as_active, start_date, due_date, source, created_by)
  values (v_member, v_plan.id, v_plan.name, v_plan.duration_unit, v_plan.duration_qty, v_plan.price,
    v_plan.counts_as_active, v_start, p_due_date, 'initial_load', auth.uid());

  return v_member;
end $$;

-- ===== Permisos =====
revoke all on public.plans, public.member_custom_fields, public.members, public.memberships from anon, authenticated;
revoke all on public.member_overview from anon, authenticated;

grant select, insert, update on public.plans to authenticated;
grant select, insert, update on public.member_custom_fields to authenticated;
grant select, insert, update on public.members to authenticated;
grant select on public.memberships to authenticated;
grant select on public.member_overview to authenticated;

revoke all on function public.plan_due_date(date, public.duration_unit, integer) from public, anon;
revoke all on function public.plan_start_date(date, public.duration_unit, integer) from public, anon;
revoke all on function public.initial_load_member(uuid, date, uuid, text, text) from public, anon;
grant execute on function public.plan_due_date(date, public.duration_unit, integer) to authenticated;
grant execute on function public.plan_start_date(date, public.duration_unit, integer) to authenticated;
grant execute on function public.initial_load_member(uuid, date, uuid, text, text) to authenticated;

alter table public.plans enable row level security;
alter table public.member_custom_fields enable row level security;
alter table public.members enable row level security;
alter table public.memberships enable row level security;

create policy plans_select on public.plans for select to authenticated using (private.is_staff());
create policy plans_insert on public.plans for insert to authenticated with check (private.is_manager());
create policy plans_update on public.plans for update to authenticated using (private.is_manager()) with check (private.is_manager());

create policy custom_fields_select on public.member_custom_fields for select to authenticated using (private.is_staff());
create policy custom_fields_insert on public.member_custom_fields for insert to authenticated with check (private.is_manager());
create policy custom_fields_update on public.member_custom_fields for update to authenticated using (private.is_manager()) with check (private.is_manager());

-- Todo el personal (también el entrenador, que cobra) ve y edita socios. No se borran.
create policy members_select on public.members for select to authenticated using (private.is_staff());
create policy members_insert on public.members for insert to authenticated with check (private.is_staff());
create policy members_update on public.members for update to authenticated using (private.is_staff()) with check (private.is_staff());

-- Las membresías solo se crean con funciones SQL.
create policy memberships_select on public.memberships for select to authenticated using (private.is_staff());

-- ===== Planes iniciales =====
insert into public.plans (name, description, duration_unit, duration_qty, price, includes_coaching, counts_as_active, sort_order) values
  ('Mensualidad con asesoría', '', 'months', 1, 80000, true, true, 1),
  ('Mensualidad sin asesoría', '', 'months', 1, 60000, false, true, 2),
  ('Quincena con asesoría', '', 'days', 15, 50000, true, false, 3),
  ('Quincena sin asesoría', '', 'days', 15, 40000, false, false, 4),
  ('Semana con asesoría', '', 'days', 7, 30000, true, false, 5),
  ('Semana sin asesoría', '', 'days', 7, 25000, false, false, 6),
  ('Día', '', 'days', 1, 8000, false, false, 7),
  ('Trimestre con asesoría', '', 'months', 3, 200000, true, true, 8),
  ('Trimestre sin asesoría', '', 'months', 3, 150000, false, true, 9),
  ('Año con asesoría', '', 'months', 12, 600000, true, true, 10),
  ('Año sin asesoría', '', 'months', 12, 500000, false, true, 11),
  ('Estudiante', 'Pide carné; lo revisa el personal.', 'months', 1, 50000, false, true, 12);
