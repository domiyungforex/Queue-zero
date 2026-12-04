-- Assisted Mode: staff-added walk-in tickets, plus phone alerts on call.
--
-- 1. tickets gain a source ('self_serve' | 'assisted'), a staff-only
--    assistance_priority marker, and a nullable customer_name so a walk-in
--    can be number-only. Existing rows default to 'self_serve'.
-- 2. businesses gain the org-level phone alert toggles (SMS on by default,
--    flash call off by default).
-- 3. add_walk_in_ticket mirrors join_public_queue's locking, numbering,
--    capacity and schedule checks, authorized for queue staff instead of the
--    public, and is idempotent on p_request_id via queue_walk_in_requests.
-- 4. On 'called'/'recalled' ticket events, tickets carrying a phone number
--    also queue SMS / flash-call notifications per the business toggles.
--    Delivery happens in the existing outbox worker; nothing is sent inline.
-- 5. get_queue_console and business_metrics expose the new fields, and
--    get_public_display adds the queue's service_name for announcements.

alter type public.notification_channel add value if not exists 'flash_call';

begin;

alter table public.tickets
  add column source text not null default 'self_serve'
    check (source in ('self_serve','assisted')),
  add column assistance_priority boolean not null default false;

alter table public.tickets alter column customer_name drop not null;
do $$
begin
  if exists(select 1 from pg_constraint where conname='tickets_customer_name_check' and conrelid='public.tickets'::regclass) then
    alter table public.tickets drop constraint tickets_customer_name_check;
  end if;
end $$;
alter table public.tickets add constraint tickets_customer_name_check
  check (customer_name is null or char_length(btrim(customer_name)) between 1 and 80);

create index tickets_source_joined on public.tickets (queue_id, source, joined_at);

alter table public.businesses
  add column sms_on_call boolean not null default true,
  add column flash_on_call boolean not null default false;

create table public.queue_walk_in_requests (
  id uuid primary key,
  queue_id uuid not null references public.queues(id) on delete restrict,
  ticket_id uuid not null,
  created_at timestamptz not null default now(),
  foreign key (ticket_id, queue_id) references public.tickets (id, queue_id) on delete restrict
);
create index queue_walk_in_requests_ticket on public.queue_walk_in_requests (ticket_id, queue_id);
alter table public.queue_walk_in_requests enable row level security;
alter table public.queue_walk_in_requests force row level security;
revoke all on table public.queue_walk_in_requests from public, anon, authenticated, service_role;
grant select, insert on table public.queue_walk_in_requests to service_role;

create function public.add_walk_in_ticket(
  p_queue_id uuid, p_request_id uuid, p_customer_name text, p_phone text,
  p_assistance_priority boolean
) returns table (
  ticket_id uuid, public_token uuid, display_number text, customer_name text,
  business_name text, queue_name text, service_name text, joined_at timestamptz,
  people_ahead bigint
)
language plpgsql security definer set search_path = '' as $$
declare
  q public.queues%rowtype;
  existing_request public.queue_walk_in_requests%rowtype;
  chosen_ticket public.tickets%rowtype;
  business_name_value text;
  location_timezone text;
  location_active boolean;
  joined_time timestamptz;
  local_date date;
  next_number integer;
  waiting_total bigint;
  active_total bigint;
  clean_name text;
  normalized_phone text;
