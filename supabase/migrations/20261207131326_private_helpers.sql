-- Las funciones de apoyo de RLS van en un esquema que no expone la API.
create schema if not exists private;
revoke all on schema private from public, anon;
grant usage on schema private to authenticated;

alter function public.current_app_role() set schema private;
alter function public.is_staff() set schema private;
alter function public.is_manager() set schema private;

-- Las funciones se movieron con su cuerpo: actualizar las referencias internas
create or replace function private.is_staff()
returns boolean
language sql stable security definer
set search_path = ''
as $$ select private.current_app_role() is not null $$;

create or replace function private.is_manager()
returns boolean
language sql stable security definer
set search_path = ''
as $$ select coalesce(private.current_app_role() in ('owner', 'admin'), false) $$;

revoke all on all functions in schema private from public, anon;
grant execute on all functions in schema private to authenticated;
alter default privileges in schema private revoke all on functions from public, anon;
