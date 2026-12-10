-- Fase 8: gastos, ganancia neta e historial mensual

-- Solo el dueño crea o cambia categorías de gasto
drop policy expense_categories_insert on public.expense_categories;
drop policy expense_categories_update on public.expense_categories;
create policy expense_categories_insert on public.expense_categories for insert to authenticated
  with check (private.current_app_role() = 'owner');
create policy expense_categories_update on public.expense_categories for update to authenticated
  using (private.current_app_role() = 'owner') with check (private.current_app_role() = 'owner');

-- ===== Registrar gasto =====
create or replace function public.add_expense(
  p_idempotency_key uuid, p_date date, p_category_id uuid, p_amount numeric, p_description text default '')
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_cat public.expense_categories;
  v_id uuid;
begin
  if not private.is_manager() then
    raise exception 'Solo el dueño o el administrador registran gastos' using errcode = '42501';
  end if;
  if p_idempotency_key is null then
    raise exception 'Falta la llave de la operación';
  end if;
  select id into v_id from public.expenses where idempotency_key = p_idempotency_key;
  if found then
    return v_id;
  end if;
  if p_date is null then
    raise exception 'Escribe la fecha del gasto';
  end if;
  if p_date > public.today_bogota() then
    raise exception 'La fecha del gasto no puede ser futura';
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'El valor debe ser mayor que cero';
  end if;
  if p_amount <> round(p_amount, 2) then
    raise exception 'El valor tiene demasiados decimales';
  end if;
  select * into v_cat from public.expense_categories where id = p_category_id;
  if not found or not v_cat.active then
    raise exception 'Elige una categoría activa';
  end if;

  insert into public.expenses (expense_date, category_id, category_name, amount, description, source,
    idempotency_key, created_by)
  values (p_date, v_cat.id, v_cat.name, p_amount, trim(coalesce(p_description, '')), 'manual',
    p_idempotency_key, auth.uid())
  returning id into v_id;
  return v_id;
end $$;

-- ===== Anular gasto (los de nómina se anulan anulando la nómina) =====
create or replace function public.void_expense(p_id uuid, p_reason text)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_exp public.expenses;
begin
  if not private.is_manager() then
    raise exception 'Solo el dueño o el administrador anulan gastos' using errcode = '42501';
  end if;
  if length(trim(coalesce(p_reason, ''))) = 0 then
    raise exception 'Escribe el motivo de la anulación';
  end if;
  select * into v_exp from public.expenses where id = p_id for update;
  if not found then
    raise exception 'El gasto no existe';
  end if;
  if v_exp.status <> 'active' then
    raise exception 'El gasto ya estaba anulado';
  end if;
  if v_exp.source = 'payroll' then
    raise exception 'Este gasto viene de una nómina: anula la nómina en Entrenadores';
  end if;
  update public.expenses set status = 'voided', void_reason = trim(p_reason), voided_at = now(), voided_by = auth.uid()
  where id = p_id;
end $$;

-- ===== Ganancia de un rango =====
-- Ingresos: abonos recibidos en el rango (ventas no anuladas).
-- Costo de lo vendido: costo de compra guardado en cada producto vendido en el rango.
-- Gastos: gastos activos con fecha en el rango.
create or replace function private.finance_range(p_from date, p_to date)
returns jsonb
language sql stable security definer
set search_path = ''
as $$
  with inc as (
    select coalesce(sum(p.amount), 0) as v from public.payments p
    join public.sales s on s.id = p.sale_id
    where p.status = 'active' and s.status = 'active' and p.paid_date between p_from and p_to),
  cogs as (
    select coalesce(sum(i.unit_cost * i.quantity), 0) as v from public.sale_items i
    join public.sales s on s.id = i.sale_id
    where s.status = 'active' and i.item_type = 'product' and s.sale_date between p_from and p_to),
  exp as (
    select coalesce(sum(e.amount), 0) as v from public.expenses e
    where e.status = 'active' and e.expense_date between p_from and p_to)
  select jsonb_build_object(
    'income', (select v from inc),
    'cogs', (select v from cogs),
    'expenses', (select v from exp),
    'profit', (select v from inc) - (select v from cogs) - (select v from exp))
