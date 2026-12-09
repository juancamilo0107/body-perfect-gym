-- Fase 7: entrenadores. Entrada y salida con PIN, tarifas con historial,
-- nómina quincenal y gastos (la nómina confirmada genera su gasto).

alter table public.gym_settings
  add column default_hourly_rate numeric(12,2) not null default 10000 check (default_hourly_rate >= 0),
  add column default_monthly_salary numeric(12,2) not null default 1000000 check (default_monthly_salary >= 0);

-- ===== Gastos (la pantalla llega en la Fase 8) =====
create table public.expense_categories (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) > 0),
  active boolean not null default true,
  sort_order integer not null default 0,
  created_at timestamptz not null default now()
);
create unique index expense_categories_name on public.expense_categories (lower(trim(name)));
insert into public.expense_categories (name, sort_order) values
  ('Arriendo', 1), ('Servicios', 2), ('Entrenadores', 3), ('Compras de inventario', 4), ('Otros', 5);

create table public.expenses (
  id uuid primary key default gen_random_uuid(),
  expense_date date not null default public.today_bogota(),
  category_id uuid not null references public.expense_categories (id),
  category_name text not null,                 -- copia fija
  amount numeric(12,2) not null check (amount > 0),
  description text not null default '',
  source text not null default 'manual' check (source in ('manual', 'payroll')),
  status public.record_status not null default 'active',
  void_reason text,
  voided_at timestamptz,
  voided_by uuid references public.profiles (id),
  idempotency_key uuid unique,
  created_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now(),
  constraint expenses_void check (
    (status = 'active' and voided_at is null)
    or (status = 'voided' and voided_at is not null and length(trim(coalesce(void_reason, ''))) > 0)
  )
);
create index expenses_date on public.expenses (expense_date);
create trigger audit_expense_categories after insert or update or delete on public.expense_categories
  for each row execute function public.audit_trigger();
create trigger audit_expenses after insert or update or delete on public.expenses
  for each row execute function public.audit_trigger();

-- ===== PIN de cada entrenador =====
create table public.trainer_pins (
  profile_id uuid primary key references public.profiles (id),
  pin_hash text not null,
  failed_attempts integer not null default 0,
  locked_until timestamptz,
  updated_at timestamptz not null default now()
);

-- ===== Tarifas con historial =====
create table public.trainer_pay_rates (
  id uuid primary key default gen_random_uuid(),
  trainer_id uuid not null references public.profiles (id),
  pay_type text not null check (pay_type in ('hourly', 'salary')),
  hourly_rate numeric(12,2) check (hourly_rate >= 0),
  monthly_salary numeric(12,2) check (monthly_salary >= 0),
  valid_from date not null,
  created_by uuid references public.profiles (id) default auth.uid(),
  created_at timestamptz not null default now(),
  constraint trainer_pay_rates_values check (
    (pay_type = 'hourly' and hourly_rate is not null) or (pay_type = 'salary' and monthly_salary is not null)
  ),
  unique (trainer_id, valid_from)
);
create trigger audit_trainer_pay_rates after insert or update or delete on public.trainer_pay_rates
  for each row execute function public.audit_trigger();

-- Todo entrenador nuevo arranca por horas con la tarifa por defecto
create or replace function private.default_trainer_rate()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if new.role = 'trainer' and not exists (select 1 from public.trainer_pay_rates where trainer_id = new.id) then
    insert into public.trainer_pay_rates (trainer_id, pay_type, hourly_rate, valid_from, created_by)
    values (new.id, 'hourly', (select default_hourly_rate from public.gym_settings where id = 1),
      date_trunc('month', public.today_bogota())::date, auth.uid());
  end if;
  return new;
end $$;
create trigger profiles_default_trainer_rate after insert or update of role on public.profiles
  for each row execute function private.default_trainer_rate();

-- ===== Turnos trabajados =====
create table public.payrolls (
  id uuid primary key default gen_random_uuid(),
  trainer_id uuid not null references public.profiles (id),
  trainer_name text not null,
  period_start date not null,
  period_end date not null,
  pay_type text not null,
  total_minutes integer not null default 0,
  amount numeric(12,2) not null check (amount >= 0),
  detail jsonb not null,
  expense_id uuid references public.expenses (id),
  status public.record_status not null default 'active',
  void_reason text,
  voided_at timestamptz,
  voided_by uuid references public.profiles (id),
  confirmed_by uuid not null references public.profiles (id),
  confirmed_at timestamptz not null default now()
);
create unique index payrolls_one_active on public.payrolls (trainer_id, period_start) where status = 'active';
create trigger audit_payrolls after insert or update or delete on public.payrolls
  for each row execute function public.audit_trigger();

