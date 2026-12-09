-- Fase 5b: autorizaciones del dueño, promociones, congelamientos y rifa.
-- Los cobros ahora exigen caja abierta y quedan ligados al turno.

create table public.owner_pin (
  id smallint primary key default 1 check (id = 1),
  pin_hash text not null,
  failed_attempts integer not null default 0,
  locked_until timestamptz,
  updated_at timestamptz not null default now()
);
alter table public.owner_pin enable row level security;
revoke all on public.owner_pin from anon, authenticated;  -- solo por funciones

create or replace function public.set_owner_pin(p_pin text)
returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  if private.current_app_role() is distinct from 'owner' then
    raise exception 'Solo el Dueño define su PIN' using errcode = '42501';
  end if;
  if p_pin !~ '^[0-9]{4,6}$' then
    raise exception 'El PIN debe tener de 4 a 6 números';
  end if;
  insert into public.owner_pin (id, pin_hash) values (1, extensions.crypt(p_pin, extensions.gen_salt('bf')))
  on conflict (id) do update set pin_hash = excluded.pin_hash, failed_attempts = 0, locked_until = null, updated_at = now();
  insert into public.audit_log (table_name, record_id, action, new_data, changed_by)
  values ('owner_pin', '1', 'UPDATE', '{"pin":"cambiado"}', auth.uid());
end $$;

create or replace function public.has_owner_pin()
returns boolean
language sql stable security definer
set search_path = ''
as $$ select private.is_staff() and exists (select 1 from public.owner_pin) $$;

-- ===== Autorizaciones =====
create table public.authorizations (
  id uuid primary key default gen_random_uuid(),
  action text not null check (action in ('discount', 'void_sale', 'void_payment', 'freeze')),
  payload jsonb not null,
  summary text not null,              -- descripción legible para el dueño
  reason text not null check (length(trim(reason)) > 0),
  requested_by uuid not null references public.profiles (id),
  method text not null check (method in ('pin', 'remote')),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'used', 'cancelled')),
  decided_by uuid references public.profiles (id),
  decided_at timestamptz,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index authorizations_status on public.authorizations (status, created_at desc);

create trigger audit_authorizations after insert or update or delete on public.authorizations
  for each row execute function public.audit_trigger();

alter table public.authorizations enable row level security;
revoke all on public.authorizations from anon, authenticated;
grant select on public.authorizations to authenticated;
create policy authorizations_select on public.authorizations for select to authenticated
  using (private.current_app_role() in ('owner', 'admin') or requested_by = auth.uid());

alter publication supabase_realtime add table public.authorizations;

-- PIN en el mostrador: devuelve {ok, id} o {ok:false, message}. No lanza error al fallar
-- para que el contador de intentos quede guardado.
create or replace function public.authorize_with_pin(p_action text, p_payload jsonb, p_summary text, p_reason text, p_pin text)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_pin public.owner_pin;
  v_owner uuid;
  v_id uuid;
begin
  if private.current_app_role() is null then
    raise exception 'Sin permisos' using errcode = '42501';
  end if;
  if coalesce(trim(p_reason), '') = '' then
    return jsonb_build_object('ok', false, 'message', 'Escribe el motivo');
  end if;
  select * into v_pin from public.owner_pin where id = 1 for update;
  if not found then
    return jsonb_build_object('ok', false, 'message', 'El dueño aún no ha definido su PIN. Usa la aprobación remota.');
  end if;
  if v_pin.locked_until is not null and v_pin.locked_until > now() then
    return jsonb_build_object('ok', false, 'message',
      'PIN bloqueado por intentos fallidos. Intenta después de las ' ||
      to_char(v_pin.locked_until at time zone 'America/Bogota', 'HH12:MI am') || '.');
  end if;
  if v_pin.pin_hash <> extensions.crypt(coalesce(p_pin, ''), v_pin.pin_hash) then
    if v_pin.failed_attempts + 1 >= 5 then
      update public.owner_pin set failed_attempts = 0, locked_until = now() + interval '15 minutes' where id = 1;
      return jsonb_build_object('ok', false, 'message', 'PIN incorrecto. Se bloqueó por 15 minutos.');
    end if;
    update public.owner_pin set failed_attempts = v_pin.failed_attempts + 1 where id = 1;
    return jsonb_build_object('ok', false, 'message',
      'PIN incorrecto. Quedan ' || (5 - v_pin.failed_attempts - 1) || ' intentos.');
  end if;

  update public.owner_pin set failed_attempts = 0, locked_until = null where id = 1;
  select id into v_owner from public.profiles where role = 'owner';
  insert into public.authorizations (action, payload, summary, reason, requested_by, method, status, decided_by, decided_at)
  values (p_action, p_payload, p_summary, trim(p_reason), auth.uid(), 'pin', 'approved', v_owner, now())
  returning id into v_id;
  return jsonb_build_object('ok', true, 'id', v_id);
