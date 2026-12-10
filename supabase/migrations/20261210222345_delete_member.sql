-- Eliminar usuarios creados por error: solo sin cobros ni historial
create or replace function public.delete_member(p_member_id uuid)
returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  if not private.is_manager() then
    raise exception 'Solo el Dueño o un Administrador eliminan usuarios' using errcode = '42501';
  end if;
  if not exists (select 1 from public.members where id = p_member_id) then
    raise exception 'El usuario no existe';
  end if;
  if exists (select 1 from public.sales where member_id = p_member_id) then
    raise exception 'No se puede eliminar: tiene cobros registrados. Anula los cobros primero si fueron un error.';
  end if;
  if exists (select 1 from public.memberships where member_id = p_member_id and source <> 'initial_load')
    or exists (select 1 from public.ticket_uses where member_id = p_member_id)
    or exists (select 1 from public.guest_passes where member_id = p_member_id)
    or exists (select 1 from public.member_freezes where member_id = p_member_id)
    or exists (select 1 from public.raffles where winner_member_id = p_member_id) then
    raise exception 'No se puede eliminar: ya tiene historial en el gimnasio.';
  end if;
  delete from public.reminders where member_id = p_member_id;
  delete from public.memberships where member_id = p_member_id;
  delete from public.members where id = p_member_id;
end $$;

revoke all on function public.delete_member(uuid) from public, anon;
grant execute on function public.delete_member(uuid) to authenticated;
