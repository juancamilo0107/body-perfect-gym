-- Ajustes v2: roles, cobros flexibles, tiquetera, amigo gratis, promociones con cupos,
-- resumen del día e importación de usuarios (clientes).

-- ===================== Roles =====================
-- El Administrador aprueba solicitudes y maneja categorías de gasto igual que el Dueño.
drop policy expense_categories_insert on public.expense_categories;
drop policy expense_categories_update on public.expense_categories;
create policy expense_categories_insert on public.expense_categories for insert to authenticated
  with check (private.is_manager());
create policy expense_categories_update on public.expense_categories for update to authenticated
  using (private.is_manager()) with check (private.is_manager());

-- Todo el personal maneja caja (los entrenadores también cobran)
drop policy cash_sessions_select on public.cash_sessions;
create policy cash_sessions_select on public.cash_sessions for select to authenticated using (private.is_staff());

create or replace function public.decide_authorization(p_id uuid, p_approve boolean)
returns text
language plpgsql security definer
set search_path = ''
as $$
declare
  v_a public.authorizations;
begin
  if not private.is_manager() then
    raise exception 'Solo el Dueño o un Administrador aprueban solicitudes' using errcode = '42501';
  end if;
  select * into v_a from public.authorizations where id = p_id for update;
  if not found or v_a.status <> 'pending' then
    raise exception 'La solicitud ya fue atendida';
  end if;
  if not p_approve then
    update public.authorizations set status = 'rejected', decided_by = auth.uid(), decided_at = now() where id = p_id;
    return 'rejected';
  end if;

  if v_a.action in ('discount', 'negative_stock') then
    update public.authorizations set status = 'approved', decided_by = auth.uid(), decided_at = now() where id = p_id;
    return 'approved';
  end if;

  if v_a.action = 'void_sale' then
    perform private.do_void_sale((v_a.payload ->> 'sale_id')::uuid, v_a.reason, v_a.requested_by);
  elsif v_a.action = 'void_payment' then
    perform private.do_void_payment((v_a.payload ->> 'payment_id')::uuid, v_a.reason, v_a.requested_by);
  elsif v_a.action = 'freeze' then
    perform private.do_freeze((v_a.payload ->> 'member_id')::uuid, (v_a.payload ->> 'start_date')::date,
      (v_a.payload ->> 'days')::integer, v_a.payload ->> 'reason_type', v_a.payload ->> 'notes', v_a.requested_by, v_a.id);
  end if;
  update public.authorizations set status = 'used', decided_by = auth.uid(), decided_at = now(), used_at = now() where id = p_id;
  return 'executed';
end $$;

-- ===================== Tiquetera =====================
-- Plan por entradas: N entradas para usar dentro de la vigencia del plan (p. ej. 15 en 45 días).
alter table public.plans
  add column kind text not null default 'time' check (kind in ('time', 'tickets')),
  add column entries integer check (entries between 1 and 365),
  add constraint plans_tickets check ((kind = 'tickets') = (entries is not null));

alter table public.memberships
  add column entries_total integer check (entries_total between 1 and 365);

create table public.ticket_uses (
  id uuid primary key default gen_random_uuid(),
  membership_id uuid not null references public.memberships (id),
  member_id uuid not null references public.members (id),
  used_at timestamptz not null default now(),
  used_date date not null default public.today_bogota(),
  used_by uuid not null references public.profiles (id),
  idempotency_key uuid unique,
  status public.record_status not null default 'active',
  void_reason text,
  voided_at timestamptz,
  voided_by uuid references public.profiles (id),
  constraint ticket_uses_void check (
    (status = 'active' and voided_at is null)
    or (status = 'voided' and voided_at is not null and length(trim(coalesce(void_reason, ''))) > 0)
  )
);
create index ticket_uses_membership on public.ticket_uses (membership_id) where status = 'active';
create index ticket_uses_date on public.ticket_uses (used_date);
create unique index ticket_uses_one_per_day on public.ticket_uses (member_id, used_date) where status = 'active';
create trigger audit_ticket_uses after insert or update or delete on public.ticket_uses
  for each row execute function public.audit_trigger();