end $$;

-- Aprobación remota: el empleado crea la solicitud
create or replace function public.request_authorization(p_action text, p_payload jsonb, p_summary text, p_reason text)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if private.current_app_role() is null then
    raise exception 'Sin permisos' using errcode = '42501';
  end if;
  if coalesce(trim(p_reason), '') = '' then
    raise exception 'Escribe el motivo';
  end if;
  insert into public.authorizations (action, payload, summary, reason, requested_by, method)
  values (p_action, p_payload, p_summary, trim(p_reason), auth.uid(), 'remote')
  returning id into v_id;
  return v_id;
end $$;

-- Usa una autorización aprobada (una sola vez, por quien la pidió, máximo 3 horas)
create or replace function private.consume_authorization(p_id uuid, p_action text, p_match jsonb)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_a public.authorizations;
begin
  if p_id is null then
    raise exception 'Esta operación necesita autorización del dueño';
  end if;
  select * into v_a from public.authorizations where id = p_id for update;
  if not found or v_a.status <> 'approved' then
    raise exception 'La autorización no está aprobada o ya se usó';
  end if;
  if v_a.action <> p_action or not (v_a.payload @> p_match) then
    raise exception 'La autorización no corresponde a esta operación';
  end if;
  if v_a.requested_by <> auth.uid() and v_a.decided_by <> auth.uid() then
    raise exception 'La autorización es de otra persona';
  end if;
  if v_a.created_at < now() - interval '3 hours' then
    raise exception 'La autorización venció. Pídela de nuevo.';
  end if;
  update public.authorizations set status = 'used', used_at = now() where id = p_id;
end $$;

-- ===== Anulaciones (internas) =====
create or replace function private.do_void_sale(p_sale_id uuid, p_reason text, p_actor uuid)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_sale public.sales;
begin
  if coalesce(trim(p_reason), '') = '' then
    raise exception 'Escribe el motivo de la anulación';
  end if;
  select * into v_sale from public.sales where id = p_sale_id for update;
  if not found then
    raise exception 'Venta no encontrada';
  end if;
  if v_sale.status = 'voided' then
    raise exception 'La venta ya está anulada';
  end if;
  update public.sales set status = 'voided', void_reason = trim(p_reason), voided_at = now(), voided_by = p_actor
    where id = p_sale_id;
  update public.payments set status = 'voided', void_reason = 'Venta anulada: ' || trim(p_reason), voided_at = now(), voided_by = p_actor
    where sale_id = p_sale_id and status = 'active';
  update public.memberships set status = 'voided', void_reason = 'Venta anulada: ' || trim(p_reason), voided_at = now(), voided_by = p_actor
    where sale_item_id in (select id from public.sale_items where sale_id = p_sale_id) and status = 'active';
end $$;

