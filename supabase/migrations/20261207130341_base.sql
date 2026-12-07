-- Fase 1: base del sistema (perfiles, roles, configuración, auditoría)

-- ===== Tipos =====
create type public.app_role as enum ('owner', 'admin', 'reception', 'trainer');

-- ===== Utilidades =====
create or replace function public.today_bogota()
returns date
language sql stable
set search_path = ''
as $$ select (now() at time zone 'America/Bogota')::date $$;

create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end $$;

-- ===== Perfiles =====
create table public.profiles (
  id uuid primary key references auth.users (id) on delete restrict,
  username text not null unique check (username ~ '^[a-z0-9._-]{3,30}$'),
  full_name text not null check (length(trim(full_name)) between 2 and 100),
  role public.app_role not null,
  active boolean not null default true,
  must_change_password boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Un solo Dueño
create unique index profiles_single_owner on public.profiles (role) where role = 'owner';

create trigger profiles_updated_at before update on public.profiles
  for each row execute function public.set_updated_at();

-- Rol del usuario actual (null si no tiene perfil o está desactivado)
create or replace function public.current_app_role()
returns public.app_role
language sql stable security definer
set search_path = ''
as $$
  select p.role from public.profiles p
  where p.id = auth.uid() and p.active
$$;

create or replace function public.is_staff()
returns boolean
language sql stable security definer
set search_path = ''
as $$ select public.current_app_role() is not null $$;

create or replace function public.is_manager()
returns boolean
language sql stable security definer
set search_path = ''
as $$ select coalesce(public.current_app_role() in ('owner', 'admin'), false) $$;

-- El propio usuario marca que ya cambió su contraseña temporal
create or replace function public.mark_password_changed()
returns void
language sql security definer
set search_path = ''
as $$
  update public.profiles set must_change_password = false where id = auth.uid()
$$;

-- ===== Configuración del gimnasio (una sola fila) =====
create table public.gym_settings (
  id smallint primary key default 1 check (id = 1),
  name text not null check (length(trim(name)) > 0),
  slogan text not null default '',
  since_year smallint,
  address text not null default '',
  address_notes text not null default '',
  phone text not null default '',
  whatsapp text not null default '',
  opening_hours jsonb not null default '[]'::jsonb,
  reminder_days integer[] not null default '{3,2,0}',
  active_members_goal integer not null default 200 check (active_members_goal > 0),
  monthly_income_goal numeric(12,2) check (monthly_income_goal is null or monthly_income_goal >= 0),
  whatsapp_template text not null default '',
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles (id)
);

create or replace function public.gym_settings_touch()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  new.updated_by := auth.uid();
  return new;
end $$;

create trigger gym_settings_touch before update on public.gym_settings
  for each row execute function public.gym_settings_touch();

-- ===== Métodos de pago =====
create table public.payment_methods (
  id uuid primary key default gen_random_uuid(),
  name text not null unique check (length(trim(name)) > 0),
  details text not null default '',
  is_cash boolean not null default false,
  active boolean not null default true,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Solo un método puede ser efectivo
create unique index payment_methods_single_cash on public.payment_methods (is_cash) where is_cash;

create trigger payment_methods_updated_at before update on public.payment_methods
  for each row execute function public.set_updated_at();

-- ===== Turnos de caja =====
create table public.cash_shift_types (
  id uuid primary key default gen_random_uuid(),
  name text not null unique check (length(trim(name)) > 0),
  sort_order integer not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger cash_shift_types_updated_at before update on public.cash_shift_types
  for each row execute function public.set_updated_at();

-- ===== Auditoría =====
create table public.audit_log (
  id bigint generated always as identity primary key,
  table_name text not null,
  record_id text,
  action text not null,
  old_data jsonb,
  new_data jsonb,
  changed_by uuid default auth.uid(),
  changed_at timestamptz not null default now()
);

create index audit_log_table_record on public.audit_log (table_name, record_id);
create index audit_log_changed_at on public.audit_log (changed_at desc);

create or replace function public.audit_trigger()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_old jsonb := case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) end;
  v_new jsonb := case when tg_op in ('INSERT', 'UPDATE') then to_jsonb(new) end;
begin
  if tg_op = 'UPDATE' and v_old = v_new then
    return new;
  end if;
  insert into public.audit_log (table_name, record_id, action, old_data, new_data, changed_by)
  values (tg_table_name, coalesce(v_new ->> 'id', v_old ->> 'id'), tg_op, v_old, v_new, auth.uid());
  return coalesce(new, old);
end $$;

create trigger audit_profiles after insert or update or delete on public.profiles
  for each row execute function public.audit_trigger();
create trigger audit_gym_settings after insert or update or delete on public.gym_settings
  for each row execute function public.audit_trigger();
create trigger audit_payment_methods after insert or update or delete on public.payment_methods
  for each row execute function public.audit_trigger();
create trigger audit_cash_shift_types after insert or update or delete on public.cash_shift_types
  for each row execute function public.audit_trigger();

-- ===== Mantener activo (lo llama el workflow programado) =====
create or replace function public.keepalive()
returns timestamptz
language sql stable
set search_path = ''
as $$ select now() $$;

-- ===== Permisos =====
revoke all on all tables in schema public from anon;
revoke all on all functions in schema public from anon, public;
revoke all on all functions in schema public from authenticated;

grant execute on function public.keepalive() to anon, authenticated;
grant execute on function public.today_bogota() to authenticated;
grant execute on function public.current_app_role() to authenticated;
grant execute on function public.is_staff() to authenticated;
grant execute on function public.is_manager() to authenticated;
grant execute on function public.mark_password_changed() to authenticated;

revoke all on public.profiles, public.gym_settings, public.payment_methods,
  public.cash_shift_types, public.audit_log from authenticated;
grant select on public.profiles to authenticated;
grant select, update on public.gym_settings to authenticated;
grant select, insert, update on public.payment_methods to authenticated;
grant select, insert, update on public.cash_shift_types to authenticated;
grant select on public.audit_log to authenticated;

-- ===== RLS =====
alter table public.profiles enable row level security;
alter table public.gym_settings enable row level security;
alter table public.payment_methods enable row level security;
alter table public.cash_shift_types enable row level security;
alter table public.audit_log enable row level security;

create policy profiles_select on public.profiles
  for select to authenticated using (public.is_staff() or id = auth.uid());

create policy gym_settings_select on public.gym_settings
  for select to authenticated using (public.is_staff());
create policy gym_settings_update on public.gym_settings
  for update to authenticated using (public.is_manager()) with check (public.is_manager());

create policy payment_methods_select on public.payment_methods
  for select to authenticated using (public.is_staff());
create policy payment_methods_insert on public.payment_methods
  for insert to authenticated with check (public.is_manager());
create policy payment_methods_update on public.payment_methods
  for update to authenticated using (public.is_manager()) with check (public.is_manager());

create policy cash_shift_types_select on public.cash_shift_types
  for select to authenticated using (public.is_staff());
create policy cash_shift_types_insert on public.cash_shift_types
  for insert to authenticated with check (public.is_manager());
create policy cash_shift_types_update on public.cash_shift_types
  for update to authenticated using (public.is_manager()) with check (public.is_manager());

create policy audit_log_select on public.audit_log
  for select to authenticated using (public.is_manager());

-- Los objetos que se creen después en public no quedan abiertos a anon por defecto
alter default privileges in schema public revoke all on tables from anon;
alter default privileges in schema public revoke all on functions from anon, public;
alter default privileges in schema public revoke all on sequences from anon;

-- ===== Datos iniciales =====
insert into public.gym_settings (id, name, slogan, since_year, address, address_notes, phone, whatsapp,
  opening_hours, reminder_days, active_members_goal, monthly_income_goal, whatsapp_template, updated_by)
values (
  1,
  'Body Perfect Gym',
  'Domina tu mente para mejorar tu cuerpo',
  2020,
  'Cl. 8B #2A-49, Tauramena, Casanare',
  'Al lado del conjunto cerrado del barrio Paraíso, bajando por el colegio José María primaria, a mano izquierda y luego a mano derecha.',
  '3107657522',
  '3107657522',
  '[
    {"day": "Lunes a viernes", "closed": false, "ranges": [{"from": "05:00", "to": "12:00"}, {"from": "15:00", "to": "22:00"}]},
    {"day": "Sábados", "closed": false, "ranges": [{"from": "08:00", "to": "12:00"}]},
    {"day": "Festivos", "closed": false, "ranges": [{"from": "08:00", "to": "12:00"}, {"from": "16:00", "to": "20:00"}]},
    {"day": "Domingos", "closed": true, "ranges": []}
  ]'::jsonb,
  '{3,2,0}',
  200,
  null,
  E'Hola {nombre} 👋, te saludamos de Body Perfect Gym.\nTu plan {plan} vence el {fecha_vencimiento}. El valor de la renovación es {valor}.\nPuedes pagar por: {medios_pago}.\n¡Te esperamos! 💪',
  null
);

insert into public.payment_methods (name, details, is_cash, sort_order) values
  ('Efectivo', '', true, 1),
  ('Nequi', '3228583813', false, 2);

insert into public.cash_shift_types (name, sort_order) values
  ('Mañana', 1),
  ('Tarde', 2);
