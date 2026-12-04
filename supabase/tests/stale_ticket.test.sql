begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select no_plan();
select set_config('request.jwt.claims','{"role":"authenticated","sub":"stale_owner"}',true);
select onboard_business('Stale clinic','healthcare','GH','Pacific/Kiritimati','Main','Address');
select create_queue('60000000-0000-4000-8000-000000000001',
 (select id from businesses where owner_user_id='stale_owner'),
 (select l.id from locations l join businesses b on b.id=l.business_id where b.owner_user_id='stale_owner'),
 'Consultation',null,300,3,true,false);
update queues set slug='stale-test' where id='60000000-0000-4000-8000-000000000001';
set local role service_role;

-- Same-day flows keep working exactly as before.
select join_public_queue('stale-test',gen_random_uuid(),repeat('a',64),repeat('b',64),'Stale Sue',null);
select is(join_public_queue('stale-test',gen_random_uuid(),repeat('a',64),repeat('b',64),'Stale Sue',null),
 (select public_token from tickets where customer_key=repeat('a',64) and status='waiting'),
 'same-day waiting ticket still resumes');
select is((select count(*) from tickets where customer_key=repeat('a',64)),1::bigint,'same-day resume creates no second ticket');
select join_public_queue('stale-test',gen_random_uuid(),repeat('c',64),repeat('b',64),'Turn Tom',null);
update tickets set status='serving',called_at=clock_timestamp() where customer_key=repeat('c',64);
select is(join_public_queue('stale-test',gen_random_uuid(),repeat('c',64),repeat('b',64),'Turn Tom',null),
 (select public_token from tickets where customer_key=repeat('c',64) and status='serving'),
 'same-day serving ticket still resumes to its turn');

-- Age both tickets into earlier service days, as a browser returning days
-- later would find them. Sue is still waiting from yesterday; Tom has been
-- sitting in serving since the day before (the 2026-12-04 incident shape).
update tickets set service_date=((clock_timestamp() at time zone 'Pacific/Kiritimati')::date)-1,
 joined_at=clock_timestamp()-interval '1 day'
 where customer_key=repeat('a',64);
update tickets set service_date=((clock_timestamp()-interval '2 days') at time zone 'Pacific/Kiritimati')::date,
 joined_at=clock_timestamp()-interval '2 days',called_at=clock_timestamp()-interval '1 day'
 where customer_key=repeat('c',64);

-- A fresh join after yesterday must create a fresh ticket, never resume.
select is(join_public_queue('stale-test','61000000-0000-4000-8000-000000000001',repeat('a',64),repeat('b',64),'Stale Sue',null),
 (select public_token from tickets where customer_key=repeat('a',64) and status='waiting'),
 'join after yesterday returns the fresh ticket');
select is((select display_number from tickets where customer_key=repeat('a',64) and status='waiting'),'A003','fresh ticket takes a new number on today counter');
select is((select service_date from tickets where customer_key=repeat('a',64) and status='waiting'),
 (clock_timestamp() at time zone 'Pacific/Kiritimati')::date,'fresh ticket carries today service date');
select is((select status from tickets where customer_key=repeat('a',64) and service_date=((clock_timestamp() at time zone 'Pacific/Kiritimati')::date)-1),
 'no_show','stale waiting ticket is closed as a no-show, not deleted');
select ok((select no_show_at is not null from tickets where customer_key=repeat('a',64) and status='no_show'),'stale ticket carries its no-show timestamp');
select is((select count(*) from ticket_events where ticket_id=(select id from tickets where customer_key=repeat('a',64) and status='no_show')
 and type='no_show' and actor_type='system' and metadata->>'reason'='previous_service_day'),1::bigint,'rollover writes one auditable system event');
select is(join_public_queue('stale-test','61000000-0000-4000-8000-000000000001',repeat('a',64),repeat('b',64),'Stale Sue',null),
 (select public_token from tickets where customer_key=repeat('a',64) and status='waiting'),
 'retry of the rejoin request returns the fresh ticket');
select is((select count(*) from ticket_events where ticket_id=(select id from tickets where customer_key=repeat('a',64) and status='no_show') and type='no_show'),1::bigint,'retry does not repeat the rollover');

-- The stale serving ticket frees the queue's single serving slot on rejoin.
select is(join_public_queue('stale-test',gen_random_uuid(),repeat('c',64),repeat('b',64),'Turn Tom',null),
 (select public_token from tickets where customer_key=repeat('c',64) and status='waiting'),
 'join after a stale serving ticket returns a fresh ticket');
select is((select status from tickets where customer_key=repeat('c',64) and called_at is not null and completed_at is null),
 'no_show','stale serving ticket is closed as a no-show');
select is((select count(*) from tickets where queue_id='60000000-0000-4000-8000-000000000001' and status='serving'),0::bigint,'no stale ticket still occupies the serving slot');

-- Average wait: only a wait that began and was called on the same local
-- day counts. A legacy ticket joined two days ago and called today must
-- not poison the figure (live incident: a 2096 minute average).
insert into tickets(queue_id,service_date,sequence_number,display_number,customer_name,status,joined_at,called_at,completed_at)
 values('60000000-0000-4000-8000-000000000001',((clock_timestamp()-interval '2 days') at time zone 'Pacific/Kiritimati')::date,9001,'A9001','Cross Day','completed',
 clock_timestamp()-interval '2 days',clock_timestamp()-interval '2 minutes',clock_timestamp()-interval '1 minute');
insert into tickets(queue_id,service_date,sequence_number,display_number,customer_name,status,joined_at,called_at,completed_at)
 values('60000000-0000-4000-8000-000000000001',(clock_timestamp() at time zone 'Pacific/Kiritimati')::date,9002,'A9002','Same Day','completed',
 clock_timestamp()-interval '10 minutes',clock_timestamp()-interval '4 minutes',clock_timestamp()-interval '3 minutes');
reset role;
select is((select business_metrics((select id from businesses where owner_user_id='stale_owner'),7)->>'average_wait_seconds'),'360',
 'average wait counts only the same-day wait of 360 seconds');
select is((select d->>'average_wait_seconds' from jsonb_array_elements(business_metrics((select id from businesses where owner_user_id='stale_owner'),7)->'daily') d
 where d->>'date'=to_char((clock_timestamp() at time zone 'Pacific/Kiritimati')::date,'YYYY-MM-DD')),'360',
 'daily average for today counts the same-day wait');
select ok((select (d->>'average_wait_seconds') is null from jsonb_array_elements(business_metrics((select id from businesses where owner_user_id='stale_owner'),7)->'daily') d
 where d->>'date'=to_char(((clock_timestamp()-interval '2 days') at time zone 'Pacific/Kiritimati')::date,'YYYY-MM-DD')),
 'daily average for two days ago is empty: its tickets were called on other days');

select * from finish();
rollback;