create table public.trainer_shifts (
  id uuid primary key default gen_random_uuid(),
  trainer_id uuid not null references public.profiles (id),
  clock_in timestamptz not null,
  clock_out timestamptz,
  work_date date not null,                      -- fecha de entrada en Bogotá
  source text not null default 'clock' check (source in ('clock', 'manual')),
  status public.record_status not null default 'active',
  correction_reason text,
  corrected_by uuid references public.profiles (id),
  corrected_at timestamptz,
  payroll_id uuid references public.payrolls (id),
  created_by uuid references public.profiles (id),
  created_at timestamptz not null default now(),
  constraint trainer_shifts_order check (clock_out is null or clock_out > clock_in)
);
create unique index trainer_shifts_one_open on public.trainer_shifts (trainer_id) where clock_out is null and status = 'active';
create index trainer_shifts_trainer_date on public.trainer_shifts (trainer_id, work_date);
create trigger audit_trainer_shifts after insert or update or delete on public.trainer_shifts
  for each row execute function public.audit_trigger();

-- Turnos con minutos y bandera de revisión (abierto o de más de 12 h sin revisar)
create or replace view public.trainer_shift_view
with (security_invoker = true)
as
select s.*,
  p.full_name as trainer_name,
  case when s.clock_out is null then null
       else floor(extract(epoch from (s.clock_out - s.clock_in)) / 60)::integer end as minutes,
  (s.status = 'active' and s.corrected_at is null and
    coalesce(s.clock_out, now()) - s.clock_in > interval '12 hours') as needs_review
from public.trainer_shifts s
join public.profiles p on p.id = s.trainer_id;

-- ===== Permisos =====
alter table public.expense_categories enable row level security;
alter table public.expenses enable row level security;
alter table public.trainer_pins enable row level security;
alter table public.trainer_pay_rates enable row level security;
alter table public.payrolls enable row level security;
alter table public.trainer_shifts enable row level security;
revoke all on public.expense_categories, public.expenses, public.trainer_pins, public.trainer_pay_rates,
  public.payrolls, public.trainer_shifts, public.trainer_shift_view from anon, authenticated;
grant select on public.expense_categories, public.expenses, public.trainer_pay_rates, public.payrolls,
  public.trainer_shifts, public.trainer_shift_view to authenticated;
grant insert (name, sort_order), update (name, active, sort_order) on public.expense_categories to authenticated;

create policy expense_categories_select on public.expense_categories for select to authenticated using (private.is_manager());
create policy expense_categories_insert on public.expense_categories for insert to authenticated with check (private.is_manager());
create policy expense_categories_update on public.expense_categories for update to authenticated using (private.is_manager()) with check (private.is_manager());
create policy expenses_select on public.expenses for select to authenticated using (private.is_manager());
create policy trainer_pins_none on public.trainer_pins for all to authenticated using (false) with check (false);
-- El entrenador solo ve lo suyo
create policy trainer_pay_rates_select on public.trainer_pay_rates for select to authenticated
  using (private.is_manager() or trainer_id = auth.uid());
create policy payrolls_select on public.payrolls for select to authenticated
  using (private.is_manager() or trainer_id = auth.uid());
create policy trainer_shifts_select on public.trainer_shifts for select to authenticated
  using (private.current_app_role() in ('owner', 'admin', 'reception') or trainer_id = auth.uid());

-- ===== Funciones =====
create or replace function public.set_trainer_pin(p_trainer_id uuid, p_pin text)
returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  if not (private.is_manager() or p_trainer_id = auth.uid()) then
    raise exception 'Solo el entrenador o un administrador cambian este PIN' using errcode = '42501';
  end if;
  if not exists (select 1 from public.profiles where id = p_trainer_id and role = 'trainer' and active) then
    raise exception 'El usuario no es un entrenador activo';
  end if;
  if p_pin !~ '^[0-9]{4,6}$' then
    raise exception 'El PIN debe tener de 4 a 6 números';
  end if;
  insert into public.trainer_pins (profile_id, pin_hash) values (p_trainer_id, extensions.crypt(p_pin, extensions.gen_salt('bf')))
  on conflict (profile_id) do update set pin_hash = excluded.pin_hash, failed_attempts = 0, locked_until = null, updated_at = now();
  insert into public.audit_log (table_name, record_id, action, new_data, changed_by)
  values ('trainer_pins', p_trainer_id::text, 'UPDATE', '{"pin":"cambiado"}', auth.uid());
