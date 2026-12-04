begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select no_plan();

-- Offline attendance capture: the server judges a check-in by the moment it
-- was captured on the student phone (p_checkin_captured_at), not by arrival.
-- Fixture mirrors school_attendance.test.sql: a class that started 30
-- minutes ago, attendance closing 10 minutes from now, late after 10.

select set_config('request.jwt.claims','{"role":"authenticated","sub":"user_schoolowner"}',true);
select onboard_organization('Offline school test','education','NG','Africa/Lagos','Campus','Campus address','SCHOOL') as org \gset
select school_manage('faculty',jsonb_build_object('organization_id',:'org','name','Science'))->>'id' as faculty \gset
select school_manage('department',jsonb_build_object('organization_id',:'org','faculty_id',:'faculty','name','Physics'))->>'id' as department \gset
select school_manage('course',jsonb_build_object('organization_id',:'org','department_id',:'department','code','PHY101','title','Mechanics'))->>'id' as course \gset
select school_manage('lecturer',jsonb_build_object('organization_id',:'org','course_id',:'course','user_id','user_teacher','display_name','Lecturer'));
select school_import_roster(:'org',:'course',jsonb_build_array(
 jsonb_build_object('full_name','Akinyele Dominion','matric_number','PHY/2026/0142'),
 jsonb_build_object('full_name','Mary Adewale','matric_number','PHY/2026/0188'),
 jsonb_build_object('full_name','Student Absent','matric_number','PHY/2026/0199')));
select school_create_accountless_class(:'org',:'course',clock_timestamp()-interval '30 minutes',clock_timestamp()+interval '30 minutes',10,clock_timestamp()+interval '10 minutes')->>'id' as class \gset
select school_manage('open',jsonb_build_object('organization_id',:'org','class_id',:'class'));

-- The fixture simulates a class that has been running for half an hour, so
-- the opened moment and the QR nonce are backdated to match. The nonce has
-- already expired at arrival time: an online submission now would be
-- refused, while a capture made while it was live must still be accepted.
update class_sessions set opened_at=clock_timestamp()-interval '30 minutes' where id=:'class';
select gen_random_uuid() as nonce \gset
insert into attendance_qr_nonces(nonce,organization_id,class_session_id,expires_at,created_at)
values(:'nonce',:'org',:'class',clock_timestamp()-interval '1 minute',clock_timestamp()-interval '30 minutes');

select (clock_timestamp()-interval '25 minutes') as cap_a, (clock_timestamp()-interval '3 minutes') as cap_b,
       (clock_timestamp()+interval '30 minutes') as cap_late, (clock_timestamp()-interval '8 minutes') as cap_c,
       gen_random_uuid() as req_a, gen_random_uuid() as req_b, gen_random_uuid() as req_c1, gen_random_uuid() as req_c2 \gset

set local role service_role;

-- In-window capture synced after the QR expired: accepted, judged PRESENT
-- by capture time (25 minutes ago is before the 10 minute late threshold).
select school_attend_accountless(:'org',:'class',:'nonce','Akinyele Dominion','PHY/2026/0142',repeat('a',64),repeat('1',64),:'req_a',null,null,null,null,null,:'cap_a'::timestamptz) as result_a \gset
select is((:'result_a')::jsonb->>'status','PRESENT','offline capture inside the window is accepted after the QR expired');
select is((:'result_a')::jsonb->>'offline_captured','true','offline capture is labelled in the result');
select is((select checkin_captured_at from attendance_records where class_session_id=:'class' and submitted_matric_number='PHY/2026/0142'),(:'cap_a')::timestamptz,'the true capture time is stored on the record');
select is((select check_in_at from attendance_records where class_session_id=:'class' and submitted_matric_number='PHY/2026/0142'),(:'cap_a')::timestamptz,'check-in time is the judged capture moment');
select ok((select created_at > check_in_at from attendance_records where class_session_id=:'class' and submitted_matric_number='PHY/2026/0142'),'arrival time stays visible in created_at, nothing is silently backdated');

