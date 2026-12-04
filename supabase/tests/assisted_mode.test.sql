begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select no_plan();
select set_config('request.jwt.claims','{"role":"authenticated","sub":"assist_owner"}',true);
select onboard_business('Assist clinic','healthcare','NG','Africa/Lagos','Main','Address');
select create_queue('e0000000-0000-4000-8000-000000000001',
 (select id from businesses where owner_user_id='assist_owner'),
 (select l.id from locations l join businesses b on b.id=l.business_id where b.owner_user_id='assist_owner'),
 'Consultation',null,300,3,true,false);
update queues set slug='assist-test' where id='e0000000-0000-4000-8000-000000000001';
insert into business_members(id,business_id,clerk_user_id,role)
 select ('e1000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,b.id,
 case n when 1 then 'assist_staff' else 'assist_unassigned' end,'staff'::business_role
 from businesses b cross join generate_series(1,2) n where b.owner_user_id='assist_owner';
insert into queue_staff_assignments(business_id,queue_id,business_member_id)
 select id,'e0000000-0000-4000-8000-000000000001','e1000000-0000-4000-8000-000000000001' from businesses where owner_user_id='assist_owner';

-- Schema and privilege guarantees.
select ok((select relrowsecurity and relforcerowsecurity from pg_class where oid='queue_walk_in_requests'::regclass),'walk-in request records force RLS');
select ok(not has_function_privilege('anon','add_walk_in_ticket(uuid,uuid,text,text,boolean)','EXECUTE'),'anonymous walk-in add denied');
select ok(not has_function_privilege('service_role','add_walk_in_ticket(uuid,uuid,text,text,boolean)','EXECUTE'),'service-role bypass not used for walk-ins');
select ok(has_function_privilege('authenticated','add_walk_in_ticket(uuid,uuid,text,text,boolean)','EXECUTE'),'authenticated walk-in add available with internal authorization');
select is((select sms_on_call from businesses where owner_user_id='assist_owner'),true,'SMS on call defaults on');
select is((select flash_on_call from businesses where owner_user_id='assist_owner'),false,'flash call defaults off');

-- Authorization: unassigned staff and foreign users cannot add walk-ins.
select set_config('request.jwt.claims','{"role":"authenticated","sub":"assist_unassigned"}',true);
select throws_ok($$select * from add_walk_in_ticket('e0000000-0000-4000-8000-000000000001',gen_random_uuid(),null,null,false)$$,'42501',null,'unassigned staff cannot add walk-ins');

-- Staff add a number-only walk-in: blank name stays null, source is assisted.
select set_config('request.jwt.claims','{"role":"authenticated","sub":"assist_staff"}',true);
select is((select display_number from add_walk_in_ticket('e0000000-0000-4000-8000-000000000001','e4000000-0000-4000-8000-000000000001',null,null,false)),'A001','first walk-in takes the first number');
select is((select customer_name from tickets where display_number='A001' and queue_id='e0000000-0000-4000-8000-000000000001'),null,'blank name stays number-only');
select is((select source from tickets where display_number='A001' and queue_id='e0000000-0000-4000-8000-000000000001'),'assisted','walk-in is marked assisted');
select is((select actor_type::text from ticket_events where ticket_id=(select id from tickets where display_number='A001' and queue_id='e0000000-0000-4000-8000-000000000001') and type='joined'),'staff','walk-in join is audited as a staff action');

-- Idempotent replay: the same request returns the same ticket, no duplicate.
select is((select display_number from add_walk_in_ticket('e0000000-0000-4000-8000-000000000001','e4000000-0000-4000-8000-000000000001',null,null,false)),'A001','replayed request returns the original ticket');
select is((select count(*) from tickets where queue_id='e0000000-0000-4000-8000-000000000001'),1::bigint,'replay creates no duplicate ticket');

-- Walk-in with name, phone and the quiet assistance marker.
select is((select display_number from add_walk_in_ticket('e0000000-0000-4000-8000-000000000001','e4000000-0000-4000-8000-000000000002','Mama Ngozi','+234 801 234 5678',true)),'A002','second walk-in takes the next number');
select is((select phone from tickets where display_number='A002' and queue_id='e0000000-0000-4000-8000-000000000001'),'+2348012345678','phone is normalized and stored on the ticket');
select is((select assistance_priority from tickets where display_number='A002' and queue_id='e0000000-0000-4000-8000-000000000001'),true,'assistance marker stored');

-- Validation failures are specific.
select throws_ok($$select * from add_walk_in_ticket('e0000000-0000-4000-8000-000000000001',gen_random_uuid(),null,'0801234',false)$$,'QZ003',null,'a non-international phone number is rejected');
select throws_ok($$select * from add_walk_in_ticket('e0000000-0000-4000-8000-000000000001',gen_random_uuid(),'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',null,false)$$,'22023',null,'an over-long name is rejected');

-- A self-serve join lands in the same queue, behind both walk-ins.
set local role anon;
select is((select count(*) from join_public_queue_v2('assist-test','e4000000-0000-4000-8000-000000000003',repeat('a',64),repeat('b',64),'Self Serve',null)),1::bigint,'public join still works');
reset role;
select is((select source from tickets where display_number='A003' and queue_id='e0000000-0000-4000-8000-000000000001'),'self_serve','public join is marked self-serve');

-- Fairness: Call Next serves the earliest arrival regardless of source.
select set_config('request.jwt.claims','{"role":"authenticated","sub":"assist_owner"}',true);
select is((select display_number from call_next_ticket('e0000000-0000-4000-8000-000000000001','e4000000-0000-4000-8000-000000000011')),'A001','the first walk-in is called before later arrivals');
select is((select count(*) from notifications where ticket_id=(select id from tickets where display_number='A001' and queue_id='e0000000-0000-4000-8000-000000000001') and channel in ('sms','flash_call')),0::bigint,'no phone alerts for a ticket without a phone');
select operate_ticket('e0000000-0000-4000-8000-000000000001',(select id from tickets where display_number='A001' and queue_id='e0000000-0000-4000-8000-000000000001'),'complete','e4000000-0000-4000-8000-000000000012');

-- Calling the walk-in with a phone queues an SMS (default on) and no flash (default off).
select is((select display_number from call_next_ticket('e0000000-0000-4000-8000-000000000001','e4000000-0000-4000-8000-000000000013')),'A002','the assisted walk-in is called in order');
select is((select count(*) from notifications where ticket_id=(select id from tickets where display_number='A002' and queue_id='e0000000-0000-4000-8000-000000000001') and channel='sms' and type='your_turn'),1::bigint,'SMS alert queued on call');
select is((select count(*) from notifications where ticket_id=(select id from tickets where display_number='A002' and queue_id='e0000000-0000-4000-8000-000000000001') and channel='flash_call'),0::bigint,'no flash call while the toggle is off');

-- Turning flash on makes a recall queue a flash call as well.
select save_phone_alert_settings((select id from businesses where owner_user_id='assist_owner'),true,true);
select operate_ticket('e0000000-0000-4000-8000-000000000001',(select id from tickets where display_number='A002' and queue_id='e0000000-0000-4000-8000-000000000001'),'recall','e4000000-0000-4000-8000-000000000014');
select is((select count(*) from notifications where ticket_id=(select id from tickets where display_number='A002' and queue_id='e0000000-0000-4000-8000-000000000001') and channel='flash_call' and type='your_turn'),1::bigint,'flash call queued once the toggle is on');
select operate_ticket('e0000000-0000-4000-8000-000000000001',(select id from tickets where display_number='A002' and queue_id='e0000000-0000-4000-8000-000000000001'),'complete','e4000000-0000-4000-8000-000000000015');

-- With SMS off, a called walk-in with a phone queues flash only.
select save_phone_alert_settings((select id from businesses where owner_user_id='assist_owner'),false,true);
select set_config('request.jwt.claims','{"role":"authenticated","sub":"assist_staff"}',true);
select is((select display_number from add_walk_in_ticket('e0000000-0000-4000-8000-000000000001','e4000000-0000-4000-8000-000000000004',null,'+2348099999999',false)),'A004','third walk-in added');
select set_config('request.jwt.claims','{"role":"authenticated","sub":"assist_owner"}',true);
select is((select display_number from call_next_ticket('e0000000-0000-4000-8000-000000000001','e4000000-0000-4000-8000-000000000016')),'A003','self-serve ticket keeps its place ahead of the later walk-in');
select operate_ticket('e0000000-0000-4000-8000-000000000001',(select id from tickets where display_number='A003' and queue_id='e0000000-0000-4000-8000-000000000001'),'complete','e4000000-0000-4000-8000-000000000017');
select is((select display_number from call_next_ticket('e0000000-0000-4000-8000-000000000001','e4000000-0000-4000-8000-000000000018')),'A004','last walk-in called');
select is((select count(*) from notifications where ticket_id=(select id from tickets where display_number='A004' and queue_id='e0000000-0000-4000-8000-000000000001') and channel='sms'),0::bigint,'no SMS while the SMS toggle is off');
select is((select count(*) from notifications where ticket_id=(select id from tickets where display_number='A004' and queue_id='e0000000-0000-4000-8000-000000000001') and channel='flash_call'),1::bigint,'flash call still queued with SMS off');

-- Console and metrics expose the split without exposing internals publicly.
select set_config('request.jwt.claims','{"role":"authenticated","sub":"assist_staff"}',true);
select is((select get_queue_console('e0000000-0000-4000-8000-000000000001')->>'business_name'),'Assist clinic','console carries the business name for the slip');
select is((select (get_queue_console('e0000000-0000-4000-8000-000000000001')->'serving'->>'source')),'assisted','console marks the serving walk-in as assisted');
select set_config('request.jwt.claims','{"role":"authenticated","sub":"assist_owner"}',true);
select is((select (business_metrics((select id from businesses where owner_user_id='assist_owner'),7)->>'assisted_joins')::int),3,'metrics count assisted joins');
select is((select (business_metrics((select id from businesses where owner_user_id='assist_owner'),7)->>'self_serve_joins')::int),1,'metrics count self-serve joins');
select is((select (get_public_display('assist-test')->>'service_name')),'Consultation','public display carries the service name for announcements');

select * from finish();
rollback;
