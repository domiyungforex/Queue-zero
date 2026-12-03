-- 20261203030000_attendance_network_resilience.sql
-- Attendance under real classroom network conditions, four parts:
-- 1. Rate limits sized for shared devices and shared networks:
--    school_identify_student allows 60 lookups per device per 10 minutes
--    (was 8, which blocked the ninth student on a shared phone), and
--    school_attend_accountless allows 120 submissions per device per
--    session per 10 minutes (was 20). The matric (10) and network (300)
--    counters are unchanged. A blocked attempt is still logged in
--    attendance_submission_limits; a review flag is not possible at that
--    point because the student is not yet identified.
-- 2. school_register_student returns a distinct ALREADY_REGISTERED success
--    when a registration retry carries the same matric and the same person
--    details as the stored record (the lost-response lockout). A matric
--    that matches with different details still returns DUPLICATE.
-- 3. school_record_identified_attendance gains the same request id
--    idempotency the accountless flow already has: pass p_request_id and a
--    retry returns the stored result (marked replayed) instead of a
--    duplicate error. The old signature is dropped and the grants are
--    re-applied to the new one. attendance_scan_requests.nonce becomes
--    nullable so the identified flow can store results there; the
--    accountless flow still always writes its QR nonce.
-- 4. The two RPC bodies otherwise match their current definitions
--    (20261124120000 for identify, 20261120120000 for register, and
--    20261203020000 for the two attendance RPCs).

alter table public.attendance_scan_requests alter column nonce drop not null;

create or replace function public.school_identify_student(
  p_organization_id uuid,
  p_matric_number text,
  p_device_hash text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  clean_matric text := upper(btrim(coalesce(p_matric_number, '')));
  person uuid;
  rec record;
  attempts integer;
begin
  if p_device_hash is null or p_device_hash !~ '^[0-9a-f]{64}$' or length(clean_matric) not between 1 and 80 then
    return jsonb_build_object('ok', false, 'code', 'INVALID', 'message', 'Enter the matriculation number issued by your institution.');
  end if;
  if not exists (select 1 from public.businesses where id = p_organization_id and organization_mode in ('SCHOOL', 'HYBRID')) then
    return jsonb_build_object('ok', false, 'code', 'UNKNOWN', 'message', 'No active attendance session was found for that matriculation number.');
  end if;

  select count(*) into attempts from public.attendance_identity_lookups
  where organization_id = p_organization_id and device_hash = p_device_hash and created_at > clock_timestamp() - interval '10 minutes';
  insert into public.attendance_identity_lookups (organization_id, device_hash) values (p_organization_id, p_device_hash);
  if attempts >= 60 then
    return jsonb_build_object('ok', false, 'code', 'RATE_LIMITED', 'message', 'Too many lookups. Wait a few minutes and try again.');
  end if;

  select p.id, p.full_name, sp.matric_number, sp.level, sp.reference_photo_path,
         d.name as department_name, f.name as faculty_name
  into rec
  from public.school_profiles sp
  join public.people p on p.id = sp.id
  left join public.departments d on d.id = sp.department_id
  left join public.faculties f on f.id = d.faculty_id
  where sp.organization_id = p_organization_id
    and private.normalized_matric(sp.matric_number) = private.normalized_matric(clean_matric);

  if rec.id is null then
    return jsonb_build_object('ok', false, 'code', 'UNKNOWN', 'message', 'That matriculation number is not registered at this institution.');
  end if;
  person := rec.id;

  return jsonb_build_object(
    'ok', true,
    'student_id', person,
    'full_name', rec.full_name,
    'matric_number', rec.matric_number,
    'faculty', rec.faculty_name,
    'department', rec.department_name,
    'level', rec.level,
    'has_photo', rec.reference_photo_path is not null,
    'photo_path', rec.reference_photo_path,
    'sessions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', cs.id,
        'code', c.code,
        'title', c.title,
        'session_title', cs.title,
        'starts_at', s.starts_at,
        'location_required', (cs.location_lat is not null and cs.location_lng is not null),
        'location_lat', cs.location_lat,
        'location_lng', cs.location_lng,
        'geofence_radius_meters', cs.geofence_radius_meters,
        'is_enrolled', exists(
          select 1 from public.course_students csub
          where csub.course_id = cs.course_id and csub.student_id = person
        ) or exists(
          select 1 from public.class_roster rsub
          where rsub.class_session_id = cs.id and rsub.student_id = person
        )
      ) order by
        case when exists(
          select 1 from public.course_students csub
          where csub.course_id = cs.course_id and csub.student_id = person
        ) or exists(
          select 1 from public.class_roster rsub
          where rsub.class_session_id = cs.id and rsub.student_id = person
        ) then 0 else 1 end,
        s.starts_at)
      from public.class_sessions cs
      join public.sessions s on s.id = cs.id
      join public.courses c on c.id = cs.course_id
      where cs.organization_id = p_organization_id
        and s.status = 'OPEN'
        and cs.arrival_open
        and cs.qr_revoked_at is null
        and (cs.attendance_closes_at is null or cs.attendance_closes_at > clock_timestamp())
    ), '[]'::jsonb)
  );
