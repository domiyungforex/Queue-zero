-- 20261205000000_offline_attendance_capture.sql
-- Fully-offline attendance capture: a student can complete a check-in with
-- zero network; the phone stores it in an on-device outbox and sends it when
-- a network returns. For that to be judged fairly, the server must judge the
-- check-in by the moment it was captured on the phone, not by the moment it
-- arrived. Four parts:
-- 1. attendance_records gains checkin_captured_at (the device tap moment,
--    null for online submissions) and offline_captured, so a late-synced
--    entry is always labelled and its true capture time is always shown.
--    check_in_at carries the judged attendance moment (capture time for
--    offline entries); created_at keeps the true server arrival time, so
--    nothing is silently backdated.
-- 2. school_attend_accountless gains a defaulted final argument,
--    p_checkin_captured_at. The old signature is dropped and grants are
--    re-applied, following the pattern of earlier signature changes. When
--    the argument is null every check is exactly the previous behaviour.
--    When it is present, the attendance window (QR nonce live, session
--    opened, attendance not closed, QR not yet revoked) is evaluated at the
--    capture moment, late status is judged at the capture moment, and the
--    GPS fix freshness is judged against the capture moment. A generated
--    ABSENT row left by a finished class is corrected in place by an
--    in-window offline capture and flagged OFFLINE_SYNC_AFTER_CLOSE.
-- 3. school_snapshot returns the two new fields on each attendance row so
--    lecturer registers can show the offline label and capture time.
-- The function bodies below were machine-extracted from the
-- 20261204000000 definitions and differ only in the lines described above.

alter table public.attendance_records
  add column if not exists checkin_captured_at timestamptz;

alter table public.attendance_records
  add column if not exists offline_captured boolean not null default false;

comment on column public.attendance_records.checkin_captured_at is
  'For a check-in captured offline on the student phone, the moment the student tapped submit. Null for online submissions, where check_in_at is the capture moment.';

comment on column public.attendance_records.offline_captured is
  'True when the check-in was completed on the student phone with no network and synced later. Judged by checkin_captured_at, never by arrival time.';

drop function if exists public.school_attend_accountless(uuid, uuid, uuid, text, text, text, text, uuid, text, double precision, double precision, double precision, timestamptz);

