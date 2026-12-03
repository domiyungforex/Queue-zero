-- 20261203020000_attendance_geofence_flags.sql
-- Attendance geofence and flagging repair, in four parts:
-- 1. private.school_location_assessment now credits the GPS fix's own accuracy
--    (mirror of lib/school/location.ts): a student is inside when
--    distance - accuracy <= radius, so a drifting fix taken at the class pin no
--    longer fails on the raw point alone. A reading whose accuracy circle
--    cannot reach the zone is INACCURATE rather than OUTSIDE when the accuracy
--    is wider than the zone itself.
-- 2. attendance_flags gains the OUTSIDE_RADIUS and LOW_GPS_ACCURACY reasons.
-- 3. school_attend_accountless and school_record_identified_attendance no
--    longer hard-block a check-in whose location is not WITHIN_RADIUS. The
--    record is stored with its real location_status (and the reading itself),
--    and a matching lecturer-review flag is raised instead.
-- 4. The attendance_flags inserts dropped by 20261124120000 are restored:
--    shared-device POSSIBLE_PROXY_ATTENDANCE for both students, and a
--    DUPLICATE_SCAN flag on a genuine repeat scan.

create or replace function private.school_location_assessment(
  p_session_lat double precision,
  p_session_lng double precision,
  p_radius integer,
  p_lat double precision,
  p_lng double precision,
  p_accuracy double precision
) returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
declare
  distance double precision;
  radius integer;
  nearest double precision;
  required boolean := p_session_lat is not null and p_session_lng is not null;
begin
  if p_lat is null and p_lng is null then
    return jsonb_build_object(
      'status', case when required then 'UNAVAILABLE' else 'NOT_REQUIRED' end,
      'verified', false,
      'distance_meters', null,
      'message', case when required then 'Location was not captured. Allow location access and try again.' else 'Location was not required for this session.' end
    );
  end if;
  if p_lat is null or p_lng is null or p_lat < -90 or p_lat > 90 or p_lng < -180 or p_lng > 180
     or (p_accuracy is not null and (p_accuracy < 0 or p_accuracy > 100000)) then
    return jsonb_build_object('status','INVALID','verified',false,'distance_meters',null,'message','The location coordinates were not valid. Try again.');
  end if;
  if not required then
    return jsonb_build_object('status','CAPTURED','verified',false,'distance_meters',null,'message','Location captured. This session has no attendance zone to compare against.');
  end if;
  radius := least(5000, greatest(10, coalesce(p_radius, 100)));
  distance := 6371000 * 2 * asin(sqrt(
    sin(radians(p_lat - p_session_lat) / 2) ^ 2
    + cos(radians(p_session_lat)) * cos(radians(p_lat)) * sin(radians(p_lng - p_session_lng) / 2) ^ 2
  ));
  if p_accuracy is not null and p_accuracy > greatest(radius, 300) then
    return jsonb_build_object('status','INACCURATE','verified',false,'distance_meters',round(distance::numeric, 1),'message',format('GPS accuracy is too low (±%s m) to confirm the attendance zone. Move outdoors and try again.', round(p_accuracy::numeric)));
  end if;
  -- Credit the fix's own accuracy: the student's true position may be as close
  -- as distance - accuracy, so a drifting fix at the pin still counts as inside.
  nearest := distance - coalesce(p_accuracy, 0);
  if nearest <= radius then
    return jsonb_build_object('status','WITHIN_RADIUS','verified',true,'distance_meters',round(distance::numeric, 1),'message',format('Inside the attendance zone (%s m from the class location). This is a GPS reading, not proof of presence by itself.', round(distance::numeric)));
  end if;
  if p_accuracy is not null and p_accuracy > radius then
    -- The accuracy circle cannot reach the zone, but a reading this imprecise
    -- cannot place the student outside the zone either.
    return jsonb_build_object('status','INACCURATE','verified',false,'distance_meters',round(distance::numeric, 1),'message',format('GPS accuracy is too low (±%s m) to confirm the attendance zone.', round(p_accuracy::numeric)));
  end if;
  return jsonb_build_object('status','OUTSIDE_RADIUS','verified',false,'distance_meters',round(distance::numeric, 1),'message',format('Outside the attendance zone (%s m away; allowed within %s m).', round(distance::numeric), radius));
end $$;

-- Extend the flag reasons. The original check constraint is unnamed in the
-- create table, so find it by its definition before replacing it.
do $$
declare
  flag_reason_check text;