create or replace function private.do_void_payment(p_payment_id uuid, p_reason text, p_actor uuid)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_pay public.payments;
begin
  if coalesce(trim(p_reason), '') = '' then
    raise exception 'Escribe el motivo de la anulación';
  end if;
  select * into v_pay from public.payments where id = p_payment_id for update;
  if not found then
    raise exception 'Pago no encontrado';
  end if;
  if v_pay.status = 'voided' then
    raise exception 'El pago ya está anulado';
  end if;
  update public.payments set status = 'voided', void_reason = trim(p_reason), voided_at = now(), voided_by = p_actor
    where id = p_payment_id;
end $$;

drop function public.void_sale(uuid, text);
drop function public.void_payment(uuid, text);

create or replace function public.void_sale(p_sale_id uuid, p_reason text, p_authorization_id uuid default null)
returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  if private.current_app_role() is null then
    raise exception 'Sin permisos' using errcode = '42501';
  end if;
  if not private.is_manager() then
    perform private.consume_authorization(p_authorization_id, 'void_sale', jsonb_build_object('sale_id', p_sale_id));
  end if;
  perform private.do_void_sale(p_sale_id, p_reason, auth.uid());
end $$;

create or replace function public.void_payment(p_payment_id uuid, p_reason text, p_authorization_id uuid default null)
returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  if private.current_app_role() is null then
    raise exception 'Sin permisos' using errcode = '42501';
  end if;
  if not private.is_manager() then
    perform private.consume_authorization(p_authorization_id, 'void_payment', jsonb_build_object('payment_id', p_payment_id));
  end if;
  perform private.do_void_payment(p_payment_id, p_reason, auth.uid());
end $$;

-- ===== Congelamientos =====
create table public.member_freezes (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references public.members (id),
  start_date date not null,
  end_date date not null,
  days integer not null check (days > 0),
  reason_type text not null check (reason_type in ('viaje', 'incapacidad', 'otro')),
  notes text not null default '',
  authorization_id uuid references public.authorizations (id),
  created_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now(),
  constraint member_freezes_dates check (end_date = start_date + days)
);
create index member_freezes_member on public.member_freezes (member_id, start_date);
create trigger audit_member_freezes after insert or update or delete on public.member_freezes
  for each row execute function public.audit_trigger();
alter table public.member_freezes enable row level security;
revoke all on public.member_freezes from anon, authenticated;
grant select on public.member_freezes to authenticated;
create policy member_freezes_select on public.member_freezes for select to authenticated using (private.is_staff());

-- Corre el vencimiento: la membresía vigente en la fecha de inicio suma los días,
-- y las siguientes de la cadena se corren completas.
create or replace function private.do_freeze(p_member_id uuid, p_start date, p_days integer, p_reason_type text,
  p_notes text, p_actor uuid, p_authorization_id uuid)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_max integer := (select max_freeze_days from public.gym_settings where id = 1);
  v_id uuid;
begin
  if p_days is null or p_days < 1 or p_days > v_max then
    raise exception 'Los días de congelamiento deben estar entre 1 y %', v_max;
  end if;
  if p_start is null or p_start < public.today_bogota() or p_start > public.today_bogota() + 60 then
    raise exception 'La fecha de inicio debe ser desde hoy y máximo en 60 días';
  end if;
  if p_reason_type not in ('viaje', 'incapacidad', 'otro') then
    raise exception 'Motivo no válido';
  end if;
  perform 1 from public.members where id = p_member_id for update;
  if not exists (select 1 from public.memberships where member_id = p_member_id and status = 'active'
      and start_date <= p_start and p_start < due_date and not (duration_unit = 'days' and duration_qty = 1)) then
    raise exception 'El socio no tiene una membresía vigente en esa fecha';
  end if;
  if exists (select 1 from public.member_freezes where member_id = p_member_id
      and daterange(start_date, end_date) && daterange(p_start, p_start + p_days)) then
    raise exception 'Ya hay un congelamiento en esas fechas';
  end if;

  -- Membresías que empiezan después: se corren completas
  update public.memberships set start_date = start_date + p_days, due_date = due_date + p_days
    where member_id = p_member_id and status = 'active' and start_date > p_start;
  -- Membresía vigente en la fecha de inicio: suma los días al vencimiento
  update public.memberships set due_date = due_date + p_days
    where member_id = p_member_id and status = 'active' and start_date <= p_start and p_start < due_date;

  insert into public.member_freezes (member_id, start_date, end_date, days, reason_type, notes, authorization_id, created_by)
  values (p_member_id, p_start, p_start + p_days, p_days, p_reason_type, coalesce(trim(p_notes), ''), p_authorization_id, p_actor)
  returning id into v_id;
  return v_id;
