-- Fase 3: ventas, ítems, pagos (abonos) y membresías generadas desde el cobro

create type public.sale_item_type as enum ('plan', 'product');

create table public.sales (
  id uuid primary key default gen_random_uuid(),
  receipt_number bigint generated always as identity unique,
  member_id uuid references public.members (id),
  cashier_id uuid not null references public.profiles (id),
  cash_session_id uuid,                -- turno de caja (Fase 5)
  sale_date date not null default public.today_bogota(),
  subtotal numeric(12,2) not null check (subtotal >= 0),
  discount numeric(12,2) not null default 0 check (discount >= 0),
  discount_reason text,
  total numeric(12,2) not null check (total >= 0),
  notes text not null default '',
  status public.record_status not null default 'active',
  void_reason text,
  voided_at timestamptz,
  voided_by uuid references public.profiles (id),
  idempotency_key uuid not null unique,
  created_at timestamptz not null default now(),
  constraint sales_total check (total = subtotal - discount),
  constraint sales_void check (
    (status = 'active' and voided_at is null)
    or (status = 'voided' and voided_at is not null and length(trim(coalesce(void_reason, ''))) > 0)
  )
);
create index sales_member on public.sales (member_id, created_at desc);
create index sales_date on public.sales (sale_date);

create table public.sale_items (
  id uuid primary key default gen_random_uuid(),
  sale_id uuid not null references public.sales (id),
  item_type public.sale_item_type not null,
  plan_id uuid references public.plans (id),
  product_id uuid,                     -- productos (Fase 6)
  description text not null,           -- copia fija del nombre
  duration_unit public.duration_unit,  -- copia fija de la duración (planes)
  duration_qty integer,
  counts_as_active boolean,
  unit_price numeric(12,2) not null check (unit_price >= 0),
  quantity integer not null check (quantity between 1 and 1000),
  line_total numeric(12,2) not null check (line_total = unit_price * quantity),
  created_at timestamptz not null default now(),
  constraint sale_items_plan check (item_type <> 'plan' or (plan_id is not null and duration_unit is not null and duration_qty is not null))
);
create index sale_items_sale on public.sale_items (sale_id);

alter table public.memberships
  add constraint memberships_sale_item_fk foreign key (sale_item_id) references public.sale_items (id);
create index memberships_sale_item on public.memberships (sale_item_id);

create table public.payments (
  id uuid primary key default gen_random_uuid(),
  sale_id uuid not null references public.sales (id),
  payment_method_id uuid not null references public.payment_methods (id),
  method_name text not null,           -- copia fija
  is_cash boolean not null,            -- copia fija: entra o no al conteo de caja
  amount numeric(12,2) not null check (amount > 0),
  is_installment boolean not null default false,  -- abono posterior a la venta
  received_by uuid not null references public.profiles (id),
  cash_session_id uuid,                -- turno de caja (Fase 5)
  paid_at timestamptz not null default now(),
  paid_date date not null default public.today_bogota(),
  status public.record_status not null default 'active',
  void_reason text,
  voided_at timestamptz,
  voided_by uuid references public.profiles (id),
  idempotency_key uuid unique,
  constraint payments_void check (
    (status = 'active' and voided_at is null)
    or (status = 'voided' and voided_at is not null and length(trim(coalesce(void_reason, ''))) > 0)
  )
);
create index payments_sale on public.payments (sale_id);
create index payments_date on public.payments (paid_date);

create trigger audit_sales after insert or update or delete on public.sales
  for each row execute function public.audit_trigger();
create trigger audit_sale_items after insert or update or delete on public.sale_items
  for each row execute function public.audit_trigger();
create trigger audit_payments after insert or update or delete on public.payments
  for each row execute function public.audit_trigger();

-- Saldo de una venta: total − pagos activos (0 si está anulada)
create or replace view public.sale_balances
with (security_invoker = true)
as
select s.id as sale_id,
  s.member_id,
  s.total,
  coalesce(sum(p.amount) filter (where p.status = 'active'), 0)::numeric(12,2) as paid,
  case when s.status = 'active'
    then (s.total - coalesce(sum(p.amount) filter (where p.status = 'active'), 0))::numeric(12,2)
    else 0::numeric(12,2) end as balance
from public.sales s
left join public.payments p on p.sale_id = s.id
group by s.id;

