-- Yearly billing for the self-serve plans (owner decision 2026-12-01):
-- annual price is 10 percent below paying monthly for a year.
--   Starter  7,500/mo  ->  81,000/yr
--   Events   15,000/mo -> 162,000/yr
--   Growth   20,000/mo -> 216,000/yr
-- The rows are staged INACTIVE: a yearly price must not be displayed until
-- it can actually be bought. Activate them (set is_active = true and fill
-- provider_price_code) once the matching Paystack annual plans exist and
-- the PAYSTACK_<PLAN>_ANNUAL_PLAN_CODE env vars are set in production.
begin;

insert into public.plan_prices (plan_id, currency, interval, amount_minor, provider, provider_price_code, is_active)
select p.id, 'NGN', 'annual',
  case p.code
    when 'STARTER' then 8100000
    when 'EVENTS' then 16200000
    when 'GROWTH' then 21600000
  end,
  'paystack', null, false
from public.plans p
where p.code in ('STARTER', 'EVENTS', 'GROWTH')
on conflict (plan_id, currency, interval, provider) do nothing;

commit;