begin
  select conname into flag_reason_check
  from pg_constraint
  where conrelid = 'public.attendance_flags'::regclass
    and contype = 'c'
    and pg_get_constraintdef(oid) like '%POSSIBLE_PROXY_ATTENDANCE%';
  if flag_reason_check is not null then
    execute format('alter table public.attendance_flags drop constraint %I', flag_reason_check);
  end if;
end $$;

alter table public.attendance_flags
  add constraint attendance_flags_reason_check
  check (reason in ('POSSIBLE_PROXY_ATTENDANCE','DUPLICATE_SCAN','THIRD_SCAN','OUTSIDE_RADIUS','LOW_GPS_ACCURACY'));

-- school_record_identified_attendance: identical to the 20261124120000
-- definition except the location hard block is gone, the reading is stored
-- for flagged verdicts too, location flags and the duplicate flag are
-- written, and the result carries location_status and needs_review.
create or replace function public.school_record_identified_attendance(
  p_organization_id uuid,
  p_student_id uuid,
  p_class_id uuid,
  p_photo_path text,
  p_method text,
  p_device_hash text,
  p_location_lat double precision default null,
  p_location_lng double precision default null,
  p_location_accuracy_meters double precision default null,
  p_location_captured_at timestamptz default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  cls public.class_sessions%rowtype;
  now_at timestamptz := clock_timestamp();
  st public.attendance_status;
  existing timestamptz;
  method text := case when p_method = 'MANUAL_DECLARED' then 'MANUAL_DECLARED' else 'LIVE_PHOTO' end;
  status_label text;
  loc jsonb;
  captured_at timestamptz;
  student_exists boolean;
begin
  if p_device_hash is null or p_device_hash !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('ok', false, 'message', 'This device could not be verified. Reload and try again.');
  end if;
  if method = 'LIVE_PHOTO' and (p_photo_path is null or p_photo_path !~ ('^checks/' || p_organization_id::text || '/' || p_class_id::text || '/[0-9a-f-]{36}\.(jpg|png|webp)$')) then
    return jsonb_build_object('ok', false, 'message', 'The live photograph was not stored. Attendance was not recorded.');
  end if;

  select * into cls from public.class_sessions where id = p_class_id and organization_id = p_organization_id;
  if not found then
    return jsonb_build_object('ok', false, 'message', 'That attendance session is not available.');
  end if;
  if not exists (
    select 1 from public.sessions s
    where s.id = cls.id and s.status = 'OPEN'
  ) or not cls.arrival_open or cls.qr_revoked_at is not null
    or (cls.attendance_closes_at is not null and cls.attendance_closes_at <= now_at) then
    return jsonb_build_object('ok', false, 'message', 'Attendance for this session is closed.');
  end if;

  -- Verify student belongs to this organization
  select exists (
    select 1 from public.people p
    where p.id = p_student_id and p.organization_id = p_organization_id and p.type = 'STUDENT'
  ) into student_exists;
  if not student_exists then
    return jsonb_build_object('ok', false, 'message', 'Student is not registered at this institution.');
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_class_id::text || ':' || p_student_id::text, 0));
  select check_in_at into existing from public.attendance_records
  where class_session_id = p_class_id and student_id = p_student_id;
  if existing is not null then
    insert into public.attendance_flags(organization_id, class_session_id, student_id, reason)
    values (p_organization_id, p_class_id, p_student_id, 'DUPLICATE_SCAN') on conflict do nothing;
    return jsonb_build_object('ok', false, 'code', 'DUPLICATE', 'message', 'Attendance is already recorded for this session.');
  end if;

  loc := private.school_location_assessment(cls.location_lat, cls.location_lng, cls.geofence_radius_meters, p_location_lat, p_location_lng, p_location_accuracy_meters);
  captured_at := case
    when (loc->>'status') in ('WITHIN_RADIUS', 'CAPTURED', 'OUTSIDE_RADIUS', 'INACCURATE')
      and p_location_captured_at is not null
      and p_location_captured_at <= clock_timestamp() + interval '2 minutes'
      and p_location_captured_at >= clock_timestamp() - interval '15 minutes'
    then p_location_captured_at else clock_timestamp()
  end;

  st := case
    when now_at > (select starts_at from public.sessions where id = p_class_id) + make_interval(mins => cls.late_after_minutes)
    then 'LATE'::public.attendance_status else 'PRESENT'::public.attendance_status
  end;
  status_label := case when method = 'LIVE_PHOTO' then 'CAPTURED_NOT_COMPARED' else 'MANUAL_NOT_BIOMETRIC' end;

  update public.attendance_records
  set check_in_at = now_at, status = st, live_photo_path = p_photo_path,
      verification_method = method, verification_status = status_label, updated_at = now_at,
      location_lat = case when (loc->>'status') in ('WITHIN_RADIUS','CAPTURED','OUTSIDE_RADIUS','INACCURATE') then p_location_lat else null end,
      location_lng = case when (loc->>'status') in ('WITHIN_RADIUS','CAPTURED','OUTSIDE_RADIUS','INACCURATE') then p_location_lng else null end,
      location_accuracy_meters = case when (loc->>'status') in ('WITHIN_RADIUS','CAPTURED','OUTSIDE_RADIUS','INACCURATE') then p_location_accuracy_meters else null end,
      location_captured_at = case when (loc->>'status') in ('WITHIN_RADIUS','CAPTURED','OUTSIDE_RADIUS','INACCURATE') then captured_at else null end,
      location_distance_meters = (loc->>'distance_meters')::double precision,
      location_status = loc->>'status',
      location_verified = coalesce((loc->>'verified')::boolean, false)
  where class_session_id = p_class_id and student_id = p_student_id and check_in_at is null;

  if not found then
    insert into public.attendance_records (
      organization_id, class_session_id, student_id, check_in_at, status,
      submitted_name, submitted_matric_number, photo_url, live_photo_path,
      verification_mode, verification_method, verification_status,
      location_lat, location_lng, location_accuracy_meters, location_captured_at,
      location_distance_meters, location_status, location_verified
    )
    select p_organization_id, p_class_id, p_student_id, now_at, st,
           p.full_name, sp.matric_number, null, p_photo_path,
           cls.verification_mode, method, status_label,
           case when (loc->>'status') in ('WITHIN_RADIUS','CAPTURED','OUTSIDE_RADIUS','INACCURATE') then p_location_lat else null end,
           case when (loc->>'status') in ('WITHIN_RADIUS','CAPTURED','OUTSIDE_RADIUS','INACCURATE') then p_location_lng else null end,
           case when (loc->>'status') in ('WITHIN_RADIUS','CAPTURED','OUTSIDE_RADIUS','INACCURATE') then p_location_accuracy_meters else null end,
           case when (loc->>'status') in ('WITHIN_RADIUS','CAPTURED','OUTSIDE_RADIUS','INACCURATE') then captured_at else null end,
           (loc->>'distance_meters')::double precision,
           loc->>'status',
           coalesce((loc->>'verified')::boolean, false)
    from public.people p
    join public.school_profiles sp on sp.id = p.id
    where p.id = p_student_id and p.organization_id = p_organization_id;
  end if;

  if (loc->>'status') = 'OUTSIDE_RADIUS' then
    insert into public.attendance_flags(organization_id, class_session_id, student_id, reason)
    values (p_organization_id, p_class_id, p_student_id, 'OUTSIDE_RADIUS') on conflict do nothing;
  elsif (loc->>'status') = 'INACCURATE' then
    insert into public.attendance_flags(organization_id, class_session_id, student_id, reason)
    values (p_organization_id, p_class_id, p_student_id, 'LOW_GPS_ACCURACY') on conflict do nothing;
  end if;

  return jsonb_build_object(
    'ok', true,
    'status', st::text,
    'course_code', (select code from public.courses where id = cls.course_id),
    'message', 'Attendance recorded.',
    'location_status', loc->>'status',
    'location_verified', coalesce((loc->>'verified')::boolean, false),
    'needs_review', (loc->>'status') in ('OUTSIDE_RADIUS', 'INACCURATE')
  );