end $$;

create or replace function public.freeze_member(p_member_id uuid, p_start date, p_days integer, p_reason_type text,
  p_notes text default '', p_authorization_id uuid default null)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
begin
  if private.current_app_role() is null then
    raise exception 'Sin permisos' using errcode = '42501';
  end if;
  if not private.is_manager() then
    perform private.consume_authorization(p_authorization_id, 'freeze',
      jsonb_build_object('member_id', p_member_id, 'days', p_days, 'start_date', p_start));
  end if;
  return private.do_freeze(p_member_id, p_start, p_days, p_reason_type, p_notes, auth.uid(), p_authorization_id);
end $$;

-- El dueño aprueba o rechaza. Anulaciones y congelamientos se ejecutan al aprobar.
create or replace function public.decide_authorization(p_id uuid, p_approve boolean)
returns text
language plpgsql security definer
set search_path = ''
as $$
declare
  v_a public.authorizations;
begin
  if private.current_app_role() is distinct from 'owner' then
    raise exception 'Solo el Dueño aprueba solicitudes' using errcode = '42501';
  end if;
  select * into v_a from public.authorizations where id = p_id for update;
  if not found or v_a.status <> 'pending' then
    raise exception 'La solicitud ya fue atendida';
  end if;
  if not p_approve then
    update public.authorizations set status = 'rejected', decided_by = auth.uid(), decided_at = now() where id = p_id;
    return 'rejected';
  end if;

  if v_a.action = 'void_sale' then
    perform private.do_void_sale((v_a.payload ->> 'sale_id')::uuid, v_a.reason, v_a.requested_by);
  elsif v_a.action = 'void_payment' then
    perform private.do_void_payment((v_a.payload ->> 'payment_id')::uuid, v_a.reason, v_a.requested_by);
  elsif v_a.action = 'freeze' then
    perform private.do_freeze((v_a.payload ->> 'member_id')::uuid, (v_a.payload ->> 'start_date')::date,
      (v_a.payload ->> 'days')::integer, v_a.payload ->> 'reason_type', v_a.payload ->> 'notes', v_a.requested_by, v_a.id);
  end if;

  if v_a.action = 'discount' then
    -- El descuento lo aplica el empleado al cobrar
    update public.authorizations set status = 'approved', decided_by = auth.uid(), decided_at = now() where id = p_id;
    return 'approved';
  end if;
  update public.authorizations set status = 'used', decided_by = auth.uid(), decided_at = now(), used_at = now() where id = p_id;
  return 'executed';
end $$;

create or replace function public.cancel_authorization(p_id uuid)
returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  update public.authorizations set status = 'cancelled'
    where id = p_id and requested_by = auth.uid() and status = 'pending';
  if not found then
    raise exception 'No se pudo cancelar la solicitud';
  end if;
end $$;

-- ===== Promociones =====
create table public.promotions (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) > 0),
  kind text not null check (kind in ('percent', 'fixed', 'promo_plan')),
  value numeric(12,2) not null check (value >= 0),
  plan_id uuid references public.plans (id),
  starts_on date not null,
  ends_on date not null,
  active boolean not null default true,
  created_by uuid references public.profiles (id) default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint promotions_dates check (ends_on >= starts_on),
  constraint promotions_percent check (kind <> 'percent' or value between 1 and 100),
  constraint promotions_plan check (kind <> 'promo_plan' or plan_id is not null)
);
create trigger promotions_updated_at before update on public.promotions
  for each row execute function public.set_updated_at();
