-- 20261203040000_programme_as_department.sql
-- A student's programme of study is their department. Institutions are
-- structured as faculties containing departments, but students think in
-- programmes: two students in the Faculty of Engineering can be in
-- different programmes, and each programme is the department their
-- attendance, exports and workspace views should group them by.
-- Three changes, no schema change:
-- 1. school_register_student accepts p_programme. The programme name is
--    resolved server-side to a departments row under the chosen faculty:
--    an existing row whose name matches (case and spacing ignored) is
--    reused, otherwise a row is created once the registration is known to
--    proceed. The resolved row becomes the profile's department_id and
--    the programme text is stored on school_profiles.programme.
--    p_department_id is still accepted for callers that have not moved
--    over yet. The ALREADY_REGISTERED behaviour from 20261203030000 is
--    preserved exactly; its department comparison now uses the resolved
--    department.
-- 2. school_import_roster stops discarding the roster CSV's programme
--    and level columns: a new student created by an import is placed in
--    the programme department under the course's faculty (found or
--    created per row), with the row's programme and level stored.
--    Existing profiles are still enrolled as-is.
-- 3. school_student_lookup reports the student's real programme first:
--    'programme' is coalesce(programme, department_name, 'General')
--    instead of the department name wearing the programme label.

drop function if exists public.school_register_student(uuid, text, text, uuid, uuid, text, text, text, boolean, text);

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
  p_photo_path text,
  p_programme text default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  person uuid;
  clean_name text := btrim(p_full_name);
  clean_matric text := btrim(p_matric_number);
  clean_email text := nullif(lower(btrim(coalesce(p_email, ''))), '');
  clean_phone text := nullif(btrim(coalesce(p_phone, '')), '');
  clean_level text := btrim(p_level);
  clean_programme text := nullif(regexp_replace(btrim(coalesce(p_programme, '')), '\s+', ' ', 'g'), '');
  resolved_department uuid;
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
  if clean_programme is not null and length(clean_programme) > 160 then
    return jsonb_build_object('ok', false, 'message', 'Check the programme of study. It is too long.');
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

  if clean_programme is not null then
    if not exists (
      select 1 from public.faculties f
      where f.id = p_faculty_id and f.organization_id = p_organization_id
    ) then
      return jsonb_build_object('ok', false, 'message', 'Choose a faculty at this institution.');
    end if;
    -- Reuse the department row this faculty already has for the programme
    -- when the names match. A missing row is only created below, once the
    -- registration itself is known to proceed, so a rejected attempt never
    -- leaves a stray department behind.
    select d.id into resolved_department
    from public.departments d
    where d.faculty_id = p_faculty_id and d.organization_id = p_organization_id
      and lower(regexp_replace(btrim(d.name), '\s+', ' ', 'g')) = lower(clean_programme)
    limit 1;
  elsif p_department_id is not null then
    if not exists (
      select 1 from public.departments d
      where d.id = p_department_id and d.organization_id = p_organization_id and d.faculty_id = p_faculty_id
    ) then
      return jsonb_build_object('ok', false, 'message', 'Choose a department that belongs to the selected faculty.');
    end if;
    resolved_department := p_department_id;
  else
    return jsonb_build_object('ok', false, 'message', 'Enter your programme of study.');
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
       and existing_department = resolved_department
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

  if clean_programme is not null and resolved_department is null then
    -- First student to name this programme under the faculty: create its
    -- department row now that the registration is proceeding. The advisory
    -- lock plus the unique(faculty_id, name) constraint keep concurrent
    -- first registrations from creating duplicates.
    perform pg_advisory_xact_lock(hashtextextended(p_organization_id::text || ':programme:' || lower(clean_programme), 11));
    insert into public.departments (organization_id, faculty_id, name)
    values (p_organization_id, p_faculty_id, clean_programme)
    on conflict (faculty_id, name) do nothing
    returning id into resolved_department;
    if resolved_department is null then
      select d.id into resolved_department
      from public.departments d
      where d.faculty_id = p_faculty_id and d.organization_id = p_organization_id
        and lower(regexp_replace(btrim(d.name), '\s+', ' ', 'g')) = lower(clean_programme)
      limit 1;
    end if;
    if resolved_department is null then
      return jsonb_build_object('ok', false, 'message', 'Your programme could not be saved. Try again.');
    end if;
  end if;

  insert into public.people (organization_id, type, full_name, email)
  values (p_organization_id, 'STUDENT', clean_name, clean_email)
  returning id into person;

  insert into public.school_profiles (
    id, organization_id, department_id, matric_number, level, programme, phone,
    reference_photo_path, photo_enrolled_at, consent_at, consent_version
  ) values (
    person, p_organization_id, resolved_department, clean_matric, clean_level, clean_programme, clean_phone,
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

revoke all on function public.school_register_student(uuid, text, text, uuid, uuid, text, text, text, boolean, text, text) from public, anon, authenticated;
grant execute on function public.school_register_student(uuid, text, text, uuid, uuid, text, text, text, boolean, text, text) to service_role;

create or replace function public.school_import_roster(p_organization_id uuid, p_course_id uuid, p_students jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare item jsonb; person uuid; department uuid; course_faculty uuid; found_department uuid; row_department uuid; full_name text; matric text; row_programme text; row_level text; inserted_count integer := 0; existing_count integer := 0;
begin
  if private.school_lock_course(p_course_id) is distinct from p_organization_id then raise exception 'Course unavailable' using errcode = '42501'; end if;
  if jsonb_typeof(p_students) is distinct from 'array' or jsonb_array_length(p_students) not between 1 and 500 then raise exception 'Provide 1 to 500 students' using errcode = '22023'; end if;
  select c.department_id, d.faculty_id into department, course_faculty
  from public.courses c
  join public.departments d on d.id = c.department_id
  where c.id = p_course_id and c.organization_id = p_organization_id;
  for item in select value from jsonb_array_elements(p_students) loop
    full_name := btrim(item->>'full_name');
    matric := btrim(item->>'matric_number');
    row_programme := nullif(regexp_replace(btrim(coalesce(item->>'programme', '')), '\s+', ' ', 'g'), '');
    row_level := nullif(btrim(coalesce(item->>'level', '')), '');
    if length(full_name) not between 1 and 160 or length(matric) not between 1 and 80
       or (row_programme is not null and length(row_programme) > 160)
       or (row_level is not null and length(row_level) > 40) then raise exception 'Invalid roster row' using errcode = '22023'; end if;
    perform pg_advisory_xact_lock(hashtextextended(p_organization_id::text || ':' || private.normalized_matric(matric), 7));
    select sp.id into person from public.school_profiles sp
    where sp.organization_id = p_organization_id
      and private.normalized_matric(sp.matric_number) = private.normalized_matric(matric)
    for update;
    if person is null then
      row_department := department;
      if row_programme is not null and course_faculty is not null then
        -- The row's programme is the student's department, under the
        -- faculty the course itself belongs to. Reuse a matching row or
        -- create it, exactly as self-registration does.
        found_department := null;
        select d.id into found_department
        from public.departments d
        where d.faculty_id = course_faculty and d.organization_id = p_organization_id
          and lower(regexp_replace(btrim(d.name), '\s+', ' ', 'g')) = lower(row_programme)
        limit 1;
        if found_department is null then
          insert into public.departments (organization_id, faculty_id, name)
          values (p_organization_id, course_faculty, row_programme)
          on conflict (faculty_id, name) do nothing
          returning id into found_department;
        end if;
        if found_department is null then
          select d.id into found_department
          from public.departments d
          where d.faculty_id = course_faculty and d.organization_id = p_organization_id
            and lower(regexp_replace(btrim(d.name), '\s+', ' ', 'g')) = lower(row_programme)
          limit 1;
        end if;
        row_department := coalesce(found_department, department);
      end if;
      insert into public.people(organization_id, type, full_name) values (p_organization_id, 'STUDENT', full_name) returning id into person;
      insert into public.school_profiles(id, organization_id, department_id, matric_number, level, programme)
      values (person, p_organization_id, row_department, matric, coalesce(row_level, 'UNSPECIFIED'), row_programme);
    elsif not exists(select 1 from public.people p where p.id = person and private.normalized_student_name(p.full_name) = private.normalized_student_name(full_name)) then
      raise exception 'Existing student name does not match roster' using errcode = '22023';
    end if;
    -- An existing profile is enrolled as-is. Its matriculation number is not updated.
    insert into public.course_students(organization_id, course_id, student_id) values (p_organization_id, p_course_id, person) on conflict do nothing;
    if found then inserted_count := inserted_count + 1; else existing_count := existing_count + 1; end if;
  end loop;
  insert into public.business_events(business_id, type, actor_user_id, metadata)
  values (p_organization_id, 'school_enroll', private.current_clerk_user_id(), jsonb_build_object('course_id', p_course_id, 'added', inserted_count, 'existing', existing_count));
  perform private.school_broadcast(p_organization_id, null);
  return jsonb_build_object('added', inserted_count, 'existing', existing_count, 'message', inserted_count || ' students added.');
end $$;

create or replace function public.school_student_lookup(
  p_organization_id uuid,
  p_class_id uuid,
  p_matric_number text
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  cls public.class_sessions%rowtype;
  clean_matric text := upper(btrim(coalesce(p_matric_number, '')));
  rec record;
begin
  select * into cls from public.class_sessions
  where id = p_class_id and organization_id = p_organization_id;
  if not found then
    return jsonb_build_object('found', false, 'message', 'Class unavailable');
  end if;
  if length(clean_matric) < 1 then
    return jsonb_build_object('found', false, 'message', 'Enter your matriculation number');
  end if;

  -- 1. Check institutional profile first: any student belonging to this organization is recognized
  select p.id, p.full_name, sp.matric_number, sp.level, sp.programme, d.name as department_name, f.name as faculty_name
  into rec
  from public.people p
  join public.school_profiles sp on sp.id = p.id and sp.organization_id = p_organization_id
  left join public.departments d on d.id = sp.department_id
  left join public.faculties f on f.id = d.faculty_id
  where p.organization_id = p_organization_id
    and p.type = 'STUDENT'
    and private.normalized_matric(sp.matric_number) = private.normalized_matric(clean_matric);

  if rec.id is not null then
    return jsonb_build_object(
      'found', true,
      'student_id', rec.id,
      'full_name', rec.full_name,
      'matric_number', rec.matric_number,
      'level', coalesce(rec.level, 'UNSPECIFIED'),
      'programme', coalesce(rec.programme, rec.department_name, 'General'),
      'department', rec.department_name,
      'faculty', rec.faculty_name
    );
  end if;

  -- 2. Fallback check on class_roster or course_students if school_profiles was not yet populated
  select p.id, p.full_name, coalesce(sp.matric_number, clean_matric) as matric_number, sp.level, sp.programme
  into rec
  from public.class_roster r
  join public.people p on p.id = r.student_id
  left join public.school_profiles sp on sp.id = r.student_id
  where r.class_session_id = p_class_id
    and (
      (sp.matric_number is not null and private.normalized_matric(sp.matric_number) = private.normalized_matric(clean_matric))
      or (p.organization_id = p_organization_id and private.normalized_matric(coalesce(sp.matric_number, '')) = private.normalized_matric(clean_matric))
    );

  if rec.id is not null then
    return jsonb_build_object(
      'found', true,
      'student_id', rec.id,
      'full_name', rec.full_name,
      'matric_number', rec.matric_number,
      'level', coalesce(rec.level, 'UNSPECIFIED'),
      'programme', coalesce(rec.programme, 'General')
    );
  end if;

  return jsonb_build_object(
    'found', false,
    'message', 'That matriculation number is not registered at this institution.'
  );
end $$;