end $$;

-- school_attend_accountless: identical to the 20261124120000 definition
-- except the location hard block is gone, the reading is stored for flagged
-- verdicts too, the shared-device and duplicate flags are restored, location
-- flags are written, and the result carries message, location_status and
-- needs_review (message restores the key the client result schema requires).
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
  p_location_captured_at timestamp with time zone DEFAULT NULL::timestamp with time zone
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
begin
 perform set_config('turnmark.block_student_create', 'on', true);
 if p_request_id is null or p_nonce is null or p_device_hash is null or p_network_hash is null or length(clean_name) not between 1 and 160
    or length(clean_matric) not between 1 and 80
    or p_device_hash !~ '^[0-9a-f]{64}$' or p_network_hash !~ '^[0-9a-f]{64}$'
 then raise exception 'Invalid attendance request' using errcode='22023'; end if;

 select cs.* into cls from public.class_sessions cs
 where cs.id=p_class_id and cs.organization_id=p_organization_id;
 if not found then raise exception 'Class unavailable' using errcode='42501'; end if;

 matric_key:=encode(extensions.digest(convert_to(p_organization_id::text||':'||private.normalized_matric(clean_matric),'UTF8'),'sha256'),'hex');
 select r.* into prior from public.attendance_scan_requests r
 join public.school_profiles sp on sp.id=r.student_id
 where r.class_session_id=p_class_id and r.request_id=p_request_id and r.nonce=p_nonce
 and private.normalized_matric(sp.matric_number)=private.normalized_matric(clean_matric);
 if found then return prior.result; end if;

 if (select count(*) from public.attendance_submission_limits where class_session_id=p_class_id and device_hash=p_device_hash and created_at>now_at-interval '10 minutes')>=20
    or (select count(*) from public.attendance_submission_limits where class_session_id=p_class_id and matric_hash=matric_key and created_at>now_at-interval '10 minutes')>=10
    or (select count(*) from public.attendance_submission_limits where class_session_id=p_class_id and network_hash=p_network_hash and created_at>now_at-interval '10 minutes')>=300 then
  insert into public.attendance_submission_limits(organization_id,class_session_id,device_hash,network_hash,matric_hash,outcome)
  values(p_organization_id,p_class_id,p_device_hash,p_network_hash,matric_key,'RATE_LIMITED');
  return jsonb_build_object('ok',false,'status','RATE_LIMITED','message','Too many attempts. Wait a moment or ask your lecturer for help.');
 end if;

 if not exists(select 1 from public.attendance_qr_nonces where nonce=p_nonce and organization_id=p_organization_id and class_session_id=p_class_id and expires_at>now_at)
    or cls.qr_revoked_at is not null or not cls.arrival_open
    or not exists(select 1 from public.sessions where id=p_class_id and status='OPEN')
    or (cls.attendance_closes_at is not null and cls.attendance_closes_at<=now_at) then
  insert into public.attendance_submission_limits(organization_id,class_session_id,device_hash,network_hash,matric_hash,outcome)
  values(p_organization_id,p_class_id,p_device_hash,p_network_hash,matric_key,'CLOSED');
  return jsonb_build_object('ok',false,'status','CLOSED','message','Attendance for this class is closed.');
 end if;

 loc := private.school_location_assessment(cls.location_lat, cls.location_lng, cls.geofence_radius_meters, p_location_lat, p_location_lng, p_location_accuracy_meters);
 loc_verified := coalesce((loc->>'verified')::boolean, false);
 captured_at := case
  when (loc->>'status') in ('WITHIN_RADIUS','CAPTURED','OUTSIDE_RADIUS','INACCURATE')
    and p_location_captured_at is not null
    and p_location_captured_at <= clock_timestamp() + interval '2 minutes'
    and p_location_captured_at >= clock_timestamp() - interval '15 minutes'
  then p_location_captured_at else clock_timestamp()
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

 if exists(select 1 from public.attendance_records where class_session_id=p_class_id and student_id=person) then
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
  now_at:=clock_timestamp();
  st:=case when now_at>(select starts_at from public.sessions where id=p_class_id)+make_interval(mins=>cls.late_after_minutes)
    then 'LATE'::public.attendance_status else 'PRESENT'::public.attendance_status end;

  insert into public.attendance_records(
   organization_id,class_session_id,student_id,check_in_at,status,
   submitted_name,submitted_matric_number,risk_flags,flag_reason,
   photo_url,location_lat,location_lng,location_accuracy_meters,location_verified,location_captured_at,location_distance_meters,location_status,verification_mode
  ) values(
   p_organization_id,p_class_id,person,now_at,st,
   canonical_name,canonical_matric,risk,case when cardinality(risk)>0 then array_to_string(risk,',') end,
   p_photo_url,
   case when (loc->>'status') in ('WITHIN_RADIUS','CAPTURED','OUTSIDE_RADIUS','INACCURATE') then p_location_lat else null end,
   case when (loc->>'status') in ('WITHIN_RADIUS','CAPTURED','OUTSIDE_RADIUS','INACCURATE') then p_location_lng else null end,
   case when (loc->>'status') in ('WITHIN_RADIUS','CAPTURED','OUTSIDE_RADIUS','INACCURATE') then p_location_accuracy_meters else null end,
   loc_verified,
   case when (loc->>'status') in ('WITHIN_RADIUS','CAPTURED','OUTSIDE_RADIUS','INACCURATE') then captured_at else null end,
   (loc->>'distance_meters')::double precision,
   loc->>'status',
   cls.verification_mode
  );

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
   'recorded_at',now_at,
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