create trigger audit_promotions after insert or update or delete on public.promotions
  for each row execute function public.audit_trigger();
alter table public.promotions enable row level security;
revoke all on public.promotions from anon, authenticated;
grant select, insert, update on public.promotions to authenticated;
create policy promotions_select on public.promotions for select to authenticated using (private.is_staff());
create policy promotions_insert on public.promotions for insert to authenticated with check (private.is_manager());
create policy promotions_update on public.promotions for update to authenticated using (private.is_manager()) with check (private.is_manager());

alter table public.sales
  add column promotion_id uuid references public.promotions (id),
  add column promotion_name text,
  add column promotion_discount numeric(12,2) not null default 0 check (promotion_discount >= 0),
  add column authorization_id uuid references public.authorizations (id),
  drop constraint sales_total,
  add constraint sales_total check (total = subtotal - discount - promotion_discount);

-- ===== Cobro: ahora con caja, promoción y autorización de descuento =====
drop function public.create_sale(uuid, uuid, jsonb, jsonb, numeric, text, text);

create or replace function public.create_sale(
  p_idempotency_key uuid,
  p_member_id uuid,
  p_items jsonb,
  p_payments jsonb default '[]'::jsonb,
  p_discount numeric default 0,
  p_discount_reason text default null,
  p_notes text default '',
  p_promotion_id uuid default null,
  p_authorization_id uuid default null
)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_role public.app_role := private.current_app_role();
  v_session uuid;
  v_sale uuid;
  v_item jsonb;
  v_pay jsonb;
  v_plan public.plans;
  v_promo public.promotions;
  v_method public.payment_methods;
  v_periods integer;
  v_item_id uuid;
  v_start date;
  v_due date;
  v_subtotal numeric(12,2) := 0;
  v_applicable numeric(12,2) := 0;
  v_promo_discount numeric(12,2) := 0;
  v_total numeric(12,2);
  v_paid numeric(12,2) := 0;
  v_amount numeric(12,2);
  i integer;
