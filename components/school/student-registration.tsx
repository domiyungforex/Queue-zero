"use client";

import { useMemo, useState } from "react";
import { registerStudent } from "@/lib/school-student/registration";
import { FaceCapture } from "./face-capture";
import { FeedbackNotice } from "./feedback-notice";
import { CustomDropdown } from "@/components/ui/custom-dropdown";
import { matchDepartment, matchFaculty } from "@/lib/school/classification";

type Department = { id: string; faculty_id: string; name: string };
type Props = {
  organizationId: string;
  institution: string;
  faculties: { id: string; name: string }[];
  departments: Department[];
};

export function StudentRegistration(props: Props) {
  const [facultyQuery, setFacultyQuery] = useState(props.faculties[0]?.name ?? "");
  const [facultyId, setFacultyId] = useState(props.faculties[0]?.id ?? "");
  const [programmeQuery, setProgrammeQuery] = useState("");
  const [photo, setPhoto] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [ok, setOk] = useState(false);
  const [pending, setPending] = useState(false);
  const [alreadyRegistered, setAlreadyRegistered] = useState(false);

  const facultyMatch = useMemo(
    () => matchFaculty(facultyQuery, props.faculties),
    [facultyQuery, props.faculties],
  );

  const effectiveFacultyId = facultyMatch.matched?.id ?? facultyId;
  const departments = useMemo(
    () => props.departments.filter((department) => department.faculty_id === effectiveFacultyId),
    [effectiveFacultyId, props.departments],
  );

  const programmeMatch = useMemo(
    () => matchDepartment(programmeQuery, effectiveFacultyId, props.departments),
    [programmeQuery, effectiveFacultyId, props.departments],
  );

  async function submit(formData: FormData) {
    if (!photo) {
      setOk(false);
      setMessage("Capture and confirm a reference photograph before submitting.");
      return;
    }
    setPending(true);
    formData.set("photo", photo);
    formData.set("organizationId", props.organizationId);
    if (facultyMatch.matched) formData.set("facultyId", facultyMatch.matched.id);
    // The programme the student names is their department. When it matches
    // a programme the institution already has, send that exact spelling so
    // the stored department is the existing one.
    formData.set("programme", programmeMatch.matched?.name ?? programmeQuery.trim());
    try {
      const result = await registerStudent(formData);
      setOk(result.ok);
      setMessage(result.message);
      if (result.ok && "code" in result && result.code === "ALREADY_REGISTERED") {
        setAlreadyRegistered(true);
      }
    } catch {
      // A dropped connection must not strand the student on "Saving…" or
      // lose the form: the entered details and photograph stay in place.
      setOk(false);
      setMessage("The connection dropped before registration finished. Your details and photograph are still here. Check your network and submit again.");
    } finally {
      setPending(false);
    }
  }

  if (!props.faculties.length) {
    return (
      <p role="status">
        This institution has not added a faculty yet. Ask an administrator to finish school setup.
      </p>
    );
  }

  return (
    <form action={submit} className="school-form">
      <p>
        Register once at {props.institution}. Enter the matriculation number issued by your institution. TuRnMaRk
        stores that number and does not create or replace it. Later attendance only needs the same number and a new
        photograph.
      </p>
      <label>
        Full name
        <input name="fullName" required maxLength={160} autoComplete="name" />
      </label>
      <label>
        Matriculation number
        <input name="matricNumber" required maxLength={80} autoComplete="off" />
      </label>

      <label>
        Faculty (type to match or select below)
        <input
          type="text"
          list="faculty-suggestions"
          value={facultyQuery}
          onChange={(e) => {
            setFacultyQuery(e.target.value);
            const m = matchFaculty(e.target.value, props.faculties);
            if (m.matched) setFacultyId(m.matched.id);
          }}
          placeholder="e.g. Faculty of Science"
        />
        <datalist id="faculty-suggestions">
          {props.faculties.map((f) => (
            <option key={f.id} value={f.name} />
          ))}
        </datalist>
        {facultyQuery.trim() ? (
          <small>
            {facultyMatch.matched
              ? `Matched faculty: ${facultyMatch.matched.name}`
              : "No exact faculty match — select from the list below or flag for admin review."}
          </small>
        ) : null}
      </label>

      <CustomDropdown
        name="facultyId"
        label="Verified Faculty"
        value={effectiveFacultyId}
        onChange={(id) => {
          setFacultyId(id);
          const found = props.faculties.find((f) => f.id === id);
          if (found) setFacultyQuery(found.name);
        }}
        options={props.faculties.map((faculty) => ({ value: faculty.id, label: faculty.name }))}
        required
      />

      <label>
        Programme of study (type to match or enter yours)
        <input
          type="text"
          name="programme"
          list="programme-suggestions"
          value={programmeQuery}
          onChange={(e) => setProgrammeQuery(e.target.value)}
          placeholder="e.g. Computer Science or CSC"
          required
          maxLength={160}
        />
        <datalist id="programme-suggestions">
          {departments.map((d) => (
            <option key={d.id} value={d.name} />
          ))}
        </datalist>
        {programmeQuery.trim() ? (
          <small>
            {programmeMatch.matched
              ? `Matched programme: ${programmeMatch.matched.name}`
              : "This programme is new here. It will be added under the selected faculty when you register."}
          </small>
        ) : null}
      </label>
      <p>Your programme is your department. Students in the same faculty can be in different programmes.</p>

      <label>
        Academic level
        <input name="level" inputMode="numeric" required maxLength={40} placeholder="e.g. 300" />
      </label>
      <label>
        Email
        <input
          name="email"
          type="email"
          inputMode="email"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          maxLength={254}
          autoComplete="email"
        />
      </label>
      <label>
        Phone
        <input name="phone" type="tel" inputMode="tel" maxLength={20} autoComplete="tel" />
      </label>
      <p>Provide an email or a phone number. The reference photograph is not biometric proof of identity.</p>
      <label className="school-check">
        <input type="checkbox" name="consent" value="yes" required /> I agree that {props.institution} may store this
        photograph for attendance reference, and I understand it will not be compared by an automated biometric service.
      </label>
      <FaceCapture onAccept={setPhoto} busy={pending} />
      <button className="button-primary" type="submit" disabled={pending || !photo}>
        {pending ? "Saving…" : "Submit registration"}
      </button>
      {message ? <FeedbackNotice ok={ok} message={message} /> : null}
      {alreadyRegistered ? (
        <p>
          <a className="button-primary" href={`/attend/check?org=${props.organizationId}`}>
            Go to attendance check-in
          </a>
        </p>
      ) : null}
    </form>
  );
}
