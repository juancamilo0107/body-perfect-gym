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
  -- Sin usuario solo se puede cobrar el pase de un día (visitantes) y productos
  if p_member_id is null and exists (
    select 1 from jsonb_array_elements(p_items) e join public.plans pl on pl.id = (e ->> 'plan_id')::uuid
    where e ? 'plan_id' and not (pl.kind = 'time' and pl.duration_unit = 'days' and pl.duration_qty = 1)) then
    raise exception 'Escoge el usuario para cobrar este plan (sin usuario solo se cobra el día)';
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

  if v_has_plan and p_member_id is not null then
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
      if p_member_id is null then
        null; -- Visitante del día: queda la venta, sin membresía
      elsif v_plan.kind = 'tickets' then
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