-- Idempotent replay: the same request id returns the committed result and
-- never creates a second record, even though the session window has moved on.
select is(school_attend_accountless(:'org',:'class',:'nonce','Akinyele Dominion','PHY/2026/0142',repeat('a',64),repeat('1',64),:'req_a',null,null,null,null,null,:'cap_a'::timestamptz),(:'result_a')::jsonb,'offline replay returns its committed result');
select is((select count(*) from attendance_records where class_session_id=:'class' and submitted_matric_number='PHY/2026/0142'),1::bigint,'offline replay creates no duplicate record');

-- Capture 3 minutes ago is past the late threshold for a class that started
-- 30 minutes ago: judged LATE by capture time, not excused by late arrival.
select is(school_attend_accountless(:'org',:'class',:'nonce','Mary Adewale','PHY/2026/0188',repeat('b',64),repeat('1',64),:'req_b',null,null,null,null,null,:'cap_b'::timestamptz)->>'status','LATE','late status is judged by capture time');

-- The online path is unchanged: without a capture time, the expired nonce
-- still closes the door.
select is(school_attend_accountless(:'org',:'class',:'nonce','Student Absent','PHY/2026/0199',repeat('c',64),repeat('1',64),gen_random_uuid())->>'status','CLOSED','online submission with an expired QR is still refused');

-- A capture after attendance closed is rejected with the reason, and no
-- record is created: rejected, never silently lost and never accepted.
select school_attend_accountless(:'org',:'class',:'nonce','Student Absent','PHY/2026/0199',repeat('c',64),repeat('1',64),:'req_c1',null,null,null,null,null,:'cap_late'::timestamptz) as result_c1 \gset
select is((:'result_c1')::jsonb->>'status','CLOSED','capture outside the window is rejected');
select ok((:'result_c1')::jsonb->>'message' like 'This check-in was captured outside the attendance window%','the rejection names the real reason');
select is((select count(*) from attendance_records where class_session_id=:'class' and submitted_matric_number='PHY/2026/0199'),0::bigint,'rejected capture creates no record');

-- The lecturer finishes the class before the third phone finds a network:
-- a generated ABSENT row appears, and the in-window offline capture then
-- corrects it in place, flagged, instead of being turned away.
reset role;
select school_manage('finish',jsonb_build_object('organization_id',:'org','class_id',:'class'));
select is((select status::text from attendance_records where class_session_id=:'class' and submitted_matric_number='PHY/2026/0199'),'ABSENT','finishing the class first leaves a generated absence');
set local role service_role;
select school_attend_accountless(:'org',:'class',:'nonce','Student Absent','PHY/2026/0199',repeat('c',64),repeat('1',64),:'req_c2',null,null,null,null,null,:'cap_c'::timestamptz) as result_c2 \gset
select is((:'result_c2')::jsonb->>'ok','true','in-window offline capture is accepted after the class finished');
select is((:'result_c2')::jsonb->>'corrected_absence','true','the correction is reported in the result');
select is((select status::text from attendance_records where class_session_id=:'class' and submitted_matric_number='PHY/2026/0199'),'LATE','the absence is corrected to the capture-judged status');
select is((select count(*) from attendance_records where class_session_id=:'class' and submitted_matric_number='PHY/2026/0199'),1::bigint,'the correction keeps exactly one record');
select ok((select flag_reason like '%OFFLINE_SYNC_AFTER_CLOSE%' from attendance_records where class_session_id=:'class' and submitted_matric_number='PHY/2026/0199'),'the correction is flagged for the lecturer');

-- The snapshot carries the label and capture time to the lecturer register.
reset role;
select set_config('request.jwt.claims','{"role":"authenticated","sub":"user_schoolowner"}',true);
select is((select (row->>'offline_captured')::boolean from jsonb_array_elements(school_snapshot(:'org',null,:'class')->'attendance') row where row->>'submitted_matric_number'='PHY/2026/0142'),'true','snapshot labels the offline capture for the lecturer');
select is((select (row->>'checkin_captured_at')::timestamptz from jsonb_array_elements(school_snapshot(:'org',null,:'class')->'attendance') row where row->>'submitted_matric_number'='PHY/2026/0142'),(:'cap_a')::timestamptz,'snapshot shows the true capture time');

select * from finish();
rollback;
