-- Professional is retired (owner decision 2026-12-01): the tier was renamed
-- Enterprise, which is sold as "Contact sales" only, and Professional has no
-- Paystack plan code, so its listed price could never actually be bought.
-- Deactivate the plan and its self-serve catalog prices so it no longer
-- appears on the pricing page or in billing. Existing subscriptions are
-- unaffected (none reference this plan's prices at checkout).
-- Reversible: set is_active back to true on both tables to restore it.
begin;

update public.plan_prices pp
set is_active = false,
    updated_at = now()
from public.plans p
where pp.plan_id = p.id
  and p.code = 'PROFESSIONAL'
  and pp.is_active = true;

update public.plans
set is_active = false,
    updated_at = now()
where code = 'PROFESSIONAL'
  and is_active = true;

commit;
