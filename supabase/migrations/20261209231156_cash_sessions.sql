-- Fase 5a: caja por turnos. Sin caja abierta no se puede cobrar.

create table public.cash_sessions (
  id uuid primary key default gen_random_uuid(),
  shift_type_id uuid not null references public.cash_shift_types (id),
  shift_name text not null,
  business_date date not null default public.today_bogota(),
  opening_amount numeric(12,2) not null check (opening_amount >= 0),
  opened_by uuid not null references public.profiles (id),
  opened_at timestamptz not null default now(),
  status text not null default 'open' check (status in ('open', 'closed')),
  expected_cash numeric(12,2),
  counted_cash numeric(12,2) check (counted_cash >= 0),
  difference numeric(12,2),
  close_notes text,
  closed_by uuid references public.profiles (id),
  closed_at timestamptz,
  constraint cash_sessions_closed check (
    (status = 'open' and closed_at is null)
    or (status = 'closed' and closed_at is not null and counted_cash is not null and expected_cash is not null)
  )
);
-- Una sola caja abierta a la vez (un solo mostrador)
create unique index cash_sessions_one_open on public.cash_sessions ((true)) where status = 'open';
create index cash_sessions_date on public.cash_sessions (business_date);

create table public.cash_movements (
  id uuid primary key default gen_random_uuid(),
  cash_session_id uuid not null references public.cash_sessions (id),
  kind text not null check (kind in ('in', 'out')),
  amount numeric(12,2) not null check (amount > 0),
  reason text not null check (length(trim(reason)) > 0),
  created_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now(),
  idempotency_key uuid unique,
  status public.record_status not null default 'active',
  void_reason text,
  voided_at timestamptz,
  voided_by uuid references public.profiles (id),
  constraint cash_movements_void check (
    (status = 'active' and voided_at is null)
    or (status = 'voided' and voided_at is not null and length(trim(coalesce(void_reason, ''))) > 0)
  )
);
create index cash_movements_session on public.cash_movements (cash_session_id);

alter table public.sales add constraint sales_cash_session_fk foreign key (cash_session_id) references public.cash_sessions (id);
alter table public.payments add constraint payments_cash_session_fk foreign key (cash_session_id) references public.cash_sessions (id);
create index payments_cash_session on public.payments (cash_session_id);

create trigger audit_cash_sessions after insert or update or delete on public.cash_sessions
  for each row execute function public.audit_trigger();
create trigger audit_cash_movements after insert or update or delete on public.cash_movements
  for each row execute function public.audit_trigger();

-- Resumen de cada turno: efectivo esperado y pagos por otros medios (aparte)
create or replace view public.cash_session_summary
with (security_invoker = true)
as
select
  cs.*,
  coalesce((select sum(p.amount) from public.payments p
    where p.cash_session_id = cs.id and p.status = 'active' and p.is_cash), 0)::numeric(12,2) as cash_sales,
  coalesce((select sum(p.amount) from public.payments p
    where p.cash_session_id = cs.id and p.status = 'active' and not p.is_cash), 0)::numeric(12,2) as non_cash_sales,
  coalesce((select sum(m.amount) from public.cash_movements m
    where m.cash_session_id = cs.id and m.status = 'active' and m.kind = 'in'), 0)::numeric(12,2) as cash_in,
  coalesce((select sum(m.amount) from public.cash_movements m
    where m.cash_session_id = cs.id and m.status = 'active' and m.kind = 'out'), 0)::numeric(12,2) as cash_out
from public.cash_sessions cs;

create or replace function private.expected_cash(p_session uuid)
returns numeric
language sql stable security definer
set search_path = ''
as $$
  select cs.opening_amount
    + coalesce((select sum(p.amount) from public.payments p where p.cash_session_id = cs.id and p.status = 'active' and p.is_cash), 0)
    + coalesce((select sum(m.amount) from public.cash_movements m where m.cash_session_id = cs.id and m.status = 'active' and m.kind = 'in'), 0)
    - coalesce((select sum(m.amount) from public.cash_movements m where m.cash_session_id = cs.id and m.status = 'active' and m.kind = 'out'), 0)
  from public.cash_sessions cs where cs.id = p_session
$$;

-- Caja abierta (o error). La usan los cobros.
create or replace function private.require_open_session()
returns uuid
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  select id into v_id from public.cash_sessions where status = 'open';
  if v_id is null then
    raise exception 'No hay caja abierta. Abre la caja antes de cobrar.';
  end if;
  return v_id;
end $$;

create or replace function public.open_cash_session(p_shift_type_id uuid, p_opening_amount numeric)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_shift public.cash_shift_types;
  v_id uuid;
begin
  if private.current_app_role() is null then
    raise exception 'Sin permisos' using errcode = '42501';
  end if;
  if exists (select 1 from public.cash_sessions where status = 'open') then
    raise exception 'Ya hay una caja abierta. Ciérrala antes de abrir otra.';
  end if;
  select * into v_shift from public.cash_shift_types where id = p_shift_type_id and active;
  if not found then
    raise exception 'Turno no válido';
  end if;
  if p_opening_amount is null or p_opening_amount < 0 then
    raise exception 'La base no puede ser negativa';
  end if;
  insert into public.cash_sessions (shift_type_id, shift_name, opening_amount, opened_by)
  values (v_shift.id, v_shift.name, round(p_opening_amount, 2), auth.uid())
  returning id into v_id;
  return v_id;
