-- Turnmark Gateway (server side): an organisation pairs an Android phone
-- running the Gateway app; the phone polls for SMS jobs, sends them through
-- its own SIM and reports the carrier result back. The notifications outbox
-- stays the single source of truth for phone alerts: a row is the job.
--   pending    -> created by the ticket event trigger, awaiting triage
--   queued     -> triaged by the outbox worker, waiting for a gateway poll
--   dispatched -> leased to one device for five minutes
--   sent/failed-> the device's reported result (never assumed by the server)
-- The two new statuses are added outside the transaction because an enum
-- value cannot be used inside the transaction that creates it.
alter type public.notification_status add value if not exists 'queued';
alter type public.notification_status add value if not exists 'dispatched';

begin;

-- Devices. The device token is stored only as a SHA-256 hash. The signing
-- secret is stored server-side (the server must verify HMAC signatures with
-- it) and is never returned by any API or RPC after the pairing exchange.
create table public.gateway_devices (
  id text primary key check (id ~ '^gwd_[A-Za-z0-9_-]{16,}$'),
  business_id uuid not null references public.businesses(id) on delete restrict,
  name text not null check (char_length(btrim(name)) between 1 and 120),
  model text check (model is null or char_length(model) <= 120),
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  signing_secret text not null check (char_length(signing_secret) between 32 and 255),
  created_at timestamptz not null default now(),
  last_seen_at timestamptz,
  revoked_at timestamptz
);
create index gateway_devices_business_lookup on public.gateway_devices (business_id) where revoked_at is null;

-- Pairing codes. Only the SHA-256 hash of the code is stored. Codes expire
-- after 15 minutes, are single use, and are consumed by any terminal
-- exchange attempt against them (success, expiry, or a repeat attempt).
create table public.gateway_pairing_codes (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete restrict,
  code_hash text not null unique check (code_hash ~ '^[0-9a-f]{64}$'),
  created_by text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  consumed_at timestamptz
);