$$;

create or replace function public.finance_summary(p_from date, p_to date)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_result jsonb;
begin
  if not private.is_manager() then
    raise exception 'Sin permisos' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_from > p_to then
    raise exception 'Revisa las fechas del rango';
  end if;
  if p_to - p_from > 3660 then
    raise exception 'El rango no puede pasar de 10 años';
  end if;

  v_result := private.finance_range(p_from, p_to) || jsonb_build_object(
    'by_category', coalesce((
      select jsonb_agg(jsonb_build_object('name', x.category_name, 'amount', x.v) order by x.v desc)
      from (select e.category_name, sum(e.amount) as v from public.expenses e
            where e.status = 'active' and e.expense_date between p_from and p_to
            group by e.category_name) x), '[]'::jsonb),
    'by_method', coalesce((
      select jsonb_agg(jsonb_build_object('name', x.method_name, 'amount', x.v) order by x.v desc)
      from (select p.method_name, sum(p.amount) as v from public.payments p
            join public.sales s on s.id = p.sale_id
            where p.status = 'active' and s.status = 'active' and p.paid_date between p_from and p_to
            group by p.method_name) x), '[]'::jsonb),
    'product_sales', (
      select coalesce(sum(i.line_total), 0) from public.sale_items i
      join public.sales s on s.id = i.sale_id
      where s.status = 'active' and i.item_type = 'product' and s.sale_date between p_from and p_to),
    'new_members', (
      select count(*) from public.members m
      where (m.created_at at time zone 'America/Bogota')::date between p_from and p_to));
  return v_result;
end $$;

-- ===== Historial mensual con metas =====
create or replace function public.finance_monthly(p_months integer default 12)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_month date := date_trunc('month', public.today_bogota())::date;
  v_n integer := least(greatest(coalesce(p_months, 12), 1), 36);
  v_rows jsonb := '[]'::jsonb;
  v_start date;
  v_end date;
  v_active integer;
  i integer;
begin
  if not private.is_manager() then
    raise exception 'Sin permisos' using errcode = '42501';
  end if;
  for i in 0 .. v_n - 1 loop
    v_start := (v_month - make_interval(months => i))::date;
    v_end := least((v_start + interval '1 month' - interval '1 day')::date, public.today_bogota());
    -- Socios activos al cierre del mes (o hoy, si es el mes en curso)
    select count(distinct m.member_id) into v_active from public.memberships m
    where m.status = 'active' and m.counts_as_active and m.start_date <= v_end and v_end < m.due_date;
    v_rows := v_rows || jsonb_build_array(private.finance_range(v_start, v_end) || jsonb_build_object(
      'month', v_start,
      'active_members', v_active,
      'new_members', (select count(*) from public.members mb
        where (mb.created_at at time zone 'America/Bogota')::date between v_start and v_end)));
  end loop;
  return jsonb_build_object(
    'months', v_rows,
    'income_goal', (select monthly_income_goal from public.gym_settings where id = 1),
    'active_goal', (select active_members_goal from public.gym_settings where id = 1));
end $$;

revoke all on function public.add_expense(uuid, date, uuid, numeric, text) from public, anon;
revoke all on function public.void_expense(uuid, text) from public, anon;
revoke all on function public.finance_summary(date, date) from public, anon;
revoke all on function public.finance_monthly(integer) from public, anon;
revoke all on function private.finance_range(date, date) from public, anon;
grant execute on function public.add_expense(uuid, date, uuid, numeric, text) to authenticated;
grant execute on function public.void_expense(uuid, text) to authenticated;
grant execute on function public.finance_summary(date, date) to authenticated;
grant execute on function public.finance_monthly(integer) to authenticated;
grant execute on function private.finance_range(date, date) to authenticated;
