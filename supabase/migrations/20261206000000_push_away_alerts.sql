begin;

-- Away alerts: the push_subscriptions table already exists (initial schema)
-- and is reachable only through security definer RPCs keyed by the ticket's
-- public token. This migration adds the platform note the subscribe route
-- records, teaches the register RPC to store it, and adds the matching
-- unsubscribe RPC. Access pattern is unchanged: service role only, and a
-- caller can only ever touch rows tied to their own ticket token.
alter table public.push_subscriptions
  add column user_agent text check (user_agent is null or char_length(user_agent) <= 512);

drop function public.register_ticket_push(uuid, text, text, text);
create function public.register_ticket_push(p_token uuid, p_endpoint text, p_p256dh text, p_auth text, p_user_agent text default null) returns void
language plpgsql security definer set search_path='' as $$
declare t public.tickets;
begin
 select * into t from public.tickets where public_token=p_token;
 if not found then raise exception 'Ticket unavailable' using errcode='22023'; end if;
 if p_endpoint is null or length(p_endpoint)>4096 or p_endpoint !~ '^https://' or p_p256dh is null or length(p_p256dh) not between 20 and 512 or p_auth is null or length(p_auth) not between 10 and 512 then raise exception 'Invalid subscription' using errcode='22023'; end if;
 if (select count(*) from public.push_subscriptions where ticket_id=t.id)>=5 and not exists(select 1 from public.push_subscriptions where endpoint=p_endpoint and ticket_id=t.id) then raise exception 'Subscription limit' using errcode='22023'; end if;
 -- One browser endpoint follows its most recently enabled ticket.
 insert into public.push_subscriptions(ticket_id,endpoint,p256dh,auth,user_agent) values(t.id,p_endpoint,p_p256dh,p_auth,left(p_user_agent,512))
 on conflict(endpoint) do update set ticket_id=excluded.ticket_id,clerk_user_id=null,p256dh=excluded.p256dh,auth=excluded.auth,user_agent=excluded.user_agent;
 update public.notifications set status='pending',attempts=0,next_attempt_at=now(),lease_token=null,lease_until=null
 where id in (select distinct on(type) id from public.notifications where ticket_id=t.id and status='skipped' and ((type='almost_your_turn' and t.status='waiting') or (type='your_turn' and t.status='serving')) order by type,created_at desc);
end $$;
revoke all on function public.register_ticket_push(uuid,text,text,text,text) from public,anon,authenticated,service_role;
grant execute on function public.register_ticket_push(uuid,text,text,text,text) to service_role;

create function public.unregister_ticket_push(p_token uuid, p_endpoint text) returns void
language plpgsql security definer set search_path='' as $$
declare t public.tickets;
begin
 select * into t from public.tickets where public_token=p_token;
 if not found then raise exception 'Ticket unavailable' using errcode='22023'; end if;
 delete from public.push_subscriptions where ticket_id=t.id and endpoint=p_endpoint;
end $$;
revoke all on function public.unregister_ticket_push(uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.unregister_ticket_push(uuid,text) to service_role;

commit;