end $$;

-- Lista para la pantalla de reloj: entrenadores activos, si tienen PIN y si están en turno
create or replace function public.clock_board()
returns table (trainer_id uuid, full_name text, has_pin boolean, open_since timestamptz)
language sql stable security definer
set search_path = ''
as $$
  select p.id, p.full_name, exists (select 1 from public.trainer_pins tp where tp.profile_id = p.id),
    (select s.clock_in from public.trainer_shifts s where s.trainer_id = p.id and s.clock_out is null and s.status = 'active')
  from public.profiles p
  where private.is_staff() and p.role = 'trainer' and p.active
  order by p.full_name
$$;

-- Marca entrada o salida con el PIN del entrenador. 5 intentos fallidos: 15 minutos bloqueado.
create or replace function public.clock_punch(p_trainer_id uuid, p_pin text)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_pin public.trainer_pins;
  v_open public.trainer_shifts;
  v_now timestamptz := now();
begin
  if not private.is_staff() then
    raise exception 'Sin permisos' using errcode = '42501';
  end if;
  if not exists (select 1 from public.profiles where id = p_trainer_id and role = 'trainer' and active) then
    return jsonb_build_object('ok', false, 'message', 'Entrenador no válido');
  end if;
  select * into v_pin from public.trainer_pins where profile_id = p_trainer_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'message', 'Este entrenador aún no tiene PIN. Pídele al dueño que lo asigne.');
  end if;
  if v_pin.locked_until is not null and v_pin.locked_until > v_now then
    return jsonb_build_object('ok', false, 'message',
      'PIN bloqueado por intentos fallidos. Intenta después de las ' ||
      to_char(v_pin.locked_until at time zone 'America/Bogota', 'HH12:MI am') || '.');
  end if;
  if v_pin.pin_hash <> extensions.crypt(coalesce(p_pin, ''), v_pin.pin_hash) then
    if v_pin.failed_attempts + 1 >= 5 then
      update public.trainer_pins set failed_attempts = 0, locked_until = v_now + interval '15 minutes' where profile_id = p_trainer_id;
      return jsonb_build_object('ok', false, 'message', 'PIN incorrecto. Se bloqueó por 15 minutos.');
    end if;
    update public.trainer_pins set failed_attempts = v_pin.failed_attempts + 1 where profile_id = p_trainer_id;
    return jsonb_build_object('ok', false, 'message', 'PIN incorrecto. Quedan ' || (4 - v_pin.failed_attempts) || ' intentos.');
  end if;
  update public.trainer_pins set failed_attempts = 0, locked_until = null where profile_id = p_trainer_id;

  select * into v_open from public.trainer_shifts
    where trainer_id = p_trainer_id and clock_out is null and status = 'active' for update;
  if found then
    update public.trainer_shifts set clock_out = v_now where id = v_open.id;
    return jsonb_build_object('ok', true, 'action', 'out', 'clock_in', v_open.clock_in, 'at', v_now,
      'minutes', floor(extract(epoch from (v_now - v_open.clock_in)) / 60)::integer);
  end if;
  insert into public.trainer_shifts (trainer_id, clock_in, work_date, created_by)
  values (p_trainer_id, v_now, (v_now at time zone 'America/Bogota')::date, auth.uid());
  return jsonb_build_object('ok', true, 'action', 'in', 'at', v_now);
end $$;

