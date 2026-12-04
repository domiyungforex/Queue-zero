-- Stale browser tickets: a ticket left waiting or serving at the end of
-- its service day stayed the browser's active ticket forever, because
-- join_public_queue resumed any waiting/serving ticket for the browser's
-- customer key with no day boundary. A fresh join days later returned the
-- old already-serving ticket instead of creating a new one, and when such
-- a ticket was finally called, its multi-day wait poisoned the business
-- average wait (a 2096 minute average was seen live on 2026-12-04).
--
-- Fix, using the codebase's existing service-day boundary (tickets carry
-- service_date, stamped at join time with the location's local date, and
-- "today" elsewhere means service_date = the location's current date):
-- 1. join_public_queue resumes an active ticket only when its
--    service_date is the location's current date. An earlier-day leftover
--    is closed first, inside the same transaction, as a no-show recorded
--    by the system actor with a ticket event, so history stays auditable
--    and the partial unique index (one active ticket per customer) frees
--    the browser to join fresh. If the join then fails (paused queue,
--    invalid phone, rate limit), the whole transaction rolls back and
--    the old ticket is left untouched.
-- 2. business_metrics only counts a wait toward the average when the
--    ticket was called on the same local day it joined, in both the
--    headline figure and the daily breakdown, so a legacy cross-day
--    call can never poison the average again.

begin;

create or replace function public.join_public_queue(
  p_slug text, p_request_id uuid, p_customer_key text, p_rate_key text,
  p_customer_name text, p_phone text
) returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare
  q public.queues%rowtype;
  existing_request public.queue_join_requests%rowtype;
  chosen_ticket public.tickets%rowtype;
  location_timezone text;
  location_active boolean;
  joined_time timestamptz;
  local_date date;
  next_number integer;
  waiting_total bigint;
  active_total bigint;
  normalized_phone text;
  rate_joins integer;
  rollover_time timestamptz;
begin
  if p_slug is null or char_length(p_slug) not between 3 and 100 or p_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$'
    or p_request_id is null or p_customer_key is null or p_customer_key !~ '^[a-f0-9]{64}$'
    or p_rate_key is null or p_rate_key !~ '^[a-f0-9]{64}$'
  then raise exception 'Invalid join request' using errcode='22023'; end if;

  -- Coordinate with pause/close/edit and all future ticket operations.
  select * into q from public.queues where slug=p_slug for update;
  if not found then raise exception 'Queue unavailable' using errcode='QZ001'; end if;

  select * into existing_request from public.queue_join_requests where id=p_request_id;
  if found then
    if existing_request.queue_id <> q.id or existing_request.customer_key <> p_customer_key then
      raise exception 'Join request unavailable' using errcode='QZ006';
    end if;
    select * into chosen_ticket from public.tickets where id=existing_request.ticket_id;
    return chosen_ticket.public_token;
  end if;

  select timezone,is_active into location_timezone,location_active from public.locations
    where id=q.location_id and business_id=q.business_id for share;
  if not found or not location_active then raise exception 'Queue unavailable' using errcode='QZ001'; end if;

  -- A second form/tab for the same browser resumes its active ticket, but
  -- only while that ticket belongs to the current service day at this
  -- location: the same boundary that stamps a new ticket's service_date
  -- below. A leftover ticket from an earlier service day is first closed
  -- as a system no-show, with an auditable event, so it can never block a
  -- fresh join or leave the browser pointing at a dead turn.
  select * into chosen_ticket from public.tickets
    where queue_id=q.id and customer_key=p_customer_key and status in ('waiting','serving');
  if found then
    if chosen_ticket.service_date = (clock_timestamp() at time zone location_timezone)::date then
      -- Record this alias too, so a retry after completion cannot create another ticket.
      insert into public.queue_join_requests(id,queue_id,customer_key,ticket_id)
        values(p_request_id,q.id,p_customer_key,chosen_ticket.id);
      return chosen_ticket.public_token;
    end if;
    rollover_time := clock_timestamp();
    update public.tickets set status='no_show',no_show_at=rollover_time
      where id=chosen_ticket.id returning * into chosen_ticket;
    insert into public.ticket_events(ticket_id,queue_id,type,actor_type,metadata,created_at)
      values(chosen_ticket.id,q.id,'no_show','system',
        jsonb_build_object('reason','previous_service_day'),rollover_time);
  end if;

  if q.status <> 'open' then raise exception 'Queue is not open' using errcode='QZ002'; end if;
  if p_customer_name is null or char_length(btrim(p_customer_name)) not between 1 and 80
    or p_customer_name ~ '[[:cntrl:]]'
  then raise exception 'Invalid first name' using errcode='22023'; end if;
  normalized_phone := null;
  if q.allow_phone then
    if char_length(p_phone) > 32 then raise exception 'Invalid phone number' using errcode='QZ003'; end if;
    normalized_phone := nullif(regexp_replace(coalesce(p_phone,''),'[[:space:]()-]','','g'),'');
    if (q.require_phone and normalized_phone is null)
      or (normalized_phone is not null and normalized_phone !~ '^\+[1-9][0-9]{6,14}$')
    then raise exception 'Invalid phone number' using errcode='QZ003'; end if;
  end if;

  select count(*) filter(where status='waiting'), count(*) into waiting_total,active_total
    from public.tickets where queue_id=q.id and status in ('waiting','serving');
  -- A conservative Week-1 safety ceiling; no implicit unbounded ticket backlog.
  if active_total >= 1000 then raise exception 'Queue is at capacity' using errcode='QZ004'; end if;

  -- Evaluate date/time AFTER waiting for locks, including across local midnight.
  joined_time := clock_timestamp();
  insert into public.queue_join_rate_limits(key,window_started_at,joins)
    values(p_rate_key,joined_time,1)
    on conflict(key) do update set
      window_started_at=case when queue_join_rate_limits.window_started_at <= joined_time-interval '10 minutes' then joined_time else queue_join_rate_limits.window_started_at end,
      joins=case when queue_join_rate_limits.window_started_at <= joined_time-interval '10 minutes' then 1 else queue_join_rate_limits.joins+1 end
    returning joins into rate_joins;
  if rate_joins > 60 then raise exception 'Too many joins; try later' using errcode='QZ005'; end if;
  -- Raising rolls back the 61st increment as well as any subsequent writes.
  joined_time := clock_timestamp();
  local_date := (joined_time at time zone location_timezone)::date;

  insert into public.queue_daily_counters(queue_id,service_date,last_number)
    values(q.id,local_date,1)
    on conflict(queue_id,service_date) do update set last_number=queue_daily_counters.last_number+1
    returning last_number into next_number;
  insert into public.tickets(queue_id,service_date,sequence_number,display_number,customer_name,phone,
      customer_key,joined_at,estimated_wait_seconds)
    values(q.id,local_date,next_number,'A'||lpad(next_number::text,greatest(3,char_length(next_number::text)),'0'),
      btrim(p_customer_name),normalized_phone,p_customer_key,joined_time,(waiting_total*private.queue_service_seconds(q.id))::integer)
    returning * into chosen_ticket;
  insert into public.ticket_events(ticket_id,queue_id,type,actor_type,metadata,created_at)
    values(chosen_ticket.id,q.id,'joined','customer','{}'::jsonb,joined_time);
  insert into public.queue_join_requests(id,queue_id,customer_key,ticket_id,created_at)
    values(p_request_id,q.id,p_customer_key,chosen_ticket.id,joined_time);
  return chosen_ticket.public_token;