begin
  if v_role is null then
    raise exception 'No tienes permiso para cobrar' using errcode = '42501';
  end if;
  if p_idempotency_key is null then
    raise exception 'Falta la clave del cobro';
  end if;
  select id into v_sale from public.sales where idempotency_key = p_idempotency_key;
  if found then
    return v_sale;
  end if;

  v_session := private.require_open_session();

  if p_member_id is null or not exists (select 1 from public.members where id = p_member_id) then
    raise exception 'Socio no encontrado';
  end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Agrega al menos un plan';
  end if;

  p_discount := coalesce(p_discount, 0);
  if p_discount < 0 then
    raise exception 'El descuento no puede ser negativo';
  end if;
  if p_discount > 0 and coalesce(trim(p_discount_reason), '') = '' then
    raise exception 'Escribe el motivo del descuento';
  end if;
  if p_discount > 0 and v_role not in ('owner', 'admin') then
    perform private.consume_authorization(p_authorization_id, 'discount',
      jsonb_build_object('member_id', p_member_id, 'amount', p_discount));
  end if;

  if p_promotion_id is not null then
    select * into v_promo from public.promotions where id = p_promotion_id;
    if not found or not v_promo.active or public.today_bogota() not between v_promo.starts_on and v_promo.ends_on then
      raise exception 'La promoción no está vigente';
    end if;
  end if;

  perform 1 from public.members where id = p_member_id for update;

  insert into public.sales (member_id, cashier_id, cash_session_id, subtotal, discount, discount_reason, total, notes,
    idempotency_key, authorization_id)
  values (p_member_id, auth.uid(), v_session, 0, 0, nullif(trim(p_discount_reason), ''), 0, coalesce(trim(p_notes), ''),
    p_idempotency_key, case when p_discount > 0 then p_authorization_id end)
  returning id into v_sale;

  v_start := private.next_start_date(p_member_id);

  for v_item in select * from jsonb_array_elements(p_items) loop
    select * into v_plan from public.plans where id = (v_item ->> 'plan_id')::uuid;
    if not found or not v_plan.active then
      raise exception 'El plan no existe o está inactivo';
    end if;
    v_periods := coalesce((v_item ->> 'periods')::integer, 1);
    if v_periods < 1 or v_periods > 24 then
      raise exception 'Cantidad de periodos no válida (1 a 24)';
    end if;

    insert into public.sale_items (sale_id, item_type, plan_id, description, duration_unit, duration_qty,
      counts_as_active, unit_price, quantity, line_total)
    values (v_sale, 'plan', v_plan.id, v_plan.name, v_plan.duration_unit, v_plan.duration_qty,
      v_plan.counts_as_active, v_plan.price, v_periods, v_plan.price * v_periods)
    returning id into v_item_id;

    v_subtotal := v_subtotal + v_plan.price * v_periods;
    if v_promo.id is not null and (v_promo.plan_id is null or v_promo.plan_id = v_plan.id) then
      v_applicable := v_applicable + v_plan.price * v_periods;
      if v_promo.kind = 'promo_plan' and v_promo.value < v_plan.price then
        v_promo_discount := v_promo_discount + (v_plan.price - v_promo.value) * v_periods;
      end if;
    end if;

    for i in 1..v_periods loop
      if v_plan.duration_unit = 'days' and v_plan.duration_qty = 1 then
        insert into public.memberships (member_id, plan_id, plan_name, duration_unit, duration_qty, plan_price,
          counts_as_active, start_date, due_date, source, sale_item_id, created_by)
        values (p_member_id, v_plan.id, v_plan.name, v_plan.duration_unit, v_plan.duration_qty, v_plan.price,
          v_plan.counts_as_active, public.today_bogota(), public.today_bogota() + 1, 'sale', v_item_id, auth.uid());
      else
        v_due := public.plan_due_date(v_start, v_plan.duration_unit, v_plan.duration_qty);
        insert into public.memberships (member_id, plan_id, plan_name, duration_unit, duration_qty, plan_price,
          counts_as_active, start_date, due_date, source, sale_item_id, created_by)
        values (p_member_id, v_plan.id, v_plan.name, v_plan.duration_unit, v_plan.duration_qty, v_plan.price,
          v_plan.counts_as_active, v_start, v_due, 'sale', v_item_id, auth.uid());
        v_start := v_due;
      end if;
    end loop;
  end loop;

  if v_promo.id is not null then
    if v_applicable = 0 then
      raise exception 'La promoción no aplica a los planes escogidos';
    end if;
    if v_promo.kind = 'percent' then
      v_promo_discount := round(v_applicable * v_promo.value / 100, 0);
    elsif v_promo.kind = 'fixed' then
      v_promo_discount := least(v_promo.value, v_applicable);
    end if;
  end if;

  if p_discount + v_promo_discount > v_subtotal then
    raise exception 'Los descuentos no pueden ser mayores que el valor de la venta';
  end if;
  v_total := v_subtotal - p_discount - v_promo_discount;
  update public.sales set subtotal = v_subtotal, discount = p_discount, promotion_id = v_promo.id,
    promotion_name = v_promo.name, promotion_discount = v_promo_discount, total = v_total
    where id = v_sale;

  if jsonb_typeof(coalesce(p_payments, '[]'::jsonb)) <> 'array' then
    raise exception 'Pagos no válidos';
  end if;
  for v_pay in select * from jsonb_array_elements(coalesce(p_payments, '[]'::jsonb)) loop
    v_amount := (v_pay ->> 'amount')::numeric;
    if v_amount is null or v_amount <= 0 or v_amount <> round(v_amount, 2) then
      raise exception 'Cada pago debe ser mayor que cero';
    end if;
    select * into v_method from public.payment_methods where id = (v_pay ->> 'method_id')::uuid;
    if not found or not v_method.active then
      raise exception 'Método de pago no válido o inactivo';
    end if;
    insert into public.payments (sale_id, payment_method_id, method_name, is_cash, amount, received_by, cash_session_id)
    values (v_sale, v_method.id, v_method.name, v_method.is_cash, v_amount, auth.uid(), v_session);
    v_paid := v_paid + v_amount;
  end loop;

  if v_paid > v_total then
    raise exception 'Los pagos (%) superan el total de la venta (%)', v_paid, v_total;
  end if;
  return v_sale;