-- Estado de cada membresía: entradas usadas y fecha real de fin
-- (una tiquetera sin entradas termina el día después de la última entrada).
create view public.membership_status
with (security_invoker = true)
as
select m.*,
  coalesce(u.used, 0)::integer as entries_used,
  case when m.entries_total is null then null else greatest(m.entries_total - coalesce(u.used, 0), 0) end as entries_left,
  case when m.entries_total is not null and coalesce(u.used, 0) >= m.entries_total
    then least(m.due_date, u.last_used + 1) else m.due_date end as effective_due
from public.memberships m
left join (
  select t.membership_id, count(*) as used, max(t.used_date) as last_used
  from public.ticket_uses t where t.status = 'active' group by t.membership_id
) u on u.membership_id = m.id;

-- Los planes por tiempo se encadenan entre sí; la tiquetera y el día no.
create or replace function private.next_start_date(p_member_id uuid)
returns date
language sql stable security definer
set search_path = ''
as $$
  select greatest(public.today_bogota(), coalesce(max(m.due_date), public.today_bogota()))
  from public.memberships m
  where m.member_id = p_member_id and m.status = 'active' and m.due_date > public.today_bogota()
    and m.entries_total is null and not (m.duration_unit = 'days' and m.duration_qty = 1)
$$;

create or replace function public.use_ticket(p_member_id uuid, p_idempotency_key uuid)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_today date := public.today_bogota();
  v_ms record;
  v_id uuid;
begin
  if not private.is_staff() then
    raise exception 'Sin permisos' using errcode = '42501';
  end if;
  if p_idempotency_key is not null then
    select id into v_id from public.ticket_uses where idempotency_key = p_idempotency_key;
    if found then
      return jsonb_build_object('id', v_id, 'repeated', true);
    end if;
  end if;
  perform 1 from public.members where id = p_member_id for update;
  if not found then
    raise exception 'Usuario no encontrado';
  end if;
  if exists (select 1 from public.ticket_uses where member_id = p_member_id and used_date = v_today and status = 'active') then
    raise exception 'Ya tiene una entrada registrada hoy';
  end if;
  -- La tiquetera que vence primero
  select s.* into v_ms from public.membership_status s
  where s.member_id = p_member_id and s.status = 'active' and s.entries_total is not null
    and s.start_date <= v_today and v_today < s.due_date and s.entries_left > 0
    and not exists (select 1 from public.member_freezes f where f.member_id = p_member_id and f.start_date <= v_today and v_today < f.end_date)
  order by s.due_date, s.start_date
  limit 1;
  if not found then
    raise exception 'No tiene tiquetera vigente con entradas disponibles';
  end if;
  insert into public.ticket_uses (membership_id, member_id, used_by, idempotency_key)
  values (v_ms.id, p_member_id, auth.uid(), p_idempotency_key)
  returning id into v_id;
  return jsonb_build_object('id', v_id, 'entries_left', v_ms.entries_left - 1, 'due_date', v_ms.due_date, 'plan', v_ms.plan_name);
end $$;

create or replace function public.void_ticket_use(p_id uuid, p_reason text)
returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  if not private.is_manager() then
    raise exception 'Solo el Dueño o un Administrador anulan entradas' using errcode = '42501';
  end if;
  if length(trim(coalesce(p_reason, ''))) = 0 then
    raise exception 'Escribe el motivo de la anulación';
  end if;
  update public.ticket_uses set status = 'voided', void_reason = trim(p_reason), voided_at = now(), voided_by = auth.uid()
  where id = p_id and status = 'active';
  if not found then
    raise exception 'La entrada no existe o ya estaba anulada';
  end if;
end $$;

-- ===================== Amigo gratis (una vez al mes, planes mensuales) =====================
create table public.guest_passes (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references public.members (id),
  guest_name text not null check (length(trim(guest_name)) between 2 and 120),
  guest_phone text not null check (guest_phone ~ '^[0-9]{7,15}$'),
  used_on date not null default public.today_bogota(),
  month date not null,
  created_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now(),
  status public.record_status not null default 'active',
  void_reason text,
  voided_at timestamptz,
  voided_by uuid references public.profiles (id),
  constraint guest_passes_void check (
    (status = 'active' and voided_at is null)
    or (status = 'voided' and voided_at is not null and length(trim(coalesce(void_reason, ''))) > 0)
  )
);
create unique index guest_passes_one_per_month on public.guest_passes (member_id, month) where status = 'active';
create index guest_passes_used_on on public.guest_passes (used_on);
create trigger audit_guest_passes after insert or update or delete on public.guest_passes
  for each row execute function public.audit_trigger();