CREATE OR REPLACE FUNCTION public.school_attend_accountless(
  p_organization_id uuid,
  p_class_id uuid,
  p_nonce uuid,
  p_full_name text,
  p_matric_number text,
  p_device_hash text,
  p_network_hash text,
  p_request_id uuid,
  p_photo_url text DEFAULT NULL::text,
  p_location_lat double precision DEFAULT NULL::double precision,
  p_location_lng double precision DEFAULT NULL::double precision,
  p_location_accuracy_meters double precision DEFAULT NULL::double precision,
  p_location_captured_at timestamp with time zone DEFAULT NULL::timestamp with time zone,
  p_checkin_captured_at timestamp with time zone DEFAULT NULL::timestamp with time zone
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
 cls public.class_sessions%rowtype;
 person uuid;
 canonical_name text;
 canonical_matric text;
 now_at timestamptz := clock_timestamp();
 st public.attendance_status;
 result jsonb;
 prior public.attendance_scan_requests%rowtype;
 matric_key text;
 outcome text;
 risk text[] := '{}';
 clean_name text := btrim(p_full_name);
 clean_matric text := btrim(p_matric_number);
 loc jsonb;
 loc_verified boolean := false;
 captured_at timestamptz;
 shared_rec record;
 offline boolean := p_checkin_captured_at is not null;
 nonce_row public.attendance_qr_nonces%rowtype;
 existing public.attendance_records%rowtype;
 correcting_absence boolean := false;
begin
 perform set_config('turnmark.block_student_create', 'on', true);
 if p_request_id is null or p_nonce is null or p_device_hash is null or p_network_hash is null or length(clean_name) not between 1 and 160
    or length(clean_matric) not between 1 and 80
    or p_device_hash !~ '^[0-9a-f]{64}$' or p_network_hash !~ '^[0-9a-f]{64}$'
 then raise exception 'Invalid attendance request' using errcode='22023'; end if;

 select cs.* into cls from public.class_sessions cs
 where cs.id=p_class_id and cs.organization_id=p_organization_id;
 if not found then raise exception 'Class unavailable' using errcode='42501'; end if;

 -- An offline-captured check-in is judged by the moment the student tapped
 -- submit on their phone, not by when the phone found a network again. A
 -- capture time the server cannot trust at all (far future clock, or an
 -- outbox entry older than a week) is refused with the real reason.
 if offline and p_checkin_captured_at > now_at + interval '2 minutes' then
  return jsonb_build_object('ok',false,'status','INVALID','message','The clock on this phone gave a check-in time in the future, so it could not be accepted. Check the phone clock and mark attendance again while the class is open.');
 end if;
 if offline and p_checkin_captured_at < now_at - interval '7 days' then
  return jsonb_build_object('ok',false,'status','CLOSED','message','This check-in was saved on this phone too long ago and can no longer be sent. Tell your lecturer what happened.');
 end if;

 matric_key:=encode(extensions.digest(convert_to(p_organization_id::text||':'||private.normalized_matric(clean_matric),'UTF8'),'sha256'),'hex');
 select r.* into prior from public.attendance_scan_requests r
 join public.school_profiles sp on sp.id=r.student_id
 where r.class_session_id=p_class_id and r.request_id=p_request_id and r.nonce=p_nonce
 and private.normalized_matric(sp.matric_number)=private.normalized_matric(clean_matric);
 if found then return prior.result; end if;

 if (select count(*) from public.attendance_submission_limits where class_session_id=p_class_id and device_hash=p_device_hash and created_at>now_at-interval '10 minutes')>=120
    or (select count(*) from public.attendance_submission_limits where class_session_id=p_class_id and matric_hash=matric_key and created_at>now_at-interval '10 minutes')>=10
    or (select count(*) from public.attendance_submission_limits where class_session_id=p_class_id and network_hash=p_network_hash and created_at>now_at-interval '10 minutes')>=300 then
  insert into public.attendance_submission_limits(organization_id,class_session_id,device_hash,network_hash,matric_hash,outcome)
  values(p_organization_id,p_class_id,p_device_hash,p_network_hash,matric_key,'RATE_LIMITED');
  return jsonb_build_object('ok',false,'status','RATE_LIMITED','message','Too many attempts. Wait a moment or ask your lecturer for help.');
 end if;

 if offline then
  -- The same window an online submission is judged against, evaluated at
  -- the capture moment: the QR nonce was live, the session had been opened,
  -- attendance had not closed, and the QR had not yet been revoked.
  -- arrival_open and the session status are current-value switches with no
  -- history, so they cannot be judged at capture time; the recorded
  -- timestamps above are the window. Two minutes of clock skew is allowed,
  -- the same allowance the location fix already gets.
  select n.* into nonce_row from public.attendance_qr_nonces n
  where n.nonce=p_nonce and n.organization_id=p_organization_id and n.class_session_id=p_class_id;
  if not found
     or p_checkin_captured_at < nonce_row.created_at - interval '2 minutes'
     or p_checkin_captured_at > nonce_row.expires_at + interval '2 minutes'
     or (cls.opened_at is not null and p_checkin_captured_at < cls.opened_at - interval '2 minutes')
     or (cls.qr_revoked_at is not null and p_checkin_captured_at > cls.qr_revoked_at)
     or (cls.attendance_closes_at is not null and p_checkin_captured_at > cls.attendance_closes_at) then
   insert into public.attendance_submission_limits(organization_id,class_session_id,device_hash,network_hash,matric_hash,outcome)
   values(p_organization_id,p_class_id,p_device_hash,p_network_hash,matric_key,'CLOSED');
   return jsonb_build_object('ok',false,'status','CLOSED','message','This check-in was captured outside the attendance window for this class, so it could not be recorded. Tell your lecturer what happened.');
  end if;
 elsif not exists(select 1 from public.attendance_qr_nonces where nonce=p_nonce and organization_id=p_organization_id and class_session_id=p_class_id and expires_at>now_at)
    or cls.qr_revoked_at is not null or not cls.arrival_open
    or not exists(select 1 from public.sessions where id=p_class_id and status='OPEN')
    or (cls.attendance_closes_at is not null and cls.attendance_closes_at<=now_at) then
  insert into public.attendance_submission_limits(organization_id,class_session_id,device_hash,network_hash,matric_hash,outcome)
  values(p_organization_id,p_class_id,p_device_hash,p_network_hash,matric_key,'CLOSED');
  return jsonb_build_object('ok',false,'status','CLOSED','message','Attendance for this class is closed.');
 end if;

 loc := private.school_location_assessment(cls.location_lat, cls.location_lng, cls.geofence_radius_meters, p_location_lat, p_location_lng, p_location_accuracy_meters, cls.location_accuracy_meters);
 loc_verified := coalesce((loc->>'verified')::boolean, false);
 -- The GPS fix is judged fresh against the moment it belongs to: the
 -- arrival time for an online submission, the capture moment for an
 -- offline one, since the fix and the tap happened together on the phone.
 captured_at := case
  when (loc->>'status') in ('WITHIN_RADIUS','CAPTURED','OUTSIDE_RADIUS','INACCURATE')
    and p_location_captured_at is not null
    and p_location_captured_at <= (case when offline then p_checkin_captured_at else clock_timestamp() end) + interval '2 minutes'
    and p_location_captured_at >= (case when offline then p_checkin_captured_at else clock_timestamp() end) - interval '15 minutes'
  then p_location_captured_at
  else (case when offline then p_checkin_captured_at else clock_timestamp() end)
 end;

 -- Validate student against the institutional record: organization_id + normalized_matric
 perform pg_advisory_xact_lock(hashtextextended(p_organization_id::text||':'||private.normalized_matric(clean_matric),2));
 select p.id, p.full_name, sp.matric_number into person, canonical_name, canonical_matric
 from public.people p
 join public.school_profiles sp on sp.id = p.id and sp.organization_id = p.organization_id
 where p.organization_id = p_organization_id
   and p.type = 'STUDENT'
   and private.normalized_matric(sp.matric_number) = private.normalized_matric(clean_matric)
 for update of p,sp;

 if person is null then
  insert into public.attendance_submission_limits(organization_id,class_session_id,device_hash,network_hash,matric_hash,outcome)
  values(p_organization_id,p_class_id,p_device_hash,p_network_hash,matric_key,'NOT_REGISTERED');
  return jsonb_build_object('ok',false,'status','NOT_REGISTERED','message','That matriculation number is not registered at this institution. Complete first-time registration before checking into attendance.');
 elsif private.normalized_student_name(canonical_name)<>private.normalized_student_name(clean_name) then
  return jsonb_build_object('ok',false,'status','NAME_MISMATCH','message','That matric number is registered to a different name. Please verify your details.');
 end if;

 -- Atomic duplicate prevention
 perform pg_advisory_xact_lock(hashtextextended(p_class_id::text||':'||person::text,0));
 select * into prior from public.attendance_scan_requests where class_session_id=p_class_id and student_id=person and request_id=p_request_id;
 if found then return prior.result; end if;

 select * into existing from public.attendance_records where class_session_id=p_class_id and student_id=person;
 -- A class that was finished before a phone found its network again holds
 -- a generated ABSENT row for this student. An in-window offline capture
 -- corrects that row instead of being turned away as a duplicate, and the
 -- correction is flagged so the lecturer can see exactly what happened.
 correcting_absence := offline and existing.id is not null and existing.status='ABSENT' and existing.check_in_at is null;
 if existing.id is not null and not correcting_absence then
  insert into public.attendance_flags(organization_id,class_session_id,student_id,reason)
  values(p_organization_id,p_class_id,person,'DUPLICATE_SCAN') on conflict do nothing;
  result:=jsonb_build_object('ok',false,'status','DUPLICATE','message','Already recorded. Your attendance cannot be submitted twice.');
  outcome:='DUPLICATE';
 else
  if cls.verification_mode='VERIFIED' then
   if exists(select 1 from public.attendance_device_uses where class_session_id=p_class_id and device_hash=p_device_hash and student_id<>person) then
     risk:=array_append(risk,'POSSIBLE_PROXY_ATTENDANCE');
   end if;
  end if;
  if correcting_absence then risk:=array_append(risk,'OFFLINE_SYNC_AFTER_CLOSE'); end if;
  now_at:=clock_timestamp();
  st:=case when (case when offline then p_checkin_captured_at else now_at end)>(select starts_at from public.sessions where id=p_class_id)+make_interval(mins=>cls.late_after_minutes)
    then 'LATE'::public.attendance_status else 'PRESENT'::public.attendance_status end;

  if correcting_absence then
   update public.attendance_records set
    check_in_at=p_checkin_captured_at, status=st,
    submitted_name=canonical_name, submitted_matric_number=canonical_matric,
    risk_flags=risk, flag_reason=case when cardinality(risk)>0 then array_to_string(risk,',') end,
    photo_url=p_photo_url,
    location_lat=case when (loc->>'status') in ('WITHIN_RADIUS','CAPTURED','OUTSIDE_RADIUS','INACCURATE') then p_location_lat else null end,
    location_lng=case when (loc->>'status') in ('WITHIN_RADIUS','CAPTURED','OUTSIDE_RADIUS','INACCURATE') then p_location_lng else null end,
    location_accuracy_meters=case when (loc->>'status') in ('WITHIN_RADIUS','CAPTURED','OUTSIDE_RADIUS','INACCURATE') then p_location_accuracy_meters else null end,
    location_verified=loc_verified,
    location_captured_at=case when (loc->>'status') in ('WITHIN_RADIUS','CAPTURED','OUTSIDE_RADIUS','INACCURATE') then captured_at else null end,
    location_distance_meters=(loc->>'distance_meters')::double precision,
    location_status=loc->>'status', verification_mode=cls.verification_mode,
    checkin_captured_at=p_checkin_captured_at, offline_captured=true, updated_at=now_at
   where id=existing.id;
  else
  insert into public.attendance_records(
   organization_id,class_session_id,student_id,check_in_at,status,
   submitted_name,submitted_matric_number,risk_flags,flag_reason,
   photo_url,location_lat,location_lng,location_accuracy_meters,location_verified,location_captured_at,location_distance_meters,location_status,verification_mode,
   checkin_captured_at,offline_captured
  ) values(
   p_organization_id,p_class_id,person,(case when offline then p_checkin_captured_at else now_at end),st,
   canonical_name,canonical_matric,risk,case when cardinality(risk)>0 then array_to_string(risk,',') end,
   p_photo_url,
   case when (loc->>'status') in ('WITHIN_RADIUS','CAPTURED','OUTSIDE_RADIUS','INACCURATE') then p_location_lat else null end,
   case when (loc->>'status') in ('WITHIN_RADIUS','CAPTURED','OUTSIDE_RADIUS','INACCURATE') then p_location_lng else null end,
   case when (loc->>'status') in ('WITHIN_RADIUS','CAPTURED','OUTSIDE_RADIUS','INACCURATE') then p_location_accuracy_meters else null end,
   loc_verified,
   case when (loc->>'status') in ('WITHIN_RADIUS','CAPTURED','OUTSIDE_RADIUS','INACCURATE') then captured_at else null end,
   (loc->>'distance_meters')::double precision,
   loc->>'status',
   cls.verification_mode,
   p_checkin_captured_at,offline
  );
  end if;

  insert into public.registered_devices(organization_id,student_id,device_hash)
  values(p_organization_id,person,p_device_hash) on conflict(organization_id,student_id,device_hash) do update set last_seen_at=now_at;
  insert into public.attendance_device_uses(organization_id,class_session_id,student_id,device_hash)
  values(p_organization_id,p_class_id,person,p_device_hash) on conflict do nothing;

  if 'POSSIBLE_PROXY_ATTENDANCE' = any(risk) then
   for shared_rec in select distinct du.student_id from public.attendance_device_uses du
    where du.class_session_id=p_class_id and du.device_hash=p_device_hash and du.student_id<>person loop
    insert into public.attendance_flags(organization_id,class_session_id,student_id,reason)
    values(p_organization_id,p_class_id,person,'POSSIBLE_PROXY_ATTENDANCE'),
          (p_organization_id,p_class_id,shared_rec.student_id,'POSSIBLE_PROXY_ATTENDANCE') on conflict do nothing;
   end loop;
  end if;

  if (loc->>'status')='OUTSIDE_RADIUS' then
   insert into public.attendance_flags(organization_id,class_session_id,student_id,reason)
   values(p_organization_id,p_class_id,person,'OUTSIDE_RADIUS') on conflict do nothing;
  elsif (loc->>'status')='INACCURATE' then
   insert into public.attendance_flags(organization_id,class_session_id,student_id,reason)
   values(p_organization_id,p_class_id,person,'LOW_GPS_ACCURACY') on conflict do nothing;
  end if;

  result:=jsonb_build_object(
   'ok',true,
   'status',st::text,
   'message','Attendance recorded.',
   'recorded_at',(case when offline then p_checkin_captured_at else now_at end),
   'offline_captured',offline,
   'captured_at',p_checkin_captured_at,
   'corrected_absence',correcting_absence,
   'course_code',(select code from public.courses where id=cls.course_id),
   'full_name',canonical_name,
   'matric_number',canonical_matric,
   'photo_url',p_photo_url,
   'location_verified',loc_verified,
   'location_status',loc->>'status',
   'needs_review',cardinality(risk)>0 or (loc->>'status') in ('OUTSIDE_RADIUS','INACCURATE'),
   'risk_flags',risk
  );
  outcome:=st::text;
 end if;

 insert into public.attendance_scan_requests(organization_id,class_session_id,student_id,request_id,nonce,outcome,result)
 values(p_organization_id,p_class_id,person,p_request_id,p_nonce,outcome,result);

 return result;
end;
$function$;


revoke all on function public.school_attend_accountless(uuid, uuid, uuid, text, text, text, text, uuid, text, double precision, double precision, double precision, timestamptz, timestamptz) from public, anon, authenticated, service_role;
grant execute on function public.school_attend_accountless(uuid, uuid, uuid, text, text, text, text, uuid, text, double precision, double precision, double precision, timestamptz, timestamptz) to service_role;

-- school_snapshot: the 20261204000000 definition plus the offline label and
-- capture time on each attendance row.
CREATE OR REPLACE FUNCTION public.school_snapshot(p_organization_id uuid, p_course_id uuid DEFAULT NULL::uuid, p_class_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare result jsonb; course_filter uuid:=p_course_id;
begin
 if not private.school_staff(p_organization_id) then raise exception 'School unavailable' using errcode='42501'; end if;
 if p_class_id is not null then
  select course_id into course_filter from public.class_sessions where id=p_class_id and organization_id=p_organization_id;
  if course_filter is null or not private.school_class_access(p_class_id) or (p_course_id is not null and p_course_id<>course_filter) then raise exception 'Class unavailable' using errcode='42501'; end if;
 end if;
 if course_filter is not null and not exists(select 1 from public.courses where id=course_filter and organization_id=p_organization_id and private.school_course_access(id)) then raise exception 'Course unavailable' using errcode='42501'; end if;
 with allowed_courses as (select * from public.courses c where c.organization_id=p_organization_id and private.school_course_access(c.id) and (course_filter is null or c.id=course_filter)),
 allowed_classes as (select c.*,s.status,s.starts_at,s.ends_at from public.class_sessions c join public.sessions s on s.id=c.id where c.course_id in(select id from allowed_courses) and (p_class_id is null or c.id=p_class_id)),
 roster as (select e.course_id,e.student_id from public.course_students e where e.course_id in(select id from allowed_courses) and (p_class_id is null or exists(select 1 from public.sessions where id=p_class_id and status='DRAFT'))
 union select c.course_id,r.student_id from public.class_roster r join allowed_classes c on c.id=r.class_session_id where p_class_id is not null)
 select jsonb_build_object(
 'organization',(select jsonb_build_object('id',id,'name',name,'mode',organization_mode,'timezone',timezone) from public.businesses where id=p_organization_id),
 'faculties',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name) order by name) from public.faculties where organization_id=p_organization_id and (unit_id is null or private.unit_visible(organization_id,unit_id))),'[]'),
 'departments',coalesce((select jsonb_agg(jsonb_build_object('id',id,'faculty_id',faculty_id,'name',name) order by name) from public.departments where organization_id=p_organization_id and (unit_id is null or private.unit_visible(organization_id,unit_id))),'[]'),
 'courses',coalesce((select jsonb_agg(jsonb_build_object('id',id,'department_id',department_id,'code',code,'title',title) order by code) from allowed_courses),'[]'),
 'students',coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'full_name',p.full_name,'matric_number',sp.matric_number,'department_id',sp.department_id,'level',sp.level,'programme',sp.programme) order by p.full_name) from public.people p join public.school_profiles sp on sp.id=p.id where p.id in(select student_id from roster)),'[]'),
 'enrollments',coalesce((select jsonb_agg(to_jsonb(r)) from roster r),'[]'),
 'lecturers',coalesce((select jsonb_agg(jsonb_build_object('course_id',l.course_id,'clerk_user_id',l.clerk_user_id,'display_name',l.display_name)) from (select course_id,clerk_user_id,display_name from public.course_lecturers where course_id in(select id from allowed_courses) and (p_class_id is null or exists(select 1 from public.sessions where id=p_class_id and status='DRAFT')) union all select c.course_id,l.clerk_user_id,l.display_name from public.class_lecturers l join allowed_classes c on c.id=l.class_session_id where p_class_id is not null) l),'[]'),
 'classes',coalesce((select jsonb_agg(jsonb_build_object('id',id,'course_id',course_id,'status',status,'starts_at',starts_at,'ends_at',ends_at,'late_after_minutes',late_after_minutes,'checkout_enabled',checkout_enabled,'arrival_open',arrival_open,'departure_required',departure_required,'planned_ends_at',planned_ends_at,'verification_mode',verification_mode,'title',title,'location_lat',location_lat,'location_lng',location_lng,'geofence_radius_meters',geofence_radius_meters,'location_accuracy_meters',location_accuracy_meters) order by starts_at desc) from allowed_classes),'[]'),
 'attendance',coalesce((select jsonb_agg(jsonb_build_object('id',id,'class_session_id',class_session_id,'student_id',student_id,'check_in_at',check_in_at,'check_out_at',check_out_at,'status',status,'flag_reason',flag_reason,'submitted_name',submitted_name,'submitted_matric_number',submitted_matric_number,'photo_url', case when photo_url is null or left(photo_url, 5) = 'data:' then null else photo_url end, 'has_photo', photo_url is not null,'location_lat',location_lat,'location_lng',location_lng,'location_accuracy_meters',location_accuracy_meters,'location_verified',location_verified,'location_captured_at',location_captured_at,'location_distance_meters',location_distance_meters,'location_status',location_status,'verification_mode',verification_mode,'offline_captured',offline_captured,'checkin_captured_at',checkin_captured_at)) from public.attendance_records where class_session_id in(select id from allowed_classes)),'[]'),
 'flags',coalesce((select jsonb_agg(jsonb_build_object('id',id,'class_session_id',class_session_id,'student_id',student_id,'reason',reason,'created_at',created_at,'resolved_at',resolved_at,'resolution',resolution)) from public.attendance_flags where class_session_id in(select id from allowed_classes)),'[]')
 ) into result;
 return result;
end $function$;
