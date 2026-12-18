-- Eliminar usuarios cuyos cobros están todos anulados, y cambiar el plan de una membresía mal registrada
create or replace function public.delete_member(p_member_id uuid)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_member public.members;
begin
  if not private.is_manager() then
    raise exception 'Solo el Dueño o un Administrador eliminan usuarios' using errcode = '42501';
  end if;
  select * into v_member from public.members where id = p_member_id for update;
  if not found then
    raise exception 'El usuario no existe';
  end if;
  if exists (select 1 from public.sales where member_id = p_member_id and status = 'active') then
    raise exception 'No se puede eliminar: tiene cobros activos. Anula los cobros primero si fueron un error.';
  end if;
  if exists (select 1 from public.memberships where member_id = p_member_id and source <> 'initial_load' and status = 'active')
    or exists (select 1 from public.ticket_uses where member_id = p_member_id and status = 'active')
    or exists (select 1 from public.guest_passes where member_id = p_member_id)
    or exists (select 1 from public.member_freezes where member_id = p_member_id)
    or exists (select 1 from public.raffles where winner_member_id = p_member_id) then
    raise exception 'No se puede eliminar: ya tiene historial en el gimnasio.';
  end if;
  -- Los cobros anulados se conservan, con el nombre de quien era el usuario
  update public.sales
    set notes = trim(both ' ' from 'Usuario eliminado: ' || v_member.full_name || ' (' || v_member.phone || '). ' || coalesce(notes, '')),
        member_id = null
    where member_id = p_member_id;
  delete from public.ticket_uses where member_id = p_member_id;
  delete from public.reminders where member_id = p_member_id;
  delete from public.memberships where member_id = p_member_id;
  delete from public.members where id = p_member_id;
end $$;

create or replace function public.change_membership_plan(
  p_membership_id uuid,
  p_plan_id uuid,
  p_start_date date,
  p_due_date date,
  p_reason text
)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_old public.memberships;
  v_plan public.plans;
  v_due date;
  v_new uuid;
  v_today date := public.today_bogota();
begin
  if not private.is_manager() then
    raise exception 'Solo el Dueño o un Administrador cambian planes' using errcode = '42501';
  end if;
  if coalesce(trim(p_reason), '') = '' then
    raise exception 'Escribe el motivo del cambio';
  end if;
  select * into v_old from public.memberships where id = p_membership_id for update;
  if not found or v_old.status <> 'active' then
    raise exception 'La membresía no existe o ya está anulada';
  end if;
  if exists (select 1 from public.ticket_uses where membership_id = v_old.id and status = 'active') then
    raise exception 'Esta tiquetera ya tiene entradas usadas. Anúlalas primero para cambiar el plan.';
  end if;
  select * into v_plan from public.plans where id = p_plan_id;
  if not found or not v_plan.active then
    raise exception 'El plan no existe o está inactivo';
  end if;
  if p_start_date is null or p_start_date < v_today - 400 or p_start_date > v_today + 90 then
    raise exception 'Fecha de inicio no válida';
  end if;
  v_due := coalesce(p_due_date, public.plan_due_date(p_start_date, v_plan.duration_unit, v_plan.duration_qty));
  if v_due <= p_start_date then
    raise exception 'El vencimiento debe ser después del inicio';
  end if;

  update public.memberships
    set status = 'voided', voided_at = now(), voided_by = auth.uid(),
        void_reason = 'Cambio de plan a ' || v_plan.name || ': ' || trim(p_reason)
    where id = v_old.id;

  insert into public.memberships (member_id, plan_id, plan_name, duration_unit, duration_qty, plan_price,
    counts_as_active, start_date, due_date, source, sale_item_id, created_by, entries_total)
  values (v_old.member_id, v_plan.id, v_plan.name, v_plan.duration_unit, v_plan.duration_qty, v_plan.price,
    v_plan.counts_as_active, p_start_date, v_due, v_old.source, v_old.sale_item_id, auth.uid(),
    case when v_plan.kind = 'tickets' then v_plan.entries end)
  returning id into v_new;
  return v_new;
end $$;

revoke all on function public.delete_member(uuid) from public, anon;
grant execute on function public.delete_member(uuid) to authenticated;
revoke all on function public.change_membership_plan(uuid, uuid, date, date, text) from public, anon;
grant execute on function public.change_membership_plan(uuid, uuid, date, date, text) to authenticated;