create or replace function public.register_guest(p_member_id uuid, p_guest_name text, p_guest_phone text)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_today date := public.today_bogota();
  v_month date := date_trunc('month', public.today_bogota())::date;
  v_phone text := regexp_replace(coalesce(p_guest_phone, ''), '\D', '', 'g');
  v_id uuid;
begin
  if not private.is_staff() then
    raise exception 'Sin permisos' using errcode = '42501';
  end if;
  if length(trim(coalesce(p_guest_name, ''))) < 2 then
    raise exception 'Escribe el nombre del amigo';
  end if;
  if v_phone !~ '^[0-9]{7,15}$' then
    raise exception 'Escribe un teléfono válido del amigo';
  end if;
  perform 1 from public.members where id = p_member_id for update;
  if not found then
    raise exception 'Usuario no encontrado';
  end if;
  if not exists (
    select 1 from public.memberships m
    where m.member_id = p_member_id and m.status = 'active' and m.entries_total is null
      and m.duration_unit = 'months' and m.start_date <= v_today and v_today < m.due_date
  ) then
    raise exception 'El amigo gratis es solo para usuarios con plan mensual vigente';
  end if;
  if exists (select 1 from public.guest_passes where member_id = p_member_id and month = v_month and status = 'active') then
    raise exception 'Ya usó el amigo gratis de este mes';
  end if;
  insert into public.guest_passes (member_id, guest_name, guest_phone, month, created_by)
  values (p_member_id, trim(p_guest_name), v_phone, v_month, auth.uid())
  returning id into v_id;
  return v_id;
end $$;

create or replace function public.void_guest_pass(p_id uuid, p_reason text)
returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  if not private.is_manager() then
    raise exception 'Solo el Dueño o un Administrador anulan pases' using errcode = '42501';
  end if;
  if length(trim(coalesce(p_reason, ''))) = 0 then
    raise exception 'Escribe el motivo de la anulación';
  end if;
  update public.guest_passes set status = 'voided', void_reason = trim(p_reason), voided_at = now(), voided_by = auth.uid()
  where id = p_id and status = 'active';
  if not found then
    raise exception 'El pase no existe o ya estaba anulado';
  end if;
end $$;