end;
$$;

create or replace function public.business_metrics(p_business_id uuid, p_days integer default 7) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare tz text; today date; start_at timestamptz; result jsonb;
begin
  if private.business_role_for(p_business_id) is null then raise exception 'Membership required' using errcode = '42501'; end if;
  if p_days not between 1 and 90 or p_days is null then raise exception 'Invalid date range' using errcode = '22023'; end if;
  select timezone into tz from public.businesses where id = p_business_id;
  today := (now() at time zone tz)::date; start_at := ((today - (p_days - 1))::timestamp at time zone tz);
  with accessible as (select id from public.queues where business_id = p_business_id and private.can_access_queue(id)),
  recent as (select t.* from public.tickets t join accessible q on q.id = t.queue_id where t.joined_at >= start_at),
  days as (select generate_series(today - (p_days - 1), today, interval '1 day')::date as day)
  select jsonb_build_object('timezone', tz, 'days', p_days,
    'waiting', (select count(*) from public.tickets where queue_id in (select id from accessible) and status = 'waiting'),
    'serving', (select count(*) from public.tickets where queue_id in (select id from accessible) and status = 'serving'),
    'joins', (select count(*) from recent), 'joins_today', (select count(*) from recent where (joined_at at time zone tz)::date = today),
    'self_serve_joins', (select count(*) from recent where source = 'self_serve'),
    'assisted_joins', (select count(*) from recent where source = 'assisted'),
    'completed', (select count(*) from recent where status = 'completed'),
    'completed_today', (select count(*) from public.tickets where queue_id in (select id from accessible) and completed_at >= (today::timestamp at time zone tz)),
    'no_shows', (select count(*) from recent where status = 'no_show'),
    'cancelled', (select count(*) from recent where status = 'cancelled'),
    'average_wait_seconds', (select round(avg(extract(epoch from called_at - joined_at))) from recent where called_at is not null and (called_at at time zone tz)::date = (joined_at at time zone tz)::date),
    'average_service_seconds', (select round(avg(extract(epoch from completed_at - called_at))) from recent where status = 'completed'),
    'daily', (select coalesce(jsonb_agg(jsonb_build_object('date', day, 'joins', (select count(*) from recent where (joined_at at time zone tz)::date = day), 'average_wait_seconds', (select round(avg(extract(epoch from called_at - joined_at))) from recent where called_at is not null and (joined_at at time zone tz)::date = day and (called_at at time zone tz)::date = day)) order by day), '[]'::jsonb) from days),
    'hourly', (select jsonb_agg(jsonb_build_object('hour', h, 'joins', (select count(*) from recent where extract(hour from joined_at at time zone tz) = h)) order by h) from generate_series(0, 23) h)
  ) into result;
  return result;
end $$;
revoke all on function public.business_metrics(uuid, integer) from public, anon, authenticated, service_role;
grant execute on function public.business_metrics(uuid, integer) to authenticated;

commit;
