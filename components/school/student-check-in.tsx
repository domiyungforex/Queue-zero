"use client";

/* Reference photographs use short-lived signed storage URLs. */
/* eslint-disable @next/next/no-img-element */

import { useEffect, useMemo, useState } from "react";
import { identifyStudent, recordIdentifiedAttendance } from "@/lib/school-student/registration";
import { assessAttendanceLocation, geolocationFailureMessage } from "@/lib/school/location";
import { captureBestLocationFix } from "@/lib/school/best-fix";
import { FaceCapture } from "./face-capture";
import { FeedbackNotice } from "./feedback-notice";

type Session = {
  id: string;
  code: string;
  title: string;
  sessionTitle: string | null;
  startsAt: string | null;
  locationRequired: boolean;
  latitude: number | null;
  longitude: number | null;
  radiusMeters: number | null;
  sessionAccuracyMeters: number | null;
};
type Profile = {
  ticket: string;
  fullName: string;
  matricNumber: string;
  faculty: string;
  department: string;
  level: string;
  photoUrl: string | null;
  sessions: Session[];
};
type GpsFix = { latitude: number; longitude: number; accuracy: number; capturedAt: string };

// In-progress check-in state, kept in sessionStorage so a reload or a
// dropped connection resumes instead of starting over. The identity ticket
// inside the profile expires after about ten minutes; past that the server
// asks the student to identify again and only the lookup repeats.
type PersistedCheckIn = {
  matric: string;
  profile: Profile;
  classId: string;
  gps: GpsFix | null;
  photo: string | null;
  requestId: string;
};

function deviceId() {
  const key = "turnmark-attendance-device";
  const existing = window.localStorage.getItem(key);
  if (existing) return existing;
  const created = crypto.randomUUID();
  window.localStorage.setItem(key, created);
  return created;
}

function readGps(): Promise<GpsFix> {
  if (!window.isSecureContext) {
    return Promise.reject(new Error("Location can only be read on a secure connection. Open this page over HTTPS and try again."));
  }
  if (!navigator.geolocation) {
    return Promise.reject(new Error("This browser does not support GPS location. Try Chrome or Safari."));
  }
  // Sample briefly and keep the sharpest fix instead of the first drifting one.
  return captureBestLocationFix().catch((error: unknown) => {
    const code = (error as GeolocationPositionError | null)?.code;
    if (typeof code === "number") throw new Error(geolocationFailureMessage(code));
    throw error instanceof Error ? error : new Error("Location could not be read.");
  });
}