-- ===== Funciones de negocio =====

-- Inicio de la próxima membresía de un socio:
-- renovación anticipada → arranca en el due_date de la vigente (o de la última encadenada);
-- renovación tardía o primera vez → arranca hoy.
create or replace function private.next_start_date(p_member_id uuid)
returns date
language sql stable security definer
set search_path = ''
as $$
  select greatest(public.today_bogota(), coalesce(max(m.due_date), public.today_bogota()))
  from public.memberships m
  where m.member_id = p_member_id and m.status = 'active' and m.due_date > public.today_bogota()
$$;

-- Registra un cobro completo: ítems, membresías encadenadas y pagos, en una sola transacción.
-- p_items: [{"plan_id": uuid, "periods": n}]   p_payments: [{"method_id": uuid, "amount": n}]
create or replace function public.create_sale(
  p_idempotency_key uuid,
  p_member_id uuid,
  p_items jsonb,
  p_payments jsonb default '[]'::jsonb,
  p_discount numeric default 0,
  p_discount_reason text default null,
  p_notes text default ''
)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_role public.app_role := private.current_app_role();
  v_sale uuid;
  v_item jsonb;
  v_pay jsonb;
  v_plan public.plans;
  v_method public.payment_methods;
  v_periods integer;
  v_item_id uuid;
  v_start date;
  v_due date;
  v_subtotal numeric(12,2) := 0;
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

  -- Sin cobros dobles: si ya existe, devolver la misma venta
  select id into v_sale from public.sales where idempotency_key = p_idempotency_key;
  if found then
    return v_sale;
  end if;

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
  if p_discount > 0 and v_role not in ('owner', 'admin') then
    raise exception 'Los descuentos necesitan autorización del dueño';
  end if;
  if p_discount > 0 and coalesce(trim(p_discount_reason), '') = '' then
    raise exception 'Escribe el motivo del descuento';
  end if;

  -- Serializa los cobros del mismo socio para encadenar bien las fechas
  perform 1 from public.members where id = p_member_id for update;

  insert into public.sales (member_id, cashier_id, subtotal, discount, discount_reason, total, notes, idempotency_key)
  values (p_member_id, auth.uid(), 0, 0, nullif(trim(p_discount_reason), ''), 0, coalesce(trim(p_notes), ''), p_idempotency_key)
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

    for i in 1..v_periods loop
      -- El plan Día vale solo el día del pago
      if v_plan.duration_unit = 'days' and v_plan.duration_qty = 1 then
        v_due := public.today_bogota() + 1;
        insert into public.memberships (member_id, plan_id, plan_name, duration_unit, duration_qty, plan_price,
          counts_as_active, start_date, due_date, source, sale_item_id, created_by)
        values (p_member_id, v_plan.id, v_plan.name, v_plan.duration_unit, v_plan.duration_qty, v_plan.price,
          v_plan.counts_as_active, public.today_bogota(), v_due, 'sale', v_item_id, auth.uid());
      else
        v_due := public.plan_due_date(v_start, v_plan.duration_unit, v_plan.duration_qty);
        insert into public.memberships (member_id, plan_id, plan_name, duration_unit, duration_qty, plan_price,
          counts_as_active, start_date, due_date, source, sale_item_id, created_by)
        values (p_member_id, v_plan.id, v_plan.name, v_plan.duration_unit, v_plan.duration_qty, v_plan.price,
          v_plan.counts_as_active, v_start, v_due, 'sale', v_item_id, auth.uid());
        v_start := v_due;  -- pago adelantado: membresías encadenadas
      end if;
    end loop;
  end loop;

  if p_discount > v_subtotal then
    raise exception 'El descuento no puede ser mayor que el valor de la venta';
  end if;
  v_total := v_subtotal - p_discount;
  update public.sales set subtotal = v_subtotal, discount = p_discount, total = v_total where id = v_sale;

  if jsonb_typeof(coalesce(p_payments, '[]'::jsonb)) <> 'array' then
    raise exception 'Pagos no válidos';
  end if;
  for v_pay in select * from jsonb_array_elements(coalesce(p_payments, '[]'::jsonb)) loop
    v_amount := (v_pay ->> 'amount')::numeric;
    if v_amount is null or v_amount <= 0 then
      raise exception 'Cada pago debe ser mayor que cero';
    end if;
    if v_amount <> round(v_amount, 2) then
      raise exception 'Valor de pago no válido';
    end if;
    select * into v_method from public.payment_methods where id = (v_pay ->> 'method_id')::uuid;
    if not found or not v_method.active then
      raise exception 'Método de pago no válido o inactivo';
    end if;
    insert into public.payments (sale_id, payment_method_id, method_name, is_cash, amount, received_by)
    values (v_sale, v_method.id, v_method.name, v_method.is_cash, v_amount, auth.uid());
    v_paid := v_paid + v_amount;
  end loop;

  if v_paid > v_total then
    raise exception 'Los pagos (%) superan el total de la venta (%)', v_paid, v_total;
  end if;

  return v_sale;
