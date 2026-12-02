-- Platform admin allowlist for the /admin panel.
--
-- The platform admin panel reads across every tenant, so membership in this
-- table is the whole authorization decision. It is checked server-side only,
-- through the service-role client, on every /admin request. RLS is enabled
-- with NO policies for anon/authenticated, so the list can never be read or
-- changed from a browser or a tenant session; only the service role (which
-- bypasses RLS) can reach it. Access fails closed: if this table is missing
-- or the check errors, /admin denies entry.
begin;

create table public.platform_admins (
  email text primary key check (email = lower(btrim(email)) and char_length(email) between 3 and 254),
  clerk_user_id text check (clerk_user_id is null or char_length(btrim(clerk_user_id)) between 1 and 255),
  created_at timestamptz not null default now()
);

alter table public.platform_admins enable row level security;
alter table public.platform_admins force row level security;
revoke all on public.platform_admins from public, anon, authenticated;
grant select, insert, update, delete on public.platform_admins to service_role;
-- Deliberately no policies: anon/authenticated get nothing, service_role
-- bypasses RLS for the server-side gate check.

insert into public.platform_admins (email) values
  ('dominionakinyele@gmail.com'),
  ('domiyungforex@gmail.com'),
  ('turnmarkhq@gmail.com')
on conflict (email) do nothing;

commit;
