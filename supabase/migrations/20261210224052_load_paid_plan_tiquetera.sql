-- Plan ya pagado antes del sistema, con el medio y el valor recibidos (cuentan en los totales por medio de pago)
create or replace function public.load_paid_plan(
  p_idempotency_key uuid,
  p_member_id uuid,
  p_plan_id uuid,
  p_due_date date,
  p_method_id uuid default null,
  p_amount numeric default 0,
  p_paid_on date default null
)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_today date := public.today_bogota();
  v_paid_on date := coalesce(p_paid_on, public.today_bogota());
  v_plan public.plans;
  v_method public.payment_methods;
  v_sale uuid;
  v_item uuid;
begin
  if not private.is_manager() then
    raise exception 'Solo el Dueño o un Administrador cargan planes ya pagados' using errcode = '42501';
  end if;
  if not (select initial_load_enabled from public.gym_settings where id = 1) then
    raise exception 'La carga inicial está desactivada';
  end if;
  select id into v_sale from public.sales where idempotency_key = p_idempotency_key;
  if found then
    return v_sale;
  end if;
  if not exists (select 1 from public.members where id = p_member_id) then
    raise exception 'El usuario no existe';
  end if;
  select * into v_plan from public.plans where id = p_plan_id;
  if not found then
    raise exception 'Plan no encontrado';
  end if;
  if p_due_date is null then
    raise exception 'Falta la fecha de vencimiento';
  end if;
  if p_due_date > v_today + 400 then
    raise exception 'La fecha de vencimiento está demasiado lejos';
  end if;
  if coalesce(p_amount, 0) < 0 then
    raise exception 'El valor no puede ser negativo';
  end if;
  if v_paid_on > v_today or v_paid_on < v_today - 120 then
    raise exception 'La fecha del pago debe estar entre hoy y 120 días atrás';
  end if;

  if coalesce(p_amount, 0) > 0 then
    select * into v_method from public.payment_methods where id = p_method_id and active;
    if not found then
      raise exception 'Escoge el medio de pago';
    end if;
    insert into public.sales (member_id, cashier_id, cash_session_id, sale_date, subtotal, discount, total, notes, idempotency_key)
    values (p_member_id, auth.uid(), null, v_paid_on, p_amount, 0, p_amount, 'Pago anterior al sistema (carga inicial)', p_idempotency_key)
    returning id into v_sale;
    insert into public.sale_items (sale_id, item_type, plan_id, description, duration_unit, duration_qty,
      counts_as_active, unit_price, quantity, line_total)
    values (v_sale, 'plan', v_plan.id, v_plan.name, v_plan.duration_unit, v_plan.duration_qty,
      v_plan.counts_as_active, p_amount, 1, p_amount)
    returning id into v_item;
    insert into public.payments (sale_id, payment_method_id, method_name, is_cash, amount, received_by, cash_session_id,
      paid_date, idempotency_key)
    values (v_sale, v_method.id, v_method.name, v_method.is_cash, p_amount, auth.uid(), null, v_paid_on, p_idempotency_key);
  end if;

  insert into public.memberships (member_id, plan_id, plan_name, duration_unit, duration_qty, plan_price,
    counts_as_active, start_date, due_date, source, sale_item_id, created_by, entries_total)
  values (p_member_id, v_plan.id, v_plan.name, v_plan.duration_unit, v_plan.duration_qty, v_plan.price,
    v_plan.counts_as_active, public.plan_start_date(p_due_date, v_plan.duration_unit, v_plan.duration_qty), p_due_date,
    'initial_load', v_item, auth.uid(), v_plan.entries);

  return coalesce(v_sale, p_member_id);
end $$;

revoke all on function public.load_paid_plan(uuid, uuid, uuid, date, uuid, numeric, date) from public, anon;
grant execute on function public.load_paid_plan(uuid, uuid, uuid, date, uuid, numeric, date) to authenticated;

-- delete_member: los planes cargados con pago también tienen venta; se mantiene el bloqueo por cobros.

-- Tiquetera: 15 entradas, vence a los 2 meses
insert into public.plans (name, description, duration_unit, duration_qty, price, includes_coaching, counts_as_active, sort_order, kind, entries)
select 'Tiquetera sin asesoría', '15 entradas para usar en 2 meses', 'months', 2, 60000, false, true, 13, 'tickets', 15
where not exists (select 1 from public.plans where name = 'Tiquetera sin asesoría');
insert into public.plans (name, description, duration_unit, duration_qty, price, includes_coaching, counts_as_active, sort_order, kind, entries)
select 'Tiquetera con asesoría', '15 entradas para usar en 2 meses', 'months', 2, 80000, true, true, 14, 'tickets', 15
where not exists (select 1 from public.plans where name = 'Tiquetera con asesoría');