begin
  if p_queue_id is null or p_request_id is null or p_assistance_priority is null then
    raise exception 'Invalid walk-in request' using errcode = '22023';
  end if;
  if not private.can_access_queue(p_queue_id) then
    raise exception 'Queue access required' using errcode = '42501';
  end if;

  select * into q from public.queues where id = p_queue_id for update;
  if not found then raise exception 'Queue unavailable' using errcode = 'QZ001'; end if;

  select * into existing_request from public.queue_walk_in_requests where id = p_request_id;
  if found then
    if existing_request.queue_id <> q.id then
      raise exception 'Walk-in request unavailable' using errcode = 'QZ006';
    end if;
    select * into chosen_ticket from public.tickets where id = existing_request.ticket_id;
    select name into business_name_value from public.businesses where id = q.business_id;
    return query select chosen_ticket.id, chosen_ticket.public_token, chosen_ticket.display_number,
      chosen_ticket.customer_name, business_name_value, q.name, q.service_name, chosen_ticket.joined_at,
      (select count(*) from public.tickets w where w.queue_id = q.id and w.status = 'waiting'
        and (w.joined_at, w.id) < (chosen_ticket.joined_at, chosen_ticket.id));
    return;
  end if;

  select timezone, is_active into location_timezone, location_active from public.locations
    where id = q.location_id and business_id = q.business_id for share;
  if not found or not location_active then raise exception 'Queue unavailable' using errcode = 'QZ001'; end if;
  if q.status <> 'open'
    or not private.queue_schedule_open(q.opens_at, q.closes_at, location_timezone, clock_timestamp())
  then raise exception 'Queue is not open' using errcode = 'QZ002'; end if;

  clean_name := nullif(btrim(coalesce(p_customer_name, '')), '');
  if clean_name is not null
    and (char_length(clean_name) > 80 or clean_name ~ '[[:cntrl:]]')
  then raise exception 'Invalid first name' using errcode = '22023'; end if;

  normalized_phone := null;
  if p_phone is not null and btrim(p_phone) <> '' then
    if char_length(p_phone) > 32 then raise exception 'Invalid phone number' using errcode = 'QZ003'; end if;
    normalized_phone := nullif(regexp_replace(p_phone, '[[:space:]()-]', '', 'g'), '');
    if normalized_phone is not null and normalized_phone !~ '^\+[1-9][0-9]{6,14}$' then
      raise exception 'Invalid phone number' using errcode = 'QZ003';
    end if;
  end if;

  select count(*) filter (where status = 'waiting'), count(*) into waiting_total, active_total
    from public.tickets where queue_id = q.id and status in ('waiting', 'serving');
  if (q.capacity is not null and active_total >= q.capacity) or active_total >= 1000 then
    raise exception 'Queue is at capacity' using errcode = 'QZ004';
  end if;

  joined_time := clock_timestamp();
  local_date := (joined_time at time zone location_timezone)::date;
  insert into public.queue_daily_counters (queue_id, service_date, last_number)
    values (q.id, local_date, 1)
    on conflict (queue_id, service_date)
    do update set last_number = queue_daily_counters.last_number + 1
    returning last_number into next_number;
  insert into public.tickets (queue_id, service_date, sequence_number, display_number, customer_name, phone,
      source, assistance_priority, joined_at, estimated_wait_seconds)
    values (q.id, local_date, next_number,
      'A' || lpad(next_number::text, greatest(3, char_length(next_number::text)), '0'),
      clean_name, normalized_phone, 'assisted', p_assistance_priority, joined_time,
      (waiting_total * private.queue_service_seconds(q.id))::integer)
    returning * into chosen_ticket;
  insert into public.ticket_events (ticket_id, queue_id, type, actor_type, actor_id, metadata, created_at)
    values (chosen_ticket.id, q.id, 'joined', 'staff', private.current_clerk_user_id(),
      jsonb_build_object('source', 'assisted', 'assistance_priority', p_assistance_priority), joined_time);
  insert into public.queue_walk_in_requests (id, queue_id, ticket_id, created_at)
    values (p_request_id, q.id, chosen_ticket.id, joined_time);

  select name into business_name_value from public.businesses where id = q.business_id;
  return query select chosen_ticket.id, chosen_ticket.public_token, chosen_ticket.display_number,
    chosen_ticket.customer_name, business_name_value, q.name, q.service_name, chosen_ticket.joined_at,
    waiting_total;
end $$;
revoke all on function public.add_walk_in_ticket(uuid, uuid, text, text, boolean) from public, anon, authenticated, service_role;
grant execute on function public.add_walk_in_ticket(uuid, uuid, text, text, boolean) to authenticated;

create function public.save_phone_alert_settings(
  p_business_id uuid, p_sms_on_call boolean, p_flash_on_call boolean
) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if private.business_role_for(p_business_id) is null
    or private.business_role_for(p_business_id) = 'staff' then
    raise exception 'Manager required' using errcode = '42501';
  end if;
  if p_sms_on_call is null or p_flash_on_call is null then
    raise exception 'Invalid phone alert settings' using errcode = '22023';
  end if;
  update public.businesses
    set sms_on_call = p_sms_on_call, flash_on_call = p_flash_on_call
    where id = p_business_id;
  insert into public.business_events (business_id, type, actor_user_id, metadata)
    values (p_business_id, 'phone_alert_settings_saved', private.current_clerk_user_id(),
      jsonb_build_object('sms_on_call', p_sms_on_call, 'flash_on_call', p_flash_on_call));
end $$;
revoke all on function public.save_phone_alert_settings(uuid, boolean, boolean) from public, anon, authenticated, service_role;
grant execute on function public.save_phone_alert_settings(uuid, boolean, boolean) to authenticated;

-- Called/recalled events now also queue phone alerts for tickets that carry
-- a phone number, honouring the business toggles at call time.
create or replace function private.ticket_event_notifications() returns trigger
language plpgsql security definer set search_path = '' as $$
declare t public.tickets; b record;
begin
  if new.type in ('called', 'recalled') then
    insert into public.notifications (ticket_id, channel, type, deduplication_key)
      values (new.ticket_id, 'web_push', 'your_turn', new.id::text || ':called') on conflict do nothing;
    select * into t from public.tickets where id = new.ticket_id;
    if t.phone is not null then
      select bs.sms_on_call, bs.flash_on_call into b
        from public.queues q join public.businesses bs on bs.id = q.business_id
        where q.id = new.queue_id;
      if b.sms_on_call then
        insert into public.notifications (ticket_id, channel, type, deduplication_key)
          values (new.ticket_id, 'sms', 'your_turn', new.id::text || ':sms') on conflict do nothing;
      end if;
      if b.flash_on_call then
        insert into public.notifications (ticket_id, channel, type, deduplication_key)
          values (new.ticket_id, 'flash_call', 'your_turn', new.id::text || ':flash') on conflict do nothing;
      end if;
    end if;
    perform private.publish_queue_change(new.queue_id);
  end if;
  return new;