end $$;

create or replace function public.add_payment(
  p_idempotency_key uuid,
  p_sale_id uuid,
  p_method_id uuid,
  p_amount numeric
)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_sale public.sales;
  v_method public.payment_methods;
  v_session uuid;
  v_paid numeric(12,2);
  v_id uuid;
begin
  if private.current_app_role() is null then
    raise exception 'No tienes permiso para cobrar' using errcode = '42501';
  end if;
  if p_idempotency_key is null then
    raise exception 'Falta la clave del pago';
  end if;
  select id into v_id from public.payments where idempotency_key = p_idempotency_key;
  if found then
    return v_id;
  end if;
  v_session := private.require_open_session();

  select * into v_sale from public.sales where id = p_sale_id for update;
  if not found then
    raise exception 'Venta no encontrada';
  end if;
  if v_sale.status <> 'active' then
    raise exception 'La venta está anulada';
  end if;
  if p_amount is null or p_amount <= 0 or p_amount <> round(p_amount, 2) then
    raise exception 'El abono debe ser mayor que cero';
  end if;
  select * into v_method from public.payment_methods where id = p_method_id;
  if not found or not v_method.active then
    raise exception 'Método de pago no válido o inactivo';
  end if;
  select coalesce(sum(amount), 0) into v_paid from public.payments where sale_id = p_sale_id and status = 'active';
  if v_paid + p_amount > v_sale.total then
    raise exception 'El abono supera el saldo pendiente (%)', v_sale.total - v_paid;
  end if;

  insert into public.payments (sale_id, payment_method_id, method_name, is_cash, amount, is_installment, received_by,
    cash_session_id, idempotency_key)
  values (p_sale_id, v_method.id, v_method.name, v_method.is_cash, p_amount, true, auth.uid(), v_session, p_idempotency_key)
  returning id into v_id;
  return v_id;
end $$;

-- ===== Rifa mensual =====
create table public.raffles (
  id uuid primary key default gen_random_uuid(),
  raffle_month date not null unique check (raffle_month = date_trunc('month', raffle_month)::date),
  winner_member_id uuid not null references public.members (id),
  winner_name text not null,
  participants integer not null,
  drawn_by uuid not null references public.profiles (id),
  drawn_at timestamptz not null default now(),
  prize_membership_id uuid references public.memberships (id),
  awarded_by uuid references public.profiles (id),
  awarded_at timestamptz
);
create trigger audit_raffles after insert or update or delete on public.raffles
  for each row execute function public.audit_trigger();
alter table public.raffles enable row level security;
revoke all on public.raffles from anon, authenticated;
grant select on public.raffles to authenticated;
create policy raffles_select on public.raffles for select to authenticated using (private.is_staff());

create or replace function public.draw_raffle()
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_month date := date_trunc('month', public.today_bogota())::date;
  v_today date := public.today_bogota();
  v_count integer;
  v_winner uuid;
  v_id uuid;
