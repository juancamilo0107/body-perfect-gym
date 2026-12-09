-- Fase 6: productos e inventario. Los productos se venden por la misma caja,
-- solos o en la misma venta que un plan.

create table public.products (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) > 0),
  purchase_price numeric(12,2) not null default 0 check (purchase_price >= 0),
  sale_price numeric(12,2) not null check (sale_price >= 0),
  stock integer not null default 0,
  min_stock integer not null default 0 check (min_stock >= 0),
  active boolean not null default true,
  created_by uuid references public.profiles (id) default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index products_name_unique on public.products (lower(trim(name)));
create trigger products_updated_at before update on public.products
  for each row execute function public.set_updated_at();
create trigger audit_products after insert or update or delete on public.products
  for each row execute function public.audit_trigger();

-- Movimientos de inventario: la única forma de cambiar el stock
create table public.inventory_movements (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references public.products (id),
  kind text not null check (kind in ('purchase', 'sale', 'sale_void', 'waste', 'adjustment')),
  quantity integer not null check (quantity <> 0),          -- positivo entra, negativo sale
  unit_cost numeric(12,2) not null default 0,               -- costo de compra en ese momento
  stock_after integer not null,
  reason text not null default '',
  sale_item_id uuid references public.sale_items (id),
  authorization_id uuid references public.authorizations (id),
  idempotency_key uuid unique,
  created_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now()
);
create index inventory_movements_product on public.inventory_movements (product_id, created_at desc);
create trigger audit_inventory_movements after insert or update or delete on public.inventory_movements
  for each row execute function public.audit_trigger();

alter table public.sale_items
  add constraint sale_items_product_fk foreign key (product_id) references public.products (id),
  add constraint sale_items_product check (item_type <> 'product' or product_id is not null),
  add column unit_cost numeric(12,2) not null default 0;   -- costo del producto al venderlo (ganancia)

alter table public.authorizations drop constraint authorizations_action_check;
alter table public.authorizations add constraint authorizations_action_check
  check (action in ('discount', 'void_sale', 'void_payment', 'freeze', 'negative_stock'));

alter table public.sales add column stock_authorization_id uuid references public.authorizations (id);

-- Permisos: el stock no se toca directo; solo nombre, precios, mínimo y estado
alter table public.products enable row level security;
alter table public.inventory_movements enable row level security;
revoke all on public.products, public.inventory_movements from anon, authenticated;
grant select on public.products, public.inventory_movements to authenticated;
grant insert (name, purchase_price, sale_price, min_stock, active) on public.products to authenticated;
grant update (name, purchase_price, sale_price, min_stock, active) on public.products to authenticated;
create policy products_select on public.products for select to authenticated using (private.is_staff());
create policy products_insert on public.products for insert to authenticated with check (private.is_manager() and stock = 0);
create policy products_update on public.products for update to authenticated using (private.is_manager()) with check (private.is_manager());
create policy inventory_movements_select on public.inventory_movements for select to authenticated using (private.is_staff());

-- Mueve el stock y deja el movimiento
create or replace function private.move_stock(p_product_id uuid, p_kind text, p_qty integer, p_reason text,
  p_sale_item_id uuid, p_authorization_id uuid, p_key uuid, p_allow_negative boolean)
returns integer
language plpgsql security definer
set search_path = ''
as $$
declare
  v_p public.products;
  v_new integer;
begin
  select * into v_p from public.products where id = p_product_id for update;
  if not found then
    raise exception 'Producto no encontrado';
  end if;
  v_new := v_p.stock + p_qty;
  if v_new < 0 and not p_allow_negative then
    raise exception 'No hay suficiente stock de % (hay %)', v_p.name, v_p.stock;
  end if;
  update public.products set stock = v_new where id = p_product_id;
  insert into public.inventory_movements (product_id, kind, quantity, unit_cost, stock_after, reason, sale_item_id,
    authorization_id, idempotency_key, created_by)
  values (p_product_id, p_kind, p_qty, v_p.purchase_price, v_new, coalesce(trim(p_reason), ''), p_sale_item_id,
    p_authorization_id, p_key, auth.uid());
  return v_new;
end $$;

-- Compra (entrada). Actualiza el precio de compra con el costo nuevo.
create or replace function public.register_purchase(p_idempotency_key uuid, p_product_id uuid, p_quantity integer,
  p_unit_cost numeric, p_notes text default '')
returns integer
language plpgsql security definer
set search_path = ''
as $$
begin
  if not private.is_manager() then
    raise exception 'Solo el Dueño o un Administrador registran compras' using errcode = '42501';
  end if;
  if exists (select 1 from public.inventory_movements where idempotency_key = p_idempotency_key) then
    return (select stock from public.products where id = p_product_id);
  end if;
  if p_quantity is null or p_quantity < 1 then
    raise exception 'La cantidad debe ser mayor que cero';
  end if;
  if p_unit_cost is null or p_unit_cost < 0 then
    raise exception 'El costo no puede ser negativo';
  end if;
  update public.products set purchase_price = round(p_unit_cost, 2) where id = p_product_id;
  return private.move_stock(p_product_id, 'purchase', p_quantity, p_notes, null, null, p_idempotency_key, false);