-- Customer replies forwarded by a paired phone. The per-device idempotency
-- key makes phone-side retries safe: a repeat key stores no second record.
create table public.gateway_inbound_messages (
  id uuid primary key default gen_random_uuid(),
  device_id text not null references public.gateway_devices(id) on delete restrict,
  business_id uuid not null references public.businesses(id) on delete restrict,
  sender text not null check (char_length(sender) between 1 and 32),
  message text not null check (char_length(message) between 1 and 4096),
  received_at timestamptz not null,
  idempotency_key text not null check (char_length(idempotency_key) between 1 and 255),
  ticket_id uuid references public.tickets(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (device_id, idempotency_key)
);
create index gateway_inbound_business_lookup on public.gateway_inbound_messages (business_id, created_at desc);

-- The device currently holding a notification job's lease.
alter table public.notifications
  add column gateway_device_id text references public.gateway_devices(id) on delete set null;
create index notifications_gateway_queue on public.notifications (created_at)
  where channel = 'sms' and status in ('queued', 'dispatched');

-- RLS on every new table. There are deliberately no direct-access policies:
-- devices, codes and inbound records are reachable only through the
-- security-definer RPCs below and the service role. In particular the
-- signing secret and token hash must never be readable through PostgREST.
alter table public.gateway_devices enable row level security;
alter table public.gateway_pairing_codes enable row level security;
alter table public.gateway_inbound_messages enable row level security;

-- ---------------------------------------------------------------------------
-- Dashboard RPCs (authenticated, manager level, mirroring
-- save_phone_alert_settings). The dashboard generates the code itself and
-- sends only its hash here; the plaintext code is shown once and never
-- stored.
-- ---------------------------------------------------------------------------

create function public.issue_gateway_pairing_code(
  p_business_id uuid, p_code_hash text
) returns timestamptz
language plpgsql security definer set search_path = '' as $$
declare v_expires timestamptz := now() + interval '15 minutes';
begin
  if private.business_role_for(p_business_id) is null
    or private.business_role_for(p_business_id) = 'staff' then
    raise exception 'Manager required' using errcode = '42501';
  end if;
  if p_code_hash is null or p_code_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid pairing code' using errcode = '22023';
  end if;
  insert into public.gateway_pairing_codes (business_id, code_hash, created_by, expires_at)
    values (p_business_id, p_code_hash, private.current_clerk_user_id(), v_expires);
  return v_expires;
end $$;
revoke all on function public.issue_gateway_pairing_code(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.issue_gateway_pairing_code(uuid, text) to authenticated;

-- Any member of the organisation may learn whether phone alerts are
-- configured (the queue console banner depends on it); no device details
-- are exposed here.
create function public.gateway_org_configured(p_business_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.business_role_for(p_business_id) is not null
    and exists (
      select 1 from public.gateway_devices d
      where d.business_id = p_business_id and d.revoked_at is null
    );
$$;
revoke all on function public.gateway_org_configured(uuid) from public, anon, authenticated, service_role;
grant execute on function public.gateway_org_configured(uuid) to authenticated;

create function public.list_gateway_devices(p_business_id uuid)
returns table (id text, name text, model text, created_at timestamptz, last_seen_at timestamptz, revoked_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  if private.business_role_for(p_business_id) is null
    or private.business_role_for(p_business_id) = 'staff' then
    raise exception 'Manager required' using errcode = '42501';
  end if;
  return query
    select d.id, d.name, d.model, d.created_at, d.last_seen_at, d.revoked_at
    from public.gateway_devices d
    where d.business_id = p_business_id
    order by d.created_at desc;
end $$;
revoke all on function public.list_gateway_devices(uuid) from public, anon, authenticated, service_role;
grant execute on function public.list_gateway_devices(uuid) to authenticated;

create function public.revoke_gateway_device(p_business_id uuid, p_device_id text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if private.business_role_for(p_business_id) is null
    or private.business_role_for(p_business_id) = 'staff' then
    raise exception 'Manager required' using errcode = '42501';
  end if;
  update public.gateway_devices
    set revoked_at = now()
    where id = p_device_id and business_id = p_business_id and revoked_at is null;
  -- Free any job this device was holding so another phone can pick it up
  -- without waiting for the lease to lapse.
  update public.notifications
    set status = 'queued', lease_token = null, lease_until = null, gateway_device_id = null
    where gateway_device_id = p_device_id and status = 'dispatched';
end $$;
revoke all on function public.revoke_gateway_device(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.revoke_gateway_device(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Device API RPCs (service role only; the /gateway routes authenticate the
-- device before calling them).
-- ---------------------------------------------------------------------------

-- Exchange a pairing code for device credentials. Returns one of
-- 'ok', 'not_found', 'used', 'expired'. A found code is consumed by every
-- terminal outcome, so a code can never be probed twice.
create function public.gateway_exchange_pairing_code(
  p_code_hash text, p_device_id text, p_device_name text, p_model text,
  p_token_hash text, p_signing_secret text
) returns text
language plpgsql security definer set search_path = '' as $$
declare c public.gateway_pairing_codes;
begin
  select * into c from public.gateway_pairing_codes where code_hash = p_code_hash for update;
  if not found then return 'not_found'; end if;
  if c.consumed_at is not null then return 'used'; end if;
  update public.gateway_pairing_codes set consumed_at = now() where id = c.id;
  if c.expires_at <= now() then return 'expired'; end if;
  insert into public.gateway_devices (id, business_id, name, model, token_hash, signing_secret)
    values (p_device_id, c.business_id, p_device_name, p_model, p_token_hash, p_signing_secret);
  -- SMS alerts that were skipped while no phone was paired, for tickets
  -- still being served, become pollable now that a device exists.
  update public.notifications n
    set status = 'queued', error_message = null
    from public.tickets t join public.queues q on q.id = t.queue_id
    where n.ticket_id = t.id and n.channel = 'sms' and n.type = 'your_turn'
      and n.status = 'skipped' and q.business_id = c.business_id
      and t.status = 'serving' and t.phone is not null;
  return 'ok';
end $$;
revoke all on function public.gateway_exchange_pairing_code(text, text, text, text, text, text) from public, anon, authenticated, service_role;
grant execute on function public.gateway_exchange_pairing_code(text, text, text, text, text, text) to service_role;

-- Claim queued SMS jobs for one device. Only this device's organisation,
-- oldest first. Claiming leases the job for five minutes; a job whose lease
-- lapses without a result becomes claimable again, so a phone that dies
-- mid-batch never strands a message.
create function public.gateway_claim_jobs(p_device_id text, p_limit integer)
returns table (job_id uuid, phone text, display_number text, service_name text, business_name text)
language plpgsql security definer set search_path = '' as $$
declare v_business_id uuid;
begin
  select d.business_id into v_business_id
    from public.gateway_devices d
    where d.id = p_device_id and d.revoked_at is null;
  if v_business_id is null then return; end if;

  -- Queued alerts whose moment has passed are closed honestly as skipped
  -- instead of being handed to a phone late.
  update public.notifications n
    set status = 'skipped', lease_token = null, lease_until = null, gateway_device_id = null
    from public.tickets t join public.queues q on q.id = t.queue_id
    where n.ticket_id = t.id and n.channel = 'sms' and n.type = 'your_turn'
      and n.status = 'queued' and q.business_id = v_business_id and t.status <> 'serving';

  return query
  with claimable as (
    select n.id
    from public.notifications n
    join public.tickets t on t.id = n.ticket_id
    join public.queues q on q.id = t.queue_id
    where n.channel = 'sms' and n.type = 'your_turn'
      and q.business_id = v_business_id
      and t.status = 'serving' and t.phone is not null
      and ((n.status in ('queued', 'pending') and (n.lease_until is null or n.lease_until < now()))
        or (n.status = 'dispatched' and n.lease_until < now()))
    order by n.created_at
    for update of n skip locked
    limit least(greatest(p_limit, 1), 50)
  ),
  claimed as (
    update public.notifications n
      set status = 'dispatched',
          lease_token = gen_random_uuid(),
          lease_until = now() + interval '5 minutes',
          gateway_device_id = p_device_id
    from claimable c
    where n.id = c.id
    returning n.id, n.ticket_id, n.created_at
  )
  select claimed.id, t.phone, t.display_number, q.service_name, b.name
  from claimed
  join public.tickets t on t.id = claimed.ticket_id
  join public.queues q on q.id = t.queue_id
  join public.businesses b on b.id = q.business_id
  order by claimed.created_at;
end $$;
revoke all on function public.gateway_claim_jobs(text, integer) from public, anon, authenticated, service_role;
grant execute on function public.gateway_claim_jobs(text, integer) to service_role;

-- Record the result a device reports. Returns 'recorded', 'duplicate'
-- (the same device reporting a finished job again), 'forbidden' (the job
-- is not held by this device) or 'not_found'. Nothing is ever marked sent
-- except by the device that holds the job reporting 'sent'.
create function public.gateway_report_result(
  p_device_id text, p_job_id uuid, p_status text, p_error text
) returns text
language plpgsql security definer set search_path = '' as $$
declare n public.notifications;
begin
  if p_status not in ('sent', 'failed') then
    raise exception 'Invalid result status' using errcode = '22023';
  end if;
  select * into n from public.notifications where id = p_job_id and channel = 'sms' for update;
  if not found then return 'not_found'; end if;
  if n.status in ('sent', 'failed') then
    return case when n.gateway_device_id = p_device_id then 'duplicate' else 'forbidden' end;
  end if;
  if n.status <> 'dispatched' or n.gateway_device_id is distinct from p_device_id then
    return 'forbidden';
  end if;
  if p_status = 'sent' then
    update public.notifications
      set status = 'sent', sent_at = now(), error_message = null,
          lease_token = null, lease_until = null
      where id = n.id;
  else
    update public.notifications
      set status = 'failed', error_message = p_error,
          lease_token = null, lease_until = null
      where id = n.id;
  end if;
  return 'recorded';
end $$;
revoke all on function public.gateway_report_result(text, uuid, text, text) from public, anon, authenticated, service_role;
grant execute on function public.gateway_report_result(text, uuid, text, text) to service_role;

-- Store a customer reply forwarded by a device. The reply is attached to
-- the sender's ticket only when exactly one open ticket in the device's
-- organisation carries that phone number; ambiguous or unknown senders are
-- stored unattached. Returns true when a record was stored, false when the
-- idempotency key was already processed for this device.
create function public.gateway_record_inbound(
  p_device_id text, p_sender text, p_message text,
  p_received_at timestamptz, p_idempotency_key text
) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_business_id uuid;
  v_ticket_id uuid;
  v_matches integer;
  v_inserted integer;
begin
  select d.business_id into v_business_id
    from public.gateway_devices d
    where d.id = p_device_id and d.revoked_at is null;
  if v_business_id is null then
    raise exception 'Device unavailable' using errcode = '42501';
  end if;
  select count(*), min(t.id::text)::uuid into v_matches, v_ticket_id
    from public.tickets t join public.queues q on q.id = t.queue_id
    where q.business_id = v_business_id
      and t.status in ('waiting', 'serving')
      and t.phone is not null
      and right(regexp_replace(t.phone, '\D', '', 'g'), 10)
        = right(regexp_replace(p_sender, '\D', '', 'g'), 10);
  if v_matches <> 1 then v_ticket_id := null; end if;
  insert into public.gateway_inbound_messages
    (device_id, business_id, sender, message, received_at, idempotency_key, ticket_id)
    values (p_device_id, v_business_id, p_sender, p_message, p_received_at, p_idempotency_key, v_ticket_id)
    on conflict (device_id, idempotency_key) do nothing;
  get diagnostics v_inserted = row_count;
  return v_inserted > 0;
end $$;
revoke all on function public.gateway_record_inbound(text, text, text, timestamptz, text) from public, anon, authenticated, service_role;
grant execute on function public.gateway_record_inbound(text, text, text, timestamptz, text) to service_role;

commit;