end $$;

create or replace function public.add_cash_movement(p_idempotency_key uuid, p_kind text, p_amount numeric, p_reason text)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_session uuid;
  v_id uuid;
begin
  if private.current_app_role() is null then
    raise exception 'Sin permisos' using errcode = '42501';
  end if;
  select id into v_id from public.cash_movements where idempotency_key = p_idempotency_key;
  if found then
    return v_id;
  end if;
  v_session := private.require_open_session();
  if p_kind not in ('in', 'out') then
    raise exception 'Tipo de movimiento no válido';
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'El valor debe ser mayor que cero';
  end if;
  if coalesce(trim(p_reason), '') = '' then
    raise exception 'Escribe el motivo';
  end if;
  if p_kind = 'out' and p_amount > private.expected_cash(v_session) then
    raise exception 'No hay suficiente efectivo en caja para esa salida';
  end if;
  insert into public.cash_movements (cash_session_id, kind, amount, reason, created_by, idempotency_key)
  values (v_session, p_kind, round(p_amount, 2), trim(p_reason), auth.uid(), p_idempotency_key)
  returning id into v_id;
  return v_id;
end $$;

create or replace function public.void_cash_movement(p_id uuid, p_reason text)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_mov public.cash_movements;
begin
  if not private.is_manager() then
    raise exception 'Solo el Dueño o un Administrador pueden anular movimientos de caja' using errcode = '42501';
  end if;
  if coalesce(trim(p_reason), '') = '' then
    raise exception 'Escribe el motivo de la anulación';
  end if;
  select * into v_mov from public.cash_movements where id = p_id for update;
  if not found or v_mov.status = 'voided' then
    raise exception 'Movimiento no encontrado o ya anulado';
  end if;
  if (select status from public.cash_sessions where id = v_mov.cash_session_id) <> 'open' then
    raise exception 'El turno ya está cerrado';
  end if;
  update public.cash_movements set status = 'voided', void_reason = trim(p_reason), voided_at = now(), voided_by = auth.uid()
  where id = p_id;
end $$;

-- Cierre con conteo del efectivo. Lo cierra quien la abrió o el Dueño/Administrador.
create or replace function public.close_cash_session(p_session_id uuid, p_counted numeric, p_notes text default null)
returns numeric
language plpgsql security definer
set search_path = ''
as $$
declare
  v_s public.cash_sessions;
  v_expected numeric(12,2);
begin
  if private.current_app_role() is null then
    raise exception 'Sin permisos' using errcode = '42501';
  end if;
  select * into v_s from public.cash_sessions where id = p_session_id for update;
  if not found or v_s.status <> 'open' then
    raise exception 'La caja no está abierta';
  end if;
  if v_s.opened_by <> auth.uid() and not private.is_manager() then
    raise exception 'Solo quien abrió la caja, el Dueño o un Administrador pueden cerrarla' using errcode = '42501';
  end if;
  if p_counted is null or p_counted < 0 then
    raise exception 'Escribe el efectivo contado';
  end if;
  v_expected := private.expected_cash(p_session_id);
  update public.cash_sessions
    set status = 'closed', expected_cash = v_expected, counted_cash = round(p_counted, 2),
        difference = round(p_counted, 2) - v_expected, close_notes = nullif(trim(p_notes), ''),
        closed_by = auth.uid(), closed_at = now()
    where id = p_session_id;
  return round(p_counted, 2) - v_expected;
end $$;

alter table public.gym_settings add column max_freeze_days integer not null default 30 check (max_freeze_days between 1 and 365);

revoke all on public.cash_sessions, public.cash_movements, public.cash_session_summary from anon, authenticated;
grant select on public.cash_sessions, public.cash_movements, public.cash_session_summary to authenticated;
alter table public.cash_sessions enable row level security;
alter table public.cash_movements enable row level security;
-- El entrenador solo ve la caja abierta y los turnos que él abrió
create policy cash_sessions_select on public.cash_sessions for select to authenticated
  using (private.current_app_role() in ('owner', 'admin', 'reception') or status = 'open' or opened_by = auth.uid());
create policy cash_movements_select on public.cash_movements for select to authenticated
  using (exists (select 1 from public.cash_sessions cs where cs.id = cash_session_id));

revoke all on function private.expected_cash(uuid) from public, anon;
revoke all on function private.require_open_session() from public, anon;
grant execute on function private.expected_cash(uuid) to authenticated;
grant execute on function private.require_open_session() to authenticated;
revoke all on function public.open_cash_session(uuid, numeric) from public, anon;
revoke all on function public.add_cash_movement(uuid, text, numeric, text) from public, anon;
revoke all on function public.void_cash_movement(uuid, text) from public, anon;
revoke all on function public.close_cash_session(uuid, numeric, text) from public, anon;
grant execute on function public.open_cash_session(uuid, numeric) to authenticated;
grant execute on function public.add_cash_movement(uuid, text, numeric, text) to authenticated;
grant execute on function public.void_cash_movement(uuid, text) to authenticated;
grant execute on function public.close_cash_session(uuid, numeric, text) to authenticated;