end $$;

-- Merma (vencido, dañado, consumo interno). Cualquier persona del personal, con motivo.
create or replace function public.register_waste(p_idempotency_key uuid, p_product_id uuid, p_quantity integer, p_reason text)
returns integer
language plpgsql security definer
set search_path = ''
as $$
begin
  if private.current_app_role() is null then
    raise exception 'Sin permisos' using errcode = '42501';
  end if;
  if exists (select 1 from public.inventory_movements where idempotency_key = p_idempotency_key) then
    return (select stock from public.products where id = p_product_id);
  end if;
  if p_quantity is null or p_quantity < 1 then
    raise exception 'La cantidad debe ser mayor que cero';
  end if;
  if coalesce(trim(p_reason), '') = '' then
    raise exception 'Escribe el motivo de la merma';
  end if;
  return private.move_stock(p_product_id, 'waste', -p_quantity, p_reason, null, null, p_idempotency_key, false);
end $$;

-- Ajuste por conteo físico: deja el stock en la cantidad contada
create or replace function public.adjust_stock(p_idempotency_key uuid, p_product_id uuid, p_counted integer, p_reason text)
returns integer
language plpgsql security definer
set search_path = ''
as $$
declare
  v_stock integer;
begin
  if not private.is_manager() then
    raise exception 'Solo el Dueño o un Administrador ajustan inventario' using errcode = '42501';
  end if;
  if exists (select 1 from public.inventory_movements where idempotency_key = p_idempotency_key) then
    return (select stock from public.products where id = p_product_id);
  end if;
  if p_counted is null or p_counted < 0 then
    raise exception 'La cantidad contada no puede ser negativa';
  end if;
  if coalesce(trim(p_reason), '') = '' then
    raise exception 'Escribe el motivo del ajuste';
  end if;
  select stock into v_stock from public.products where id = p_product_id;
  if not found then
    raise exception 'Producto no encontrado';
  end if;
  if p_counted = v_stock then
    raise exception 'El conteo es igual al stock actual; no hay nada que ajustar';
  end if;
  return private.move_stock(p_product_id, 'adjustment', p_counted - v_stock, p_reason, null, null, p_idempotency_key, false);
end $$;

-- Anular venta: también devuelve los productos al inventario
create or replace function private.do_void_sale(p_sale_id uuid, p_reason text, p_actor uuid)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_sale public.sales;
  v_item record;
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
  for v_item in select id, product_id, quantity from public.sale_items where sale_id = p_sale_id and item_type = 'product' loop
    perform private.move_stock(v_item.product_id, 'sale_void', v_item.quantity, 'Venta anulada: ' || trim(p_reason),
      v_item.id, null, null, true);
  end loop;
end $$;

-- Aprobar "vender sin stock" funciona igual que un descuento: queda aprobada y se usa al cobrar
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

-- Cobro: planes y/o productos.
-- p_items: [{"plan_id": uuid, "periods": n}] o [{"product_id": uuid, "quantity": n}]
drop function public.create_sale(uuid, uuid, jsonb, jsonb, numeric, text, text, uuid, uuid);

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
  p_stock_authorization_id uuid default null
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
  v_product public.products;
  v_promo public.promotions;
  v_method public.payment_methods;
  v_periods integer;
  v_qty integer;
  v_item_id uuid;
  v_start date;
  v_due date;
  v_has_plan boolean := false;
  v_short boolean := false;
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
    raise exception 'Escoge el socio para cobrar un plan';
  end if;
  if p_member_id is not null and not exists (select 1 from public.members where id = p_member_id) then
    raise exception 'Socio no encontrado';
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

  if p_member_id is not null then
    perform 1 from public.members where id = p_member_id for update;
  end if;

  insert into public.sales (member_id, cashier_id, cash_session_id, subtotal, discount, discount_reason, total, notes,
    idempotency_key, authorization_id)
  values (p_member_id, auth.uid(), v_session, 0, 0, nullif(trim(p_discount_reason), ''), 0, coalesce(trim(p_notes), ''),
    p_idempotency_key, case when p_discount > 0 then p_authorization_id end)
  returning id into v_sale;

  if v_has_plan then
    v_start := private.next_start_date(p_member_id);
  end if;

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

  -- Vender más de lo que hay en stock necesita autorización (el Dueño y el Administrador ya la tienen)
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
  -- Sin socio no puede quedar saldo pendiente: no habría a quién cobrarle
  if p_member_id is null and v_paid < v_total then
    raise exception 'Una venta sin socio debe pagarse completa';
  end if;
  return v_sale;
end $$;

do $$
declare
  f text;
begin
  foreach f in array array[
    'private.move_stock(uuid, text, integer, text, uuid, uuid, uuid, boolean)',
    'public.register_purchase(uuid, uuid, integer, numeric, text)',
    'public.register_waste(uuid, uuid, integer, text)',
    'public.adjust_stock(uuid, uuid, integer, text)',
    'public.create_sale(uuid, uuid, jsonb, jsonb, numeric, text, text, uuid, uuid, uuid)'
  ] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;