-- Corrección de un turno por el Dueño o un Administrador (también sirve para marcarlo revisado)
create or replace function public.correct_shift(p_shift_id uuid, p_clock_in timestamptz, p_clock_out timestamptz, p_reason text)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_s public.trainer_shifts;
begin
  if not private.is_manager() then
    raise exception 'Solo el Dueño o un Administrador corrigen turnos' using errcode = '42501';
  end if;
  if coalesce(trim(p_reason), '') = '' then
    raise exception 'Escribe el motivo de la corrección';
  end if;
  select * into v_s from public.trainer_shifts where id = p_shift_id for update;
  if not found or v_s.status <> 'active' then
    raise exception 'Turno no encontrado';
  end if;
  if v_s.payroll_id is not null then
    raise exception 'Ese turno ya está en una nómina confirmada. Anula la nómina primero.';
  end if;
  if p_clock_in is null or p_clock_out is null or p_clock_out <= p_clock_in then
    raise exception 'La salida debe ser después de la entrada';
  end if;
  if p_clock_out > now() then
    raise exception 'La salida no puede ser en el futuro';
  end if;
  if p_clock_out - p_clock_in > interval '24 hours' then
    raise exception 'Un turno no puede durar más de 24 horas';
  end if;
  update public.trainer_shifts
    set clock_in = p_clock_in, clock_out = p_clock_out, work_date = (p_clock_in at time zone 'America/Bogota')::date,
        correction_reason = trim(p_reason), corrected_by = auth.uid(), corrected_at = now()
    where id = p_shift_id;
end $$;

-- Turno agregado a mano (olvidó marcar)
create or replace function public.add_manual_shift(p_trainer_id uuid, p_clock_in timestamptz, p_clock_out timestamptz, p_reason text)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if not private.is_manager() then
    raise exception 'Solo el Dueño o un Administrador agregan turnos' using errcode = '42501';
  end if;
  if coalesce(trim(p_reason), '') = '' then
    raise exception 'Escribe el motivo';
  end if;
  if not exists (select 1 from public.profiles where id = p_trainer_id and role = 'trainer') then
    raise exception 'Entrenador no válido';
  end if;
  if p_clock_in is null or p_clock_out is null or p_clock_out <= p_clock_in then
    raise exception 'La salida debe ser después de la entrada';
  end if;
  if p_clock_out > now() or p_clock_out - p_clock_in > interval '24 hours' then
    raise exception 'Revisa las horas: no pueden ser futuras ni sumar más de 24 horas';
  end if;
  if exists (select 1 from public.payrolls where trainer_id = p_trainer_id and status = 'active'
      and (p_clock_in at time zone 'America/Bogota')::date between period_start and period_end) then
    raise exception 'Esa quincena ya tiene nómina confirmada. Anúlala primero.';
  end if;
  insert into public.trainer_shifts (trainer_id, clock_in, clock_out, work_date, source, correction_reason,
    corrected_by, corrected_at, created_by)
  values (p_trainer_id, p_clock_in, p_clock_out, (p_clock_in at time zone 'America/Bogota')::date, 'manual',
    trim(p_reason), auth.uid(), now(), auth.uid())
  returning id into v_id;
  return v_id;
end $$;

create or replace function public.void_shift(p_shift_id uuid, p_reason text)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_s public.trainer_shifts;
begin
  if not private.is_manager() then
    raise exception 'Solo el Dueño o un Administrador anulan turnos' using errcode = '42501';
  end if;
  if coalesce(trim(p_reason), '') = '' then
    raise exception 'Escribe el motivo';
  end if;
  select * into v_s from public.trainer_shifts where id = p_shift_id for update;
  if not found or v_s.status <> 'active' then
    raise exception 'Turno no encontrado';
  end if;
  if v_s.payroll_id is not null then
    raise exception 'Ese turno ya está en una nómina confirmada. Anula la nómina primero.';
  end if;
  update public.trainer_shifts set status = 'voided', correction_reason = trim(p_reason), corrected_by = auth.uid(),
    corrected_at = now(), clock_out = coalesce(clock_out, greatest(now(), clock_in + interval '1 minute'))
    where id = p_shift_id;
end $$;