end $$;

-- Abono a una venta con saldo pendiente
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

  insert into public.payments (sale_id, payment_method_id, method_name, is_cash, amount, is_installment, received_by, idempotency_key)
  values (p_sale_id, v_method.id, v_method.name, v_method.is_cash, p_amount, true, auth.uid(), p_idempotency_key)
  returning id into v_id;
  return v_id;
end $$;

-- Anular una venta: deja sin efecto sus membresías y sus pagos. Nada se borra.
create or replace function public.void_sale(p_sale_id uuid, p_reason text)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_sale public.sales;
begin
  if not private.is_manager() then
    raise exception 'Las anulaciones necesitan autorización del dueño' using errcode = '42501';
  end if;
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

  update public.sales
    set status = 'voided', void_reason = trim(p_reason), voided_at = now(), voided_by = auth.uid()
    where id = p_sale_id;
  update public.payments
    set status = 'voided', void_reason = 'Venta anulada: ' || trim(p_reason), voided_at = now(), voided_by = auth.uid()
    where sale_id = p_sale_id and status = 'active';
  update public.memberships
    set status = 'voided', void_reason = 'Venta anulada: ' || trim(p_reason), voided_at = now(), voided_by = auth.uid()
    where sale_item_id in (select id from public.sale_items where sale_id = p_sale_id) and status = 'active';
end $$;

-- Anular un pago o abono registrado por error (la venta sigue y el saldo vuelve a subir)
create or replace function public.void_payment(p_payment_id uuid, p_reason text)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_pay public.payments;
begin
  if not private.is_manager() then
    raise exception 'Las anulaciones necesitan autorización del dueño' using errcode = '42501';
  end if;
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
  update public.payments
    set status = 'voided', void_reason = trim(p_reason), voided_at = now(), voided_by = auth.uid()
    where id = p_payment_id;
end $$;

-- ===== Vista del socio con saldo real =====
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
  coalesce(bal.balance, 0)::numeric(12,2) as balance
from public.members mb
left join cur on cur.member_id = mb.id
left join last_due ld on ld.member_id = mb.id
left join last_plan lp on lp.member_id = mb.id
left join bal on bal.member_id = mb.id;

-- ===== Permisos =====
revoke all on public.sales, public.sale_items, public.payments, public.sale_balances from anon, authenticated;
grant select on public.sales, public.sale_items, public.payments, public.sale_balances to authenticated;
grant select on public.member_overview to authenticated;

alter table public.sales enable row level security;
alter table public.sale_items enable row level security;
alter table public.payments enable row level security;

-- Solo lectura: el dinero entra únicamente por las funciones SQL
create policy sales_select on public.sales for select to authenticated using (private.is_staff());
create policy sale_items_select on public.sale_items for select to authenticated using (private.is_staff());
create policy payments_select on public.payments for select to authenticated using (private.is_staff());

revoke all on function private.next_start_date(uuid) from public, anon;
grant execute on function private.next_start_date(uuid) to authenticated;
revoke all on function public.create_sale(uuid, uuid, jsonb, jsonb, numeric, text, text) from public, anon;
revoke all on function public.add_payment(uuid, uuid, uuid, numeric) from public, anon;
revoke all on function public.void_sale(uuid, text) from public, anon;
revoke all on function public.void_payment(uuid, text) from public, anon;
grant execute on function public.create_sale(uuid, uuid, jsonb, jsonb, numeric, text, text) to authenticated;
grant execute on function public.add_payment(uuid, uuid, uuid, numeric) to authenticated;
grant execute on function public.void_sale(uuid, text) to authenticated;
grant execute on function public.void_payment(uuid, text) to authenticated;
