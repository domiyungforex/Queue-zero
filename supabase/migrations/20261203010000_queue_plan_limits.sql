-- 20261203010000_queue_plan_limits
--
-- Fix private.enforce_queue_plan: the 20261002000005 version only knew the
-- original tiers (BUSINESS 50, STARTER 10, everything else 3), so a paying
-- GROWTH organisation was capped at 3 queues -- fewer than STARTER.
--
-- Limits for the tiers the old function mishandled now come from the live
-- plan catalog (public.plan_entitlements 'max_queues', seeded by
-- 20261126000000_pricing_and_team_rbac, mirrored by PLAN_LIMITS in
-- lib/paystack/plans.ts): EVENTS 5, GROWTH 10, EDUCATION 15,
-- PROFESSIONAL 25, ENTERPRISE unlimited (catalog limit is null).
--
-- FREE (3, via the fallback), STARTER (10) and legacy BUSINESS (50) keep
-- exactly the limits the old function enforced; the pgTAP billing suite
-- pins FREE at 3 and STARTER's paid capacity above it. The rule that a
-- non-active or expired subscription forces the FREE check is unchanged,
-- as are the advisory lock, the idempotent-retry guard and error QZ009.
begin;
create or replace function private.enforce_queue_plan() returns trigger
language plpgsql security definer set search_path='' as $$
declare tier public.subscription_plan; maximum integer;
begin
 -- Shared lock key serializes simultaneous queue creation for this business.
 perform pg_advisory_xact_lock(hashtextextended(new.business_id::text,41));
 select subscription_tier into tier from public.businesses where id=new.business_id;
 if exists(select 1 from public.subscriptions where business_id=new.business_id and (status<>'active' or current_period_end<=now())) then tier:='FREE';end if;
 maximum:=case tier
  when 'BUSINESS' then 50
  when 'STARTER' then 10
  when 'GROWTH' then 10
  when 'EDUCATION' then 15
  when 'PROFESSIONAL' then 25
  when 'EVENTS' then 5
  when 'ENTERPRISE' then null
  else 3
 end;
 if maximum is not null and not exists(select 1 from public.queues where id=new.id) and (select count(*) from public.queues where business_id=new.business_id)>=maximum then raise exception 'Queue limit reached. Upgrade your plan.' using errcode='QZ009';end if;
 return new;
end $$;
revoke all on function private.enforce_queue_plan() from public,anon,authenticated,service_role;
-- The queues_plan_limit trigger from 20261002000005 still points at this
-- function; limits apply to new queues only, existing queues are never
-- removed on downgrade.
commit;
