-- Designated platform admin: turnmarkhq@gmail.com is the single Gmail
-- designated to the platform admin panel. The owner directed on 2026-12-03
-- that the other two seeded addresses be removed, so platform_admins holds
-- exactly one row. Production was updated to this state first; this
-- migration brings the repo to the same state. The gate in lib/admin/gate.ts
-- is unchanged and still fails closed for anyone not listed.
begin;

delete from public.platform_admins
where email in ('dominionakinyele@gmail.com', 'domiyungforex@gmail.com');

insert into public.platform_admins (email)
values ('turnmarkhq@gmail.com')
on conflict (email) do nothing;

commit;