export function StudentCheckIn({ organizationId, institution }: { organizationId: string; institution: string }) {
  const [matric, setMatric] = useState("");
  const [profile, setProfile] = useState<Profile | null>(null);
  const [classId, setClassId] = useState("");
  const [message, setMessage] = useState("");
  const [ok, setOk] = useState(false);
  const [pending, setPending] = useState(false);
  const [gps, setGps] = useState<GpsFix | null>(null);
  const [locating, setLocating] = useState(false);
  const [photo, setPhoto] = useState<string | null>(null);
  const [requestId, setRequestId] = useState("");
  const [submitFailed, setSubmitFailed] = useState(false);
  const storageKey = `turnmark-checkin:${organizationId}`;

  function persist(next: PersistedCheckIn) {
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(next));
    } catch {}
  }

  function clearPersisted() {
    try {
      sessionStorage.removeItem(storageKey);
    } catch {}
  }

  // Resume an interrupted check-in once, on mount. Deferred to avoid
  // setState-in-effect, the same pattern the scan flow uses.
  useEffect(() => {
    const id = setTimeout(() => {
      try {
        const raw = sessionStorage.getItem(storageKey);
        if (!raw) return;
        const saved = JSON.parse(raw) as PersistedCheckIn;
        if (!saved || typeof saved.profile?.ticket !== "string" || typeof saved.requestId !== "string") return;
        setMatric(saved.matric ?? "");
        setProfile(saved.profile);
        setClassId(saved.classId ?? "");
        setGps(saved.gps ?? null);
        setPhoto(saved.photo ?? null);
        setRequestId(saved.requestId);
      } catch {}
    }, 0);
    return () => clearTimeout(id);
  }, [storageKey]);

  const selected = useMemo(() => {
    if (!profile) return null;
    const id = profile.sessions.length === 1 ? profile.sessions[0].id : classId;
    return profile.sessions.find((session) => session.id === id) ?? null;
  }, [profile, classId]);

  const assessment = selected?.locationRequired && gps
    ? assessAttendanceLocation({
      sessionLatitude: selected.latitude,
      sessionLongitude: selected.longitude,
      radiusMeters: selected.radiusMeters,
      sessionAccuracyMeters: selected.sessionAccuracyMeters,
      latitude: gps.latitude,
      longitude: gps.longitude,
      accuracyMeters: gps.accuracy,
    })
    : null;

  async function lookup(event: React.FormEvent) {
    event.preventDefault();
    setPending(true);
    setMessage("");
    try {
      const result = await identifyStudent(organizationId, matric, deviceId());
      if (!result.ok) {
        setOk(false);
        setMessage(result.message);
        return;
      }
      const freshRequestId = crypto.randomUUID();
      const nextClassId = result.sessions.length === 1 ? result.sessions[0].id : "";
      setProfile(result);
      setClassId(nextClassId);
      setGps(null);
      setPhoto(null);
      setSubmitFailed(false);
      setRequestId(freshRequestId);
      persist({ matric, profile: result, classId: nextClassId, gps: null, photo: null, requestId: freshRequestId });
      if (result.sessions.length === 0) {
        setOk(false);
        setMessage("There is no active attendance session open right now at this institution. Ask your lecturer to open the attendance session.");
      } else if (result.sessions.some((session) => session.locationRequired)) {
        setMessage("This attendance check uses your location once to compare it with the class zone. It is not tracked in the background.");
      }
    } catch {
      setOk(false);
      setMessage("The connection dropped. Your matriculation number is still entered. Check your network and try again.");
    } finally {
      setPending(false);
    }
  }

  async function captureLocation() {
    setLocating(true);
    setOk(false);
    try {
      const fix = await readGps();
      setGps(fix);
      if (profile) persist({ matric, profile, classId, gps: fix, photo, requestId });
      setMessage("GPS reading received. Review it before you submit attendance.");
    } catch (error) {
      setGps(null);
      setMessage(error instanceof Error ? error.message : "Location could not be read.");
    } finally {
      setLocating(false);
    }
  }

  async function finish(method: "LIVE_PHOTO" | "MANUAL_DECLARED", photoData?: string) {
    if (!profile || !selected) {
      setOk(false);
      setMessage(profile && profile.sessions.length > 1 ? "More than one class is open. Choose the session that matches where you are." : "There is no eligible session to confirm.");
      return;
    }
    setPending(true);
    setSubmitFailed(false);
    try {
      const result = await recordIdentifiedAttendance({
        ticket: profile.ticket,
        classId: selected.id,
        deviceId: deviceId(),
        requestId: requestId || undefined,
        photo: photoData,
        method,
        latitude: selected.locationRequired ? gps?.latitude ?? null : null,
        longitude: selected.locationRequired ? gps?.longitude ?? null : null,
        accuracy: selected.locationRequired ? gps?.accuracy ?? null : null,
        capturedAt: selected.locationRequired ? gps?.capturedAt ?? null : null,
      });
      setOk(result.ok);
      if (!result.ok) {
        setMessage(result.message);
        setSubmitFailed(true);
        return;
      }
      const flagged =
        result.locationStatus === "OUTSIDE_RADIUS" ||
        result.locationStatus === "INACCURATE" ||
        (selected.locationRequired && !gps);
      setMessage(
        flagged
          ? `${result.message} ${result.courseCode} · ${result.status}. Your location could not be confirmed inside the class zone, so this check-in was flagged for your lecturer to review.`
          : `${result.message} ${result.courseCode} · ${result.status}.`,
      );
      // Recorded: the saved in-progress state has served its purpose, and a
      // future check-in gets a fresh request id.
      clearPersisted();
      setRequestId(crypto.randomUUID());
      setPhoto(null);
    } catch {
      setOk(false);
      setSubmitFailed(true);
      setMessage("The connection dropped before your attendance was confirmed. Your details and photograph are still here, and a retry cannot record you twice. Check your network and submit again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="school-form">
      <form onSubmit={lookup}>
        <p>Check in at {institution}. Enter only your matriculation number. Faculty, department and level stay on your registration.</p>
        <label>Matriculation number<input value={matric} onChange={(event) => setMatric(event.target.value)} required maxLength={80} autoComplete="off" /></label>
        <button className="button-primary" type="submit" disabled={pending}>{pending ? "Checking…" : "Find my session"}</button>
      </form>
      {profile ? (
        <section aria-label="Registered profile">
          <h2>{profile.fullName}</h2>
          <dl>
            <div><dt>Matric</dt><dd>{profile.matricNumber}</dd></div>
            <div><dt>Faculty</dt><dd>{profile.faculty}</dd></div>
            <div><dt>Department</dt><dd>{profile.department}</dd></div>
            <div><dt>Level</dt><dd>{profile.level}</dd></div>
          </dl>
          {profile.photoUrl ? <img src={profile.photoUrl} alt="" width={96} height={96} /> : <p>No reference photograph is stored yet. A lecturer can still see this live capture.</p>}
          {profile.sessions.length > 1 ? (
            <fieldset>
              <legend>More than one of your classes is open. Choose the correct session.</legend>
              {profile.sessions.map((session) => (
                <label key={session.id} className="school-check">
                  <input
                    type="radio"
                    name="session"
                    checked={classId === session.id}
                    onChange={() => {
                      setClassId(session.id);
                      const freshRequestId = crypto.randomUUID();
                      setRequestId(freshRequestId);
                      if (profile) persist({ matric, profile, classId: session.id, gps, photo, requestId: freshRequestId });
                    }}
                  />
                  {session.code} · {session.sessionTitle || session.title}
                  {session.locationRequired ? " · location required" : ""}
                </label>
              ))}
            </fieldset>
          ) : null}
          {profile.sessions.length === 1 ? <p>Session selected automatically: {profile.sessions[0].code} · {profile.sessions[0].sessionTitle || profile.sessions[0].title}.</p> : null}
          {selected?.locationRequired ? (
            <div>
              <p>The lecturer set an attendance zone of {selected.radiusMeters ?? 100} metres. Your coordinates are saved with this check-in only. If your reading falls outside the zone, your attendance is still recorded and flagged for your lecturer to review.</p>
              <button type="button" className="button-secondary" disabled={locating || pending} onClick={captureLocation}>{locating ? "Reading GPS…" : gps ? "Read location again" : "Use my location"}</button>
              {assessment ? <FeedbackNotice ok={assessment.verified} message={assessment.message} /> : null}
            </div>
          ) : selected ? <p>Location is not required for this session. The record will say location was not requested.</p> : null}
          {profile.sessions.length > 0 ? <>
            <FaceCapture
              busy={pending}
              onAccept={(accepted) => {
                setPhoto(accepted);
                if (profile) persist({ matric, profile, classId, gps, photo: accepted, requestId });
                void finish("LIVE_PHOTO", accepted);
              }}
            />
            {photo && submitFailed ? (
              <button type="button" className="button-primary" disabled={pending} onClick={() => finish("LIVE_PHOTO", photo)}>
                Submit the saved photograph again
              </button>
            ) : null}
            <button type="button" className="button-secondary" disabled={pending} onClick={() => finish("MANUAL_DECLARED")}>Manual confirmation, not biometric</button>
          </> : null}
        </section>
      ) : null}
      {message ? <FeedbackNotice ok={ok} message={message} /> : null}
    </div>
  );
}