-- Nueva tarifa desde una fecha. No cambia turnos ya pagados ni nóminas confirmadas.
create or replace function public.set_trainer_rate(p_trainer_id uuid, p_pay_type text, p_amount numeric, p_valid_from date)
returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  if not private.is_manager() then
    raise exception 'Solo el Dueño o un Administrador cambian tarifas' using errcode = '42501';
  end if;
  if not exists (select 1 from public.profiles where id = p_trainer_id and role = 'trainer') then
    raise exception 'Entrenador no válido';
  end if;
  if p_pay_type not in ('hourly', 'salary') or p_amount is null or p_amount < 0 then
    raise exception 'Tarifa no válida';
  end if;
  if p_valid_from is null then
    raise exception 'Escoge desde cuándo aplica';
  end if;
  if exists (select 1 from public.payrolls where trainer_id = p_trainer_id and status = 'active' and period_end >= p_valid_from) then
    raise exception 'Ya hay nómina confirmada desde esa fecha. Escoge una fecha posterior.';
  end if;
  insert into public.trainer_pay_rates (trainer_id, pay_type, hourly_rate, monthly_salary, valid_from)
  values (p_trainer_id, p_pay_type,
    case when p_pay_type = 'hourly' then round(p_amount, 2) end,
    case when p_pay_type = 'salary' then round(p_amount, 2) end,
    p_valid_from)
  on conflict (trainer_id, valid_from) do update
    set pay_type = excluded.pay_type, hourly_rate = excluded.hourly_rate, monthly_salary = excluded.monthly_salary,
        created_by = auth.uid(), created_at = now();
end $$;

-- Quincena que contiene una fecha: 1–15 o 16–fin de mes
create or replace function private.fortnight_end(p_start date)
returns date
language sql immutable
set search_path = ''
as $$
  select case when extract(day from p_start) = 1 then p_start + 14
              else (date_trunc('month', p_start) + interval '1 month - 1 day')::date end
$$;

-- Cálculo de la nómina (vista previa y confirmación usan lo mismo)
create or replace function private.compute_payroll(p_trainer_id uuid, p_start date)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_end date;
  v_rate public.trainer_pay_rates;
  v_lines jsonb := '[]'::jsonb;
  v_minutes integer := 0;
  v_amount numeric(12,2) := 0;
  v_pending integer;
  r record;
begin
  if extract(day from p_start) not in (1, 16) then
    raise exception 'La quincena empieza el 1 o el 16';
  end if;
  v_end := private.fortnight_end(p_start);

  select count(*) into v_pending from public.trainer_shift_view
    where trainer_id = p_trainer_id and status = 'active' and work_date between p_start and v_end
      and (clock_out is null or needs_review);

  select * into v_rate from public.trainer_pay_rates
    where trainer_id = p_trainer_id and valid_from <= p_start order by valid_from desc limit 1;

  for r in
    select s.id, s.work_date, s.clock_in, s.clock_out, s.minutes,
      (select pr from public.trainer_pay_rates pr where pr.trainer_id = s.trainer_id and pr.valid_from <= s.work_date
        order by pr.valid_from desc limit 1) as rate
    from public.trainer_shift_view s
    where s.trainer_id = p_trainer_id and s.status = 'active' and s.clock_out is not null
      and s.work_date between p_start and v_end
    order by s.clock_in
  loop
    v_minutes := v_minutes + r.minutes;
    v_lines := v_lines || jsonb_build_object(
      'shift_id', r.id, 'work_date', r.work_date, 'clock_in', r.clock_in, 'clock_out', r.clock_out, 'minutes', r.minutes,
      'hourly_rate', case when (r.rate).pay_type = 'hourly' then (r.rate).hourly_rate end,
      'amount', case when (r.rate).pay_type = 'hourly' then round(r.minutes / 60.0 * (r.rate).hourly_rate, 0) else 0 end);
    if (r.rate).pay_type = 'hourly' then
      v_amount := v_amount + round(r.minutes / 60.0 * (r.rate).hourly_rate, 0);
    end if;
  end loop;

  -- Sueldo fijo: media mensualidad por quincena, según la tarifa vigente al iniciar la quincena
  if v_rate.pay_type = 'salary' then
    v_amount := round(v_rate.monthly_salary / 2, 0);
  end if;
  if v_rate.id is null and jsonb_array_length(v_lines) > 0 and v_amount = 0 then
    raise exception 'Este entrenador no tiene tarifa definida para esa quincena';
  end if;

  return jsonb_build_object('period_start', p_start, 'period_end', v_end,
    'pay_type', coalesce(v_rate.pay_type, 'hourly'),
    'monthly_salary', v_rate.monthly_salary,
    'total_minutes', v_minutes, 'amount', v_amount, 'pending_shifts', v_pending, 'lines', v_lines);
end $$;

create or replace function public.payroll_preview(p_trainer_id uuid, p_start date)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if not private.is_manager() then
    raise exception 'Solo el Dueño o un Administrador ven la nómina' using errcode = '42501';
  end if;
  return private.compute_payroll(p_trainer_id, p_start);
