-- El PIN solo se lee desde funciones; nadie lo consulta directamente.
create policy owner_pin_no_access on public.owner_pin for all to authenticated using (false) with check (false);