begin
  if not private.is_manager() then
    raise exception 'Solo el Dueño o un Administrador hacen la rifa' using errcode = '42501';
  end if;
  if exists (select 1 from public.raffles where raffle_month = v_month) then
    raise exception 'La rifa de este mes ya se hizo';
  end if;
  select count(distinct member_id) into v_count from public.memberships
    where status = 'active' and counts_as_active and start_date <= v_today and v_today < due_date;
  if v_count = 0 then
    raise exception 'No hay socios activos para la rifa';
  end if;
  select member_id into v_winner from (
    select distinct member_id from public.memberships
    where status = 'active' and counts_as_active and start_date <= v_today and v_today < due_date) x
  order by random() limit 1;
  insert into public.raffles (raffle_month, winner_member_id, winner_name, participants, drawn_by)
  select v_month, m.id, m.full_name, v_count, auth.uid() from public.members m where m.id = v_winner
  returning id into v_id;
  return v_id;
end $$;

-- Premio: "Mensualidad de cortesía" a $0. No pasa por caja; queda auditada.
create or replace function public.award_raffle_prize(p_raffle_id uuid)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_r public.raffles;
  v_start date;
  v_id uuid;
begin
  if not private.is_manager() then
    raise exception 'Solo el Dueño o un Administrador registran el premio' using errcode = '42501';
  end if;
  select * into v_r from public.raffles where id = p_raffle_id for update;
  if not found then
    raise exception 'Rifa no encontrada';
  end if;
  if v_r.prize_membership_id is not null then
    raise exception 'El premio ya se registró';
  end if;
  perform 1 from public.members where id = v_r.winner_member_id for update;
  v_start := private.next_start_date(v_r.winner_member_id);
  insert into public.memberships (member_id, plan_id, plan_name, duration_unit, duration_qty, plan_price,
    counts_as_active, start_date, due_date, source, created_by)
  values (v_r.winner_member_id, null, 'Mensualidad de cortesía', 'months', 1, 0, true,
    v_start, public.plan_due_date(v_start, 'months', 1), 'courtesy', auth.uid())
  returning id into v_id;
  update public.raffles set prize_membership_id = v_id, awarded_by = auth.uid(), awarded_at = now() where id = p_raffle_id;
  return v_id;
end $$;

-- ===== Vista del socio: estado "congelado" =====
drop view public.member_overview;
create view public.member_overview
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
  select m.member_id, max(m.due_date) as due_date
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
frozen as (
  select distinct on (f.member_id) f.member_id, f.end_date
  from public.member_freezes f, today t
  where f.start_date <= t.d and t.d < f.end_date
  order by f.member_id, f.end_date desc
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
    when fz.member_id is not null then 'frozen'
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
  coalesce(lp.is_day_pass, false) as last_plan_is_day,
  fz.end_date as frozen_until
from public.members mb
left join cur on cur.member_id = mb.id
left join last_due ld on ld.member_id = mb.id
left join last_plan lp on lp.member_id = mb.id
left join frozen fz on fz.member_id = mb.id
left join bal on bal.member_id = mb.id;
revoke all on public.member_overview from anon;
grant select on public.member_overview to authenticated;

-- ===== Permisos de funciones =====
do $$
declare
  f text;
begin
  foreach f in array array[
    'public.set_owner_pin(text)', 'public.has_owner_pin()',
    'public.authorize_with_pin(text, jsonb, text, text, text)', 'public.request_authorization(text, jsonb, text, text)',
    'public.decide_authorization(uuid, boolean)', 'public.cancel_authorization(uuid)',
    'public.void_sale(uuid, text, uuid)', 'public.void_payment(uuid, text, uuid)',
    'public.freeze_member(uuid, date, integer, text, text, uuid)',
    'public.create_sale(uuid, uuid, jsonb, jsonb, numeric, text, text, uuid, uuid)',
    'public.add_payment(uuid, uuid, uuid, numeric)',
    'public.draw_raffle()', 'public.award_raffle_prize(uuid)',
    'private.consume_authorization(uuid, text, jsonb)', 'private.do_void_sale(uuid, text, uuid)',
    'private.do_void_payment(uuid, text, uuid)', 'private.do_freeze(uuid, date, integer, text, text, uuid, uuid)'
  ] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;