-- ===================== Estado del usuario =====================
-- Activo: tiene una membresía vigente o ya pagada para empezar después (pago adelantado).
-- Una tiquetera sin entradas deja de contar.
drop view public.member_overview;
create view public.member_overview
with (security_invoker = true)
as
with today as (select public.today_bogota() as d),
ms as (
  select s.* from public.membership_status s where s.status = 'active'
),
cur as (
  select distinct on (m.member_id) m.member_id, m.plan_name, m.counts_as_active, m.start_date
  from ms m, today t
  where t.d < m.effective_due
  order by m.member_id, (m.start_date > t.d), m.effective_due desc
),
tickets as (
  select m.member_id, sum(m.entries_left)::integer as entries_left
  from ms m, today t
  where m.entries_total is not null and m.start_date <= t.d and t.d < m.effective_due
  group by m.member_id
),
last_due as (
  select m.member_id, max(m.effective_due) as due_date
  from ms m
  group by m.member_id
),
last_plan as (
  select distinct on (m.member_id) m.member_id, m.plan_id, m.plan_name,
    (m.duration_unit = 'days' and m.duration_qty = 1) as is_day_pass
  from ms m
  order by m.member_id, m.effective_due desc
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
  fz.end_date as frozen_until,
  case when cur.start_date > (select d from today) then cur.start_date end as starts_on,
  tk.entries_left
from public.members mb
left join cur on cur.member_id = mb.id
left join tickets tk on tk.member_id = mb.id
left join last_due ld on ld.member_id = mb.id
left join last_plan lp on lp.member_id = mb.id
left join frozen fz on fz.member_id = mb.id
left join bal on bal.member_id = mb.id;

-- ===================== Promociones: cupos y varios planes =====================
alter table public.promotions
  add column max_uses integer check (max_uses is null or max_uses between 1 and 100000),
  drop constraint promotions_plan;

create table public.promotion_plans (
  promotion_id uuid not null references public.promotions (id),
  plan_id uuid not null references public.plans (id),
  primary key (promotion_id, plan_id)
);
insert into public.promotion_plans (promotion_id, plan_id)
select id, plan_id from public.promotions where plan_id is not null;
create trigger audit_promotion_plans after insert or update or delete on public.promotion_plans
  for each row execute function public.audit_trigger();

-- Usos de cada promoción (ventas no anuladas)
create view public.promotion_usage
with (security_invoker = true)
as
select p.id as promotion_id, count(s.id)::integer as uses
from public.promotions p
left join public.sales s on s.promotion_id = p.id and s.status = 'active'
group by p.id;

create or replace function public.save_promotion(
  p_id uuid, p_name text, p_kind text, p_value numeric, p_starts_on date, p_ends_on date,
  p_active boolean, p_max_uses integer, p_plan_ids uuid[]
)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_id uuid := p_id;
begin
  if not private.is_manager() then
    raise exception 'Solo el Dueño o un Administrador manejan promociones' using errcode = '42501';
  end if;
  if length(trim(coalesce(p_name, ''))) = 0 then
    raise exception 'Escribe el nombre de la promoción';
  end if;
  if p_kind = 'promo_plan' and coalesce(array_length(p_plan_ids, 1), 0) = 0 then
    raise exception 'Escoge al menos un plan para el precio especial';
  end if;
  if p_max_uses is not null and p_max_uses < 1 then
    raise exception 'Los cupos deben ser 1 o más';
  end if;
  if p_plan_ids is not null and exists (
    select 1 from unnest(p_plan_ids) x where not exists (select 1 from public.plans where id = x)
  ) then
    raise exception 'Uno de los planes no existe';
  end if;
  if v_id is null then
    insert into public.promotions (name, kind, value, starts_on, ends_on, active, max_uses)
    values (trim(p_name), p_kind, p_value, p_starts_on, p_ends_on, coalesce(p_active, true), p_max_uses)
    returning id into v_id;
  else
    update public.promotions set name = trim(p_name), kind = p_kind, value = p_value, starts_on = p_starts_on,
      ends_on = p_ends_on, active = coalesce(p_active, true), max_uses = p_max_uses, plan_id = null
    where id = v_id;
    if not found then
      raise exception 'La promoción no existe';
    end if;
    delete from public.promotion_plans where promotion_id = v_id;
  end if;
  insert into public.promotion_plans (promotion_id, plan_id)
  select v_id, x from unnest(coalesce(p_plan_ids, '{}'::uuid[])) x group by x;
  return v_id;
end $$;

-- ===================== Cobro: fecha de inicio, tiquetera, promociones =====================
drop function public.create_sale(uuid, uuid, jsonb, jsonb, numeric, text, text, uuid, uuid, uuid);

create or replace function public.create_sale(
  p_idempotency_key uuid,
  p_member_id uuid,
  p_items jsonb,
  p_payments jsonb default '[]'::jsonb,
  p_discount numeric default 0,
  p_discount_reason text default null,
  p_notes text default '',
  p_promotion_id uuid default null,
  p_authorization_id uuid default null,
  p_stock_authorization_id uuid default null,
  p_start_date date default null
)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_role public.app_role := private.current_app_role();
  v_today date := public.today_bogota();
  v_session uuid;
  v_sale uuid;
  v_item jsonb;
  v_pay jsonb;
  v_plan public.plans;
  v_product public.products;
  v_promo public.promotions;
  v_method public.payment_methods;
  v_periods integer;
  v_qty integer;
  v_item_id uuid;
  v_start date;
  v_tstart date;
  v_due date;
  v_has_plan boolean := false;
  v_short boolean := false;
  v_restricted boolean := false;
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

  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Agrega al menos un plan o producto';
  end if;
  select bool_or(e ? 'plan_id') into v_has_plan from jsonb_array_elements(p_items) e;
  if v_has_plan and (p_member_id is null or not exists (select 1 from public.members where id = p_member_id)) then
    raise exception 'Escoge el usuario para cobrar un plan';
  end if;
  if p_member_id is not null and not exists (select 1 from public.members where id = p_member_id) then
    raise exception 'Usuario no encontrado';
  end if;
  if p_start_date is not null and (p_start_date < v_today - 60 or p_start_date > v_today + 90) then
    raise exception 'La fecha de inicio debe estar entre 60 días atrás y 90 días adelante';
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
    -- Bloquea la promoción para que dos cobros a la vez no pasen los cupos
    select * into v_promo from public.promotions where id = p_promotion_id for update;
    if not found or not v_promo.active or v_today not between v_promo.starts_on and v_promo.ends_on then
      raise exception 'La promoción no está vigente';
    end if;
    if v_promo.max_uses is not null and
       (select count(*) from public.sales where promotion_id = v_promo.id and status = 'active') >= v_promo.max_uses then
      raise exception 'La promoción ya no tiene cupos';
    end if;
    v_restricted := exists (select 1 from public.promotion_plans where promotion_id = v_promo.id);
  end if;

  if p_member_id is not null then
    perform 1 from public.members where id = p_member_id for update;
  end if;

  insert into public.sales (member_id, cashier_id, cash_session_id, subtotal, discount, discount_reason, total, notes,
    idempotency_key, authorization_id)
  values (p_member_id, auth.uid(), v_session, 0, 0, nullif(trim(p_discount_reason), ''), 0, coalesce(trim(p_notes), ''),
    p_idempotency_key, case when p_discount > 0 then p_authorization_id end)
  returning id into v_sale;

  if v_has_plan then
    v_start := coalesce(p_start_date, private.next_start_date(p_member_id));
  end if;
  v_tstart := coalesce(p_start_date, v_today);

  for v_item in select * from jsonb_array_elements(p_items) loop
    if v_item ? 'product_id' then
      select * into v_product from public.products where id = (v_item ->> 'product_id')::uuid;
      if not found or not v_product.active then
        raise exception 'El producto no existe o está inactivo';
      end if;
      v_qty := coalesce((v_item ->> 'quantity')::integer, 1);
      if v_qty < 1 or v_qty > 1000 then
        raise exception 'Cantidad no válida';
      end if;
      insert into public.sale_items (sale_id, item_type, product_id, description, unit_price, quantity, line_total, unit_cost)
      values (v_sale, 'product', v_product.id, v_product.name, v_product.sale_price, v_qty, v_product.sale_price * v_qty,
        v_product.purchase_price)
      returning id into v_item_id;
      v_subtotal := v_subtotal + v_product.sale_price * v_qty;
      if v_product.stock < v_qty then
        v_short := true;
      end if;
      perform private.move_stock(v_product.id, 'sale', -v_qty, '', v_item_id,
        case when v_product.stock < v_qty then p_stock_authorization_id end, null, true);
      continue;
    end if;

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
    if v_promo.id is not null and (not v_restricted or exists (
        select 1 from public.promotion_plans where promotion_id = v_promo.id and plan_id = v_plan.id)) then
      v_applicable := v_applicable + v_plan.price * v_periods;
      if v_promo.kind = 'promo_plan' and v_promo.value < v_plan.price then
        v_promo_discount := v_promo_discount + (v_plan.price - v_promo.value) * v_periods;
      end if;
    end if;

    for i in 1..v_periods loop
      if v_plan.kind = 'tickets' then
        -- Tiquetera: arranca el día elegido (o hoy) y no se encadena con los planes por tiempo
        v_due := public.plan_due_date(v_tstart, v_plan.duration_unit, v_plan.duration_qty);
        insert into public.memberships (member_id, plan_id, plan_name, duration_unit, duration_qty, plan_price,
          counts_as_active, start_date, due_date, source, sale_item_id, created_by, entries_total)
        values (p_member_id, v_plan.id, v_plan.name, v_plan.duration_unit, v_plan.duration_qty, v_plan.price,
          v_plan.counts_as_active, v_tstart, v_due, 'sale', v_item_id, auth.uid(), v_plan.entries);
        v_tstart := v_due;
      elsif v_plan.duration_unit = 'days' and v_plan.duration_qty = 1 then
        insert into public.memberships (member_id, plan_id, plan_name, duration_unit, duration_qty, plan_price,
          counts_as_active, start_date, due_date, source, sale_item_id, created_by)
        values (p_member_id, v_plan.id, v_plan.name, v_plan.duration_unit, v_plan.duration_qty, v_plan.price,
          v_plan.counts_as_active, coalesce(p_start_date, v_today), coalesce(p_start_date, v_today) + 1, 'sale', v_item_id, auth.uid());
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

  if v_short and v_role not in ('owner', 'admin') then
    perform private.consume_authorization(p_stock_authorization_id, 'negative_stock',
      jsonb_build_object('idempotency_key', p_idempotency_key));
  end if;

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
    promotion_name = v_promo.name, promotion_discount = v_promo_discount, total = v_total,
    stock_authorization_id = case when v_short then p_stock_authorization_id end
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
  if p_member_id is null and v_paid < v_total then
    raise exception 'Una venta sin usuario debe pagarse completa';
  end if;
  return v_sale;
end $$;

-- ===================== Inicio: socios activos (incluye pagos adelantados) e ingresos solo para jefes =====================
create or replace function public.dashboard_stats()
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_manager boolean := private.is_manager();
  v_today date := public.today_bogota();
  v_month_start date := date_trunc('month', public.today_bogota())::date;
  v_result jsonb;
begin
  if not private.is_staff() then
    raise exception 'Sin permisos' using errcode = '42501';
  end if;

  select jsonb_build_object(
    'today', v_today,
    'active_members', (
      select count(distinct m.member_id) from public.membership_status m
      where m.status = 'active' and m.counts_as_active and v_today < m.effective_due),
    'active_goal', (select active_members_goal from public.gym_settings where id = 1),
    'income_goal', case when v_manager then (select monthly_income_goal from public.gym_settings where id = 1) end,
    'due_today', (
      select count(*) from (
        select m.member_id, max(m.effective_due) as due from public.membership_status m
        where m.status = 'active' and not (m.duration_unit = 'days' and m.duration_qty = 1)
        group by m.member_id) x
      where x.due = v_today),
    'due_trend', (
      select jsonb_agg(coalesce(c.n, 0) order by g.d)
      from generate_series(v_today, v_today + 6, interval '1 day') as g(d)
      left join (
        select x.due, count(*) as n from (
          select m.member_id, max(m.effective_due) as due from public.membership_status m
          where m.status = 'active' and not (m.duration_unit = 'days' and m.duration_qty = 1)
          group by m.member_id) x
        group by x.due) c on c.due = g.d::date),
    'pending_total', (select coalesce(sum(balance), 0) from public.sale_balances),
    'pending_members', (select count(distinct member_id) from public.sale_balances where balance > 0),
    'pending_trend', (
      select jsonb_agg(coalesce(c.v, 0) order by g.m)
      from generate_series(v_month_start - interval '5 months', v_month_start, interval '1 month') as g(m)
      left join (
        select date_trunc('month', s.sale_date) as m, sum(b.balance) as v
        from public.sales s join public.sale_balances b on b.sale_id = s.id
        group by 1) c on c.m = g.m),
    'income_month', case when v_manager then (
      select coalesce(sum(p.amount), 0) from public.payments p
      join public.sales s on s.id = p.sale_id
      where p.status = 'active' and s.status = 'active' and p.paid_date >= v_month_start and p.paid_date <= v_today) end,
    'income_trend', case when v_manager then (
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

-- ===================== Resumen del día =====================
-- Cantidades por plan/producto sin precios; quiénes pagaron cada línea; el total solo para el Dueño y los Administradores.
create or replace function public.day_summary(p_date date default null)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_date date := coalesce(p_date, public.today_bogota());
  v_manager boolean := private.is_manager();
begin
  if not private.is_staff() then
    raise exception 'Sin permisos' using errcode = '42501';
  end if;
  if v_date > public.today_bogota() or v_date < public.today_bogota() - 400 then
    raise exception 'Fecha no válida';
  end if;
  return jsonb_build_object(
    'date', v_date,
    'lines', coalesce((
      select jsonb_agg(jsonb_build_object('kind', x.item_type, 'name', x.description, 'quantity', x.qty, 'buyers', x.buyers)
        order by x.item_type, x.qty desc, x.description)
      from (
        select i.item_type, i.description, sum(i.quantity)::integer as qty,
          jsonb_agg(jsonb_build_object('sale_id', s.id, 'receipt', s.receipt_number, 'name', coalesce(mb.full_name, 'Sin usuario'),
            'quantity', i.quantity, 'at', s.created_at) order by s.created_at) as buyers
        from public.sale_items i
        join public.sales s on s.id = i.sale_id
        left join public.members mb on mb.id = s.member_id
        where s.status = 'active' and s.sale_date = v_date
        group by i.item_type, i.description) x), '[]'::jsonb),
    'tickets', coalesce((
      select jsonb_agg(jsonb_build_object('name', mb.full_name, 'member_id', mb.id, 'at', t.used_at) order by t.used_at)
      from public.ticket_uses t join public.members mb on mb.id = t.member_id
      where t.status = 'active' and t.used_date = v_date), '[]'::jsonb),
    'guests', coalesce((
      select jsonb_agg(jsonb_build_object('name', g.guest_name, 'host', mb.full_name, 'member_id', mb.id, 'at', g.created_at) order by g.created_at)
      from public.guest_passes g join public.members mb on mb.id = g.member_id
      where g.status = 'active' and g.used_on = v_date), '[]'::jsonb),
    'sales_count', (select count(*) from public.sales where status = 'active' and sale_date = v_date),
    'total_collected', case when v_manager then (
      select coalesce(sum(p.amount), 0) from public.payments p join public.sales s on s.id = p.sale_id
      where p.status = 'active' and s.status = 'active' and p.paid_date = v_date) end,
    'total_sold', case when v_manager then (
      select coalesce(sum(total), 0) from public.sales where status = 'active' and sale_date = v_date) end,
    'by_method', case when v_manager then coalesce((
      select jsonb_agg(jsonb_build_object('name', x.method_name, 'amount', x.v) order by x.v desc)
      from (select p.method_name, sum(p.amount) as v from public.payments p join public.sales s on s.id = p.sale_id
            where p.status = 'active' and s.status = 'active' and p.paid_date = v_date group by p.method_name) x), '[]'::jsonb) end
  );
end $$;

-- ===================== Importar usuarios desde Excel =====================
-- p_rows: [{full_name, phone, document_type, document_number, birth_date, guardian_name, guardian_phone, notes, plan_name, due_date}]
-- Cada fila se procesa por separado: si una falla, las demás siguen.
create or replace function public.import_members(p_rows jsonb)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_row jsonb;
  v_idx integer := 0;
  v_out jsonb := '[]'::jsonb;
  v_name text;
  v_phone text;
  v_doc text;
  v_doc_type text;
  v_birth date;
  v_gphone text;
  v_due date;
  v_plan public.plans;
  v_member uuid;
  v_msg text;
begin
  if not private.is_manager() then
    raise exception 'Solo el Dueño o un Administrador importan usuarios' using errcode = '42501';
  end if;
  if jsonb_typeof(p_rows) <> 'array' then
    raise exception 'Archivo no válido';
  end if;
  if jsonb_array_length(p_rows) > 2000 then
    raise exception 'Máximo 2.000 filas por archivo';
  end if;

  for v_row in select * from jsonb_array_elements(p_rows) loop
    v_idx := v_idx + 1;
    begin
      v_name := regexp_replace(trim(coalesce(v_row ->> 'full_name', '')), '\s+', ' ', 'g');
      v_phone := regexp_replace(coalesce(v_row ->> 'phone', ''), '\D', '', 'g');
      v_doc := nullif(regexp_replace(coalesce(v_row ->> 'document_number', ''), '[^A-Za-z0-9]', '', 'g'), '');
      v_doc_type := nullif(upper(trim(coalesce(v_row ->> 'document_type', ''))), '');
      v_gphone := nullif(regexp_replace(coalesce(v_row ->> 'guardian_phone', ''), '\D', '', 'g'), '');
      v_birth := nullif(v_row ->> 'birth_date', '')::date;
      v_due := nullif(v_row ->> 'due_date', '')::date;
      v_plan := null;

      if length(v_name) < 2 then
        raise exception 'Falta el nombre';
      end if;
      if v_phone !~ '^[0-9]{7,15}$' then
        raise exception 'Teléfono no válido';
      end if;
      if v_doc_type is not null and v_doc_type not in ('CC', 'TI', 'CE', 'PA', 'RC', 'PPT') then
        raise exception 'Tipo de documento no válido (CC, TI, CE, PA, RC o PPT)';
      end if;
      if v_doc is not null and exists (select 1 from public.members where document_number = v_doc) then
        raise exception 'Ya existe un usuario con ese documento';
      end if;
      if exists (select 1 from public.members where phone = v_phone and lower(full_name) = lower(v_name)) then
        raise exception 'Ya existe un usuario con ese nombre y teléfono';
      end if;
      if coalesce(v_row ->> 'plan_name', '') <> '' or v_due is not null then
        if coalesce(v_row ->> 'plan_name', '') = '' or v_due is null then
          raise exception 'Para cargar el plan escribe el plan y la fecha de vencimiento';
        end if;
        select * into v_plan from public.plans where lower(trim(name)) = lower(trim(v_row ->> 'plan_name'));
        if not found then
          raise exception 'No existe el plan "%"', v_row ->> 'plan_name';
        end if;
        if v_due > public.today_bogota() + 400 then
          raise exception 'La fecha de vencimiento está demasiado lejos';
        end if;
      end if;

      insert into public.members (full_name, phone, document_type, document_number, birth_date, guardian_name,
        guardian_phone, notes, created_by)
      values (v_name, v_phone, case when v_doc is null then null else coalesce(v_doc_type, 'CC') end, v_doc, v_birth,
        nullif(trim(coalesce(v_row ->> 'guardian_name', '')), ''), v_gphone, trim(coalesce(v_row ->> 'notes', '')), auth.uid())
      returning id into v_member;

      if v_plan.id is not null then
        insert into public.memberships (member_id, plan_id, plan_name, duration_unit, duration_qty, plan_price,
          counts_as_active, start_date, due_date, source, created_by, entries_total)
        values (v_member, v_plan.id, v_plan.name, v_plan.duration_unit, v_plan.duration_qty, v_plan.price,
          v_plan.counts_as_active, public.plan_start_date(v_due, v_plan.duration_unit, v_plan.duration_qty), v_due,
          'initial_load', auth.uid(), v_plan.entries);
      end if;

      v_out := v_out || jsonb_build_array(jsonb_build_object('row', v_idx, 'ok', true, 'member_id', v_member));
    exception
      when invalid_datetime_format or datetime_field_overflow then
        v_out := v_out || jsonb_build_array(jsonb_build_object('row', v_idx, 'ok', false, 'message', 'Fecha no válida'));
      when check_violation then
        v_out := v_out || jsonb_build_array(jsonb_build_object('row', v_idx, 'ok', false, 'message', 'Datos no válidos (revisa documento, fechas o teléfonos)'));
      when unique_violation then
        v_out := v_out || jsonb_build_array(jsonb_build_object('row', v_idx, 'ok', false, 'message', 'Ya existe un usuario con ese documento'));
      when others then
        get stacked diagnostics v_msg = message_text;
        v_out := v_out || jsonb_build_array(jsonb_build_object('row', v_idx, 'ok', false, 'message', v_msg));
    end;
  end loop;
  return v_out;
end $$;

-- ===================== Permisos =====================
alter table public.ticket_uses enable row level security;
alter table public.guest_passes enable row level security;
alter table public.promotion_plans enable row level security;
revoke all on public.ticket_uses, public.guest_passes, public.promotion_plans, public.membership_status,
  public.member_overview, public.promotion_usage from anon, authenticated;
grant select on public.ticket_uses, public.guest_passes, public.promotion_plans, public.membership_status,
  public.member_overview, public.promotion_usage to authenticated;
create policy ticket_uses_select on public.ticket_uses for select to authenticated using (private.is_staff());
create policy guest_passes_select on public.guest_passes for select to authenticated using (private.is_staff());
create policy promotion_plans_select on public.promotion_plans for select to authenticated using (private.is_staff());

do $$
declare
  f text;
begin
  foreach f in array array[
    'public.decide_authorization(uuid, boolean)',
    'private.next_start_date(uuid)',
    'public.use_ticket(uuid, uuid)',
    'public.void_ticket_use(uuid, text)',
    'public.register_guest(uuid, text, text)',
    'public.void_guest_pass(uuid, text)',
    'public.save_promotion(uuid, text, text, numeric, date, date, boolean, integer, uuid[])',
    'public.create_sale(uuid, uuid, jsonb, jsonb, numeric, text, text, uuid, uuid, uuid, date)',
    'public.dashboard_stats()',
    'public.day_summary(date)',
    'public.import_members(jsonb)'
  ] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;