end $$;

create or replace function public.confirm_payroll(p_trainer_id uuid, p_start date)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_calc jsonb;
  v_name text;
  v_cat public.expense_categories;
  v_expense uuid;
  v_id uuid;
  v_end date;
begin
  if not private.is_manager() then
    raise exception 'Solo el Dueño o un Administrador confirman nóminas' using errcode = '42501';
  end if;
  select full_name into v_name from public.profiles where id = p_trainer_id and role = 'trainer' for update;
  if not found then
    raise exception 'Entrenador no válido';
  end if;
  if exists (select 1 from public.payrolls where trainer_id = p_trainer_id and period_start = p_start and status = 'active') then
    raise exception 'Esa quincena ya tiene nómina confirmada';
  end if;
  v_calc := private.compute_payroll(p_trainer_id, p_start);
  v_end := (v_calc ->> 'period_end')::date;
  if v_end >= public.today_bogota() then
    raise exception 'La quincena aún no termina (cierra el %)', to_char(v_end, 'DD/MM/YYYY');
  end if;
  if (v_calc ->> 'pending_shifts')::integer > 0 then
    raise exception 'Hay turnos sin cerrar o por revisar en esa quincena. Corrígelos primero.';
  end if;

  if (v_calc ->> 'amount')::numeric > 0 then
    select * into v_cat from public.expense_categories where lower(name) = 'entrenadores' order by active desc limit 1;
    if not found then
      insert into public.expense_categories (name, sort_order) values ('Entrenadores', 3) returning * into v_cat;
    end if;
    insert into public.expenses (expense_date, category_id, category_name, amount, description, source, created_by)
    values (public.today_bogota(), v_cat.id, v_cat.name, (v_calc ->> 'amount')::numeric,
      'Nómina ' || v_name || ' ' || to_char(p_start, 'DD/MM') || '–' || to_char(v_end, 'DD/MM/YYYY'), 'payroll', auth.uid())
    returning id into v_expense;
  end if;

  insert into public.payrolls (trainer_id, trainer_name, period_start, period_end, pay_type, total_minutes, amount, detail,
    expense_id, confirmed_by)
  values (p_trainer_id, v_name, p_start, v_end, v_calc ->> 'pay_type', (v_calc ->> 'total_minutes')::integer,
    (v_calc ->> 'amount')::numeric, v_calc, v_expense, auth.uid())
  returning id into v_id;

  update public.trainer_shifts set payroll_id = v_id
    where trainer_id = p_trainer_id and status = 'active' and work_date between p_start and v_end;
  return v_id;
end $$;

create or replace function public.void_payroll(p_payroll_id uuid, p_reason text)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_p public.payrolls;
begin
  if not private.is_manager() then
    raise exception 'Solo el Dueño o un Administrador anulan nóminas' using errcode = '42501';
  end if;
  if coalesce(trim(p_reason), '') = '' then
    raise exception 'Escribe el motivo';
  end if;
  select * into v_p from public.payrolls where id = p_payroll_id for update;
  if not found or v_p.status <> 'active' then
    raise exception 'Nómina no encontrada o ya anulada';
  end if;
  update public.payrolls set status = 'voided', void_reason = trim(p_reason), voided_at = now(), voided_by = auth.uid()
    where id = p_payroll_id;
  update public.expenses set status = 'voided', void_reason = 'Nómina anulada: ' || trim(p_reason), voided_at = now(),
    voided_by = auth.uid()
    where id = v_p.expense_id and status = 'active';
  update public.trainer_shifts set payroll_id = null where payroll_id = p_payroll_id;
end $$;

do $$
declare
  f text;
begin
  foreach f in array array[
    'public.set_trainer_pin(uuid, text)', 'public.clock_board()', 'public.clock_punch(uuid, text)',
    'public.correct_shift(uuid, timestamptz, timestamptz, text)', 'public.add_manual_shift(uuid, timestamptz, timestamptz, text)',
    'public.void_shift(uuid, text)', 'public.set_trainer_rate(uuid, text, numeric, date)',
    'public.payroll_preview(uuid, date)', 'public.confirm_payroll(uuid, date)', 'public.void_payroll(uuid, text)',
    'private.compute_payroll(uuid, date)', 'private.fortnight_end(date)', 'private.default_trainer_rate()'
  ] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;
