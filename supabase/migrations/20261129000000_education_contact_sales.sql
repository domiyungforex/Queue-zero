-- Education becomes a "Contact sales" plan (owner decision 2026-11-29):
-- deactivate its self-serve catalog prices so no price/checkout is offered.
-- Reversible: set is_active back to true to restore self-serve pricing.
update public.plan_prices pp
set is_active = false,
    updated_at = now()
from public.plans p
where pp.plan_id = p.id
  and p.code = 'EDUCATION'
  and pp.is_active = true;