end $$;

create or replace function public.school_register_student(
  p_organization_id uuid,
  p_full_name text,
  p_matric_number text,
  p_faculty_id uuid,
  p_department_id uuid,
  p_level text,
  p_email text,
  p_phone text,
  p_consent boolean,
  p_photo_path text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  person uuid;
  clean_name text := btrim(p_full_name);
  clean_matric text := btrim(p_matric_number);
  clean_email text := nullif(lower(btrim(coalesce(p_email, ''))), '');
  clean_phone text := nullif(btrim(coalesce(p_phone, '')), '');
  clean_level text := btrim(p_level);
  existing_id uuid;
  existing_matric text;
  existing_name text;
  existing_email text;
  existing_department uuid;
  existing_level text;
  existing_phone text;
begin
  if not exists (select 1 from public.businesses where id = p_organization_id and organization_mode in ('SCHOOL', 'HYBRID')) then
    return jsonb_build_object('ok', false, 'message', 'This institution is not accepting registration.');
  end if;
  if p_consent is not true then
    return jsonb_build_object('ok', false, 'message', 'Registration needs your consent to store a reference photograph.');
  end if;
  if p_photo_path is null or p_photo_path !~ ('^reference/' || p_organization_id::text || '/[0-9a-f-]{36}\.(jpg|png|webp)$') then
    return jsonb_build_object('ok', false, 'message', 'A reference photograph must be stored before the profile is created.');
  end if;
  if length(clean_name) not between 1 and 160 or length(clean_matric) not between 1 and 80 or length(clean_level) not between 1 and 40 then
    return jsonb_build_object('ok', false, 'message', 'Check the name, matriculation number and academic level.');
  end if;
  if clean_email is not null and clean_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then
    return jsonb_build_object('ok', false, 'message', 'Enter a valid email address or leave it blank.');
  end if;
  if clean_phone is not null and length(clean_phone) not between 7 and 20 then
    return jsonb_build_object('ok', false, 'message', 'Enter a valid phone number or leave it blank.');
  end if;
  if clean_email is null and clean_phone is null then
    return jsonb_build_object('ok', false, 'message', 'Add an email address or a phone number.');
  end if;
  if not exists (
    select 1 from public.departments d
    where d.id = p_department_id and d.organization_id = p_organization_id and d.faculty_id = p_faculty_id
  ) then
    return jsonb_build_object('ok', false, 'message', 'Choose a department that belongs to the selected faculty.');
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_organization_id::text || ':' || private.normalized_matric(clean_matric), 7));
  select sp.id, sp.matric_number, p.full_name, p.email, sp.department_id, sp.level, sp.phone
  into existing_id, existing_matric, existing_name, existing_email, existing_department, existing_level, existing_phone
  from public.school_profiles sp
  join public.people p on p.id = sp.id
  where sp.organization_id = p_organization_id
    and private.normalized_matric(sp.matric_number) = private.normalized_matric(clean_matric);
  if existing_id is not null then
    -- A retry of the student's own completed registration is not a conflict:
    -- this is the lost-response case, where the first attempt committed but
    -- the student never saw the confirmation. It only counts as the same
    -- person when every detail the form carries matches the stored record
    -- (name, department, level, and email and phone where supplied). The
    -- photograph is not compared: each attempt uploads a fresh one. Anything
    -- less than a full match stays a genuine DUPLICATE below.
    if private.normalized_student_name(existing_name) = private.normalized_student_name(clean_name)
       and existing_department = p_department_id
       and existing_level = clean_level
       and (clean_email is null or existing_email is not distinct from clean_email)
       and (clean_phone is null or existing_phone is not distinct from clean_phone)
    then
      return jsonb_build_object(
        'ok', true,
        'code', 'ALREADY_REGISTERED',
        'student_id', existing_id,
        'matric_number', existing_matric,
        'message', 'You are already registered. You can mark your attendance.'
      );
    end if;
    return jsonb_build_object(
      'ok', false,
      'code', 'DUPLICATE',
      'student_id', existing_id,
      'matric_number', existing_matric,
      'message', 'This matriculation number is already registered at this institution. The registered number was not changed.'
    );
  end if;
  if clean_email is not null and exists (select 1 from public.people where organization_id = p_organization_id and email = clean_email) then
    return jsonb_build_object('ok', false, 'message', 'That email is already used at this institution.');
  end if;

  insert into public.people (organization_id, type, full_name, email)
  values (p_organization_id, 'STUDENT', clean_name, clean_email)
  returning id into person;

  insert into public.school_profiles (
    id, organization_id, department_id, matric_number, level, phone,
    reference_photo_path, photo_enrolled_at, consent_at, consent_version
  ) values (
    person, p_organization_id, p_department_id, clean_matric, clean_level, clean_phone,
    p_photo_path, clock_timestamp(), clock_timestamp(), '2026-11-student-photo-v1'
  );

  return jsonb_build_object(
    'ok', true,
    'student_id', person,
    'matric_number', clean_matric,
    'message', 'Registration saved. Use this same matriculation number the next time you attend.'
  );