exception when others then raise warning 'Ticket notification unavailable'; return new;
end $$;
revoke all on function private.ticket_event_notifications() from public, anon, authenticated, service_role;

create or replace function public.get_queue_console(p_queue_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare q public.queues; result jsonb; avg_seconds integer; serving_id uuid;
begin
  if not private.can_access_queue(p_queue_id) then raise exception 'Queue access required' using errcode = '42501'; end if;
  select * into q from public.queues where id = p_queue_id;
  avg_seconds := private.queue_service_seconds(q.id);
  select id into serving_id from public.tickets where queue_id = q.id and status = 'serving';
  select jsonb_build_object('queue_id', q.id, 'name', q.name, 'slug', q.slug, 'status', q.status,
    'average_service_seconds', avg_seconds, 'warning_threshold', q.warning_threshold,
    'business_name', (select name from public.businesses where id = q.business_id),
    'service_name', q.service_name,
    'waiting', coalesce((select jsonb_agg(x order by x.joined_at, x.id) from (select id, display_number,
      coalesce(customer_name, 'Walk-in') as customer_name, joined_at, status, source, assistance_priority,
      ((row_number() over (order by joined_at, id) - 1) * avg_seconds)::integer as estimated_wait_seconds
      from public.tickets where queue_id = q.id and status = 'waiting') x), '[]'::jsonb),
    'serving', (select jsonb_build_object('id', id, 'display_number', display_number,
      'customer_name', coalesce(customer_name, 'Walk-in'), 'called_at', called_at, 'status', status,
      'source', source, 'assistance_priority', assistance_priority,
      'phone_alerts', coalesce((select jsonb_agg(a order by a.created_at) from (
        select channel::text as channel, status::text as status, error_message, created_at
        from (select distinct on (channel) channel, status, error_message, created_at
          from public.notifications
          where ticket_id = serving_id and type = 'your_turn' and channel in ('sms', 'flash_call')
          order by channel, created_at desc) latest) a), '[]'::jsonb))
      from public.tickets where queue_id = q.id and status = 'serving'),
    'served_today', (select count(*) from public.tickets t join public.locations l on l.id = q.location_id where t.queue_id = q.id and t.completed_at >= ((now() at time zone l.timezone)::date at time zone l.timezone)),
    'no_shows_today', (select count(*) from public.tickets t join public.locations l on l.id = q.location_id where t.queue_id = q.id and t.no_show_at >= ((now() at time zone l.timezone)::date at time zone l.timezone))) into result;
  return result;
end $$;
revoke all on function public.get_queue_console(uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_queue_console(uuid) to authenticated;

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
    'average_wait_seconds', (select round(avg(extract(epoch from called_at - joined_at))) from recent where called_at is not null),
    'average_service_seconds', (select round(avg(extract(epoch from completed_at - called_at))) from recent where status = 'completed'),
    'daily', (select coalesce(jsonb_agg(jsonb_build_object('date', day, 'joins', (select count(*) from recent where (joined_at at time zone tz)::date = day), 'average_wait_seconds', (select round(avg(extract(epoch from called_at - joined_at))) from recent where called_at is not null and (joined_at at time zone tz)::date = day)) order by day), '[]'::jsonb) from days),
    'hourly', (select jsonb_agg(jsonb_build_object('hour', h, 'joins', (select count(*) from recent where extract(hour from joined_at at time zone tz) = h)) order by h) from generate_series(0, 23) h)
  ) into result;
  return result;
end $$;
revoke all on function public.business_metrics(uuid, integer) from public, anon, authenticated, service_role;
grant execute on function public.business_metrics(uuid, integer) to authenticated;

create or replace function public.get_public_display(p_slug text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('business_name', b.name, 'queue_name', q.name, 'service_name', q.service_name, 'status', q.status, 'now_serving', (select display_number from public.tickets where queue_id = q.id and status = 'serving'), 'waiting_count', (select count(*) from public.tickets where queue_id = q.id and status = 'waiting'), 'next_numbers', coalesce((select jsonb_agg(display_number) from (select display_number from public.tickets where queue_id = q.id and status = 'waiting' order by joined_at, id limit 5) w), '[]'::jsonb))
  from public.queues q join public.businesses b on b.id = q.business_id join public.locations l on l.id = q.location_id where q.slug = p_slug and l.is_active;
$$;
revoke all on function public.get_public_display(text) from public, anon, authenticated, service_role;
grant execute on function public.get_public_display(text) to anon, authenticated;

commit;
