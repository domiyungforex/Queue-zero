-- Customer Queue AI: token-scoped context for the "Ask about your ticket"
-- assistant on the public ticket page. Follows the existing public-access
-- pattern (get_public_ticket): a security-definer function keyed by the
-- ticket's opaque public_token. It returns ONLY the asker's own ticket
-- facts plus queue-level aggregates (counts and the publicly displayed
-- now-serving number) — never another visitor's name, phone or token.
begin;

create function public.get_customer_ticket_context(p_token uuid)
returns table(
  display_number text,
  status public.ticket_status,
  queue_status public.queue_status,
  queue_name text,
  business_name text,
  location_timezone text,
  organization_type text,
  industry text,
  people_ahead bigint,
  people_behind bigint,
  now_serving text,
  avg_service_seconds_today bigint,
  served_today_count bigint
)
language sql stable security definer set search_path='' as $$
  select
    t.display_number,
    t.status,
    q.status,
    q.name,
    b.name,
    l.timezone,
    b.organization_type::text,
    b.industry,
    case when t.status = 'waiting' then
      (select count(*) from public.tickets w
        where w.queue_id = t.queue_id and w.status = 'waiting'
          and (w.joined_at, w.id) < (t.joined_at, t.id))
    end,
    case when t.status = 'waiting' then
      (select count(*) from public.tickets w
        where w.queue_id = t.queue_id and w.status = 'waiting'
          and (w.joined_at, w.id) > (t.joined_at, t.id))
    end,
    (select s.display_number from public.tickets s
      where s.queue_id = t.queue_id and s.status = 'serving'
      limit 1),
    (select avg(extract(epoch from (c.completed_at - c.called_at)))::bigint
       from public.tickets c
      where c.queue_id = t.queue_id and c.status = 'completed'
        and c.service_date = (now() at time zone l.timezone)::date),
    (select count(*) from public.tickets c
      where c.queue_id = t.queue_id and c.status = 'completed'
        and c.service_date = (now() at time zone l.timezone)::date)
  from public.tickets t
  join public.queues q on q.id = t.queue_id
  join public.businesses b on b.id = q.business_id
  join public.locations l on l.id = q.location_id and l.business_id = q.business_id
  where t.public_token = p_token;
$$;

revoke all on function public.get_customer_ticket_context(uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_customer_ticket_context(uuid) to anon, authenticated;

commit;