exception
  when unique_violation then
    return jsonb_build_object('ok', false, 'code', 'DUPLICATE', 'message', 'This matriculation number or email is already registered. The existing number was not changed.');
end $$;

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

 if (select count(*) from public.attendance_submission_limits where class_session_id=p_class_id and device_hash=p_device_hash and created_at>now_at-interval '10 minutes')>=120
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

drop function if exists public.school_record_identified_attendance(uuid, uuid, uuid, text, text, text, double precision, double precision, double precision, timestamptz);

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
  p_location_captured_at timestamptz default null,
  p_request_id uuid default null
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
  replay jsonb;
  final_result jsonb;
begin
  if p_device_hash is null or p_device_hash !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('ok', false, 'message', 'This device could not be verified. Reload and try again.');
  end if;

  -- Idempotent retry: a submission whose response was lost returns its
  -- stored result instead of a duplicate error or a second record.
  if p_request_id is not null then
    select result into replay from public.attendance_scan_requests
    where class_session_id = p_class_id and student_id = p_student_id and request_id = p_request_id;
    if found then
      return replay || jsonb_build_object('replayed', true);
    end if;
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
  if p_request_id is not null then
    select result into replay from public.attendance_scan_requests
    where class_session_id = p_class_id and student_id = p_student_id and request_id = p_request_id;
    if found then
      return replay || jsonb_build_object('replayed', true);
    end if;
  end if;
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

  final_result := jsonb_build_object(
    'ok', true,
    'status', st::text,
    'course_code', (select code from public.courses where id = cls.course_id),
    'message', 'Attendance recorded.',
    'location_status', loc->>'status',
    'location_verified', coalesce((loc->>'verified')::boolean, false),
    'needs_review', (loc->>'status') in ('OUTSIDE_RADIUS', 'INACCURATE')
  );
  if p_request_id is not null then
    insert into public.attendance_scan_requests(organization_id, class_session_id, student_id, request_id, nonce, outcome, result)
    values (p_organization_id, p_class_id, p_student_id, p_request_id, null, st::text, final_result);
  end if;
  return final_result;
end $$;

revoke all on function public.school_record_identified_attendance(uuid, uuid, uuid, text, text, text, double precision, double precision, double precision, timestamptz, uuid) from public, anon, authenticated;
grant execute on function public.school_record_identified_attendance(uuid, uuid, uuid, text, text, text, double precision, double precision, double precision, timestamptz, uuid) to service_role;
