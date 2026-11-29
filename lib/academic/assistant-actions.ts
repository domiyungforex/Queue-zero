"use server";

import { requireBusinessMembership } from "@/lib/business/membership";
import { classifyLecturerQueryWithClaude } from "@/lib/ai/anthropic";
import {
  assertCourseInScope,
  formatCourseLabel,
  parseAssistantMessageHeuristically,
  resolveAssistantCourse,
  resolveAttendanceRange,
  type AssistantAnswer,
  type LecturerCourse,
  type ParsedAssistantQuery,
} from "./assistant";
import { assistantDb, getLecturerScope, loadStudentIdentities, type AssistantDb } from "./assistant-data";

const STAFF_ROLES = ["owner", "admin", "manager", "lecturer"];

function messageAnswer(text: string, courseId: string | null = null): AssistantAnswer {
  return { kind: "message", text, courseId };
}

async function loadRosterIds(
  db: AssistantDb,
  organizationId: string,
  courseId: string,
): Promise<string[]> {
  const { data } = await db
    .from("course_students")
    .select("student_id")
    .eq("organization_id", organizationId)
    .eq("course_id", courseId);
  return (data ?? []).map((r) => String(r.student_id));
}

async function answerScores(
  db: AssistantDb,
  organizationId: string,
  course: LecturerCourse,
  parsed: ParsedAssistantQuery,
): Promise<AssistantAnswer> {
  const { data: assignmentRows } = await db
    .from("assignments")
    .select("id,title,total_marks,category,created_at")
    .eq("organization_id", organizationId)
    .eq("course_id", course.id)
    .eq("status", "PUBLISHED")
    .is("deleted_at", null)
    .order("created_at", { ascending: false });

  const assignments = (assignmentRows ?? []) as Array<{
    id: string;
    title: string;
    total_marks: number;
    category: string;
  }>;
  if (assignments.length === 0) {
    return messageAnswer(
      `No published homework, tests or exams found for ${formatCourseLabel(course)} yet. Publish one and I can pull its scores here.`,
      course.id,
    );
  }

  const wanted = parsed.assignmentQuery?.toLowerCase();
  const assignment =
    (wanted
      ? assignments.find((a) => a.title.toLowerCase().includes(wanted))
      : undefined) ?? assignments[0];

  const [{ data: submissionRows }, rosterIds] = await Promise.all([
    db
      .from("assignment_submissions")
      .select("student_id,status,auto_score,final_score,attempt_number")
      .eq("organization_id", organizationId)
      .eq("assignment_id", assignment.id)
      .neq("status", "DRAFT"),
    loadRosterIds(db, organizationId, course.id),
  ]);

  // Repeat submissions are allowed: keep each student's latest attempt.
  const latestByStudent = new Map<string, { status: string; score: number | null; attempt: number }>();
  for (const row of submissionRows ?? []) {
    const studentId = String(row.student_id);
    const attempt = Number(row.attempt_number ?? 1);
    const existing = latestByStudent.get(studentId);
    if (existing && existing.attempt >= attempt) continue;
    const rawScore = row.final_score ?? row.auto_score;
    latestByStudent.set(studentId, {
      status: String(row.status),
      score: rawScore === null || rawScore === undefined ? null : Number(rawScore),
      attempt,
    });
  }

  const allStudentIds = Array.from(new Set([...rosterIds, ...latestByStudent.keys()]));
  const identities = await loadStudentIdentities(db, organizationId, allStudentIds);

  const totalMarks = Number(assignment.total_marks) || 0;
  const rows: string[][] = [];
  let scoredCount = 0;
  let scoreSum = 0;
  const sortedIds = [...allStudentIds].sort((a, b) =>
    (identities.get(a)?.name ?? "").localeCompare(identities.get(b)?.name ?? ""),
  );
  for (const studentId of sortedIds) {
    const identity = identities.get(studentId);
    const submission = latestByStudent.get(studentId);
    if (!submission) {
      rows.push([identity?.name ?? "Unknown student", identity?.matric ?? "", "No submission", totalMarks ? String(totalMarks) : "—", "—"]);
      continue;
    }
    if (submission.score !== null) {
      scoredCount += 1;
      scoreSum += submission.score;
    }
    rows.push([
      identity?.name ?? "Unknown student",
      identity?.matric ?? "",
      submission.score === null ? "Not marked yet" : String(submission.score),
      totalMarks ? String(totalMarks) : "—",
      submission.status.replaceAll("_", " "),
    ]);
  }

  const notSubmitted = allStudentIds.length - latestByStudent.size;
  const average =
    scoredCount > 0 ? ` Average score ${Math.round((scoreSum / scoredCount) * 10) / 10}${totalMarks ? ` / ${totalMarks}` : ""} across ${scoredCount} marked submission(s).` : "";
  const missing = notSubmitted > 0 ? ` ${notSubmitted} student(s) on the roster have not submitted.` : "";

  return {
    kind: "table",
    title: `${assignment.title} — ${course.code} scores`,
    text: `Scores for "${assignment.title}" (${formatCourseLabel(course)}).${average}${missing}`,
    columns: ["Student", "Matric No.", "Score", "Out of", "Status"],
    rows,
    courseId: course.id,
  };
}

async function answerAttendance(
  db: AssistantDb,
  organizationId: string,
  course: LecturerCourse,
  parsed: ParsedAssistantQuery,
  now: Date,
): Promise<AssistantAnswer> {
  const range = resolveAttendanceRange(parsed, now);
  if (!range) {
    return messageAnswer(
      "That date range does not look valid. Try \"today's attendance\" or \"this semester's attendance\", or give dates like \"attendance from 2026-11-02 to 2026-11-06\".",
      course.id,
    );
  }

  const { data: classRows } = await db
    .from("class_sessions")
    .select("id")
    .eq("organization_id", organizationId)
    .eq("course_id", course.id);
  const classIds = (classRows ?? []).map((r) => String(r.id));
  if (classIds.length === 0) {
    return messageAnswer(`No class sessions have been held for ${formatCourseLabel(course)} yet.`, course.id);
  }

  const { data: sessionRows } = await db
    .from("sessions")
    .select("id,starts_at")
    .eq("organization_id", organizationId)
    .in("id", classIds)
    .gte("starts_at", range.from.toISOString())
    .lt("starts_at", range.to.toISOString())
    .order("starts_at", { ascending: true });
  const sessions = (sessionRows ?? []) as Array<{ id: string; starts_at: string }>;
  if (sessions.length === 0) {
    return messageAnswer(
      `No class sessions for ${formatCourseLabel(course)} ${range.label}.`,
      course.id,
    );
  }
  const sessionIds = sessions.map((s) => s.id);

  const [{ data: recordRows }, { data: rosterRows }] = await Promise.all([
    db
      .from("attendance_records")
      .select("class_session_id,student_id,status,check_in_at")
      .eq("organization_id", organizationId)
      .in("class_session_id", sessionIds),
    db
      .from("class_roster")
      .select("class_session_id,student_id")
      .eq("organization_id", organizationId)
      .in("class_session_id", sessionIds),
  ]);
  const records = (recordRows ?? []) as Array<{
    class_session_id: string;
    student_id: string;
    status: string;
    check_in_at: string | null;
  }>;
  const expectedBySession = new Map<string, Set<string>>();
  for (const row of rosterRows ?? []) {
    const set = expectedBySession.get(String(row.class_session_id)) ?? new Set<string>();
    set.add(String(row.student_id));
    expectedBySession.set(String(row.class_session_id), set);
  }

  const countStatus = (list: typeof records, status: string) =>
    list.filter((r) => r.status === status).length;
  const totalPresent = countStatus(records, "PRESENT");
  const totalLate = countStatus(records, "LATE");
  const totalAbsent = countStatus(records, "ABSENT");
  const totals = `Totals across ${sessions.length} session(s): ${totalPresent} present, ${totalLate} late, ${totalAbsent} absent.`;

  // Single session (the common "today" case): give the per-student register.
  if (sessions.length === 1) {
    const session = sessions[0];
    const sessionRecords = records.filter((r) => r.class_session_id === session.id);
    const byStudent = new Map(sessionRecords.map((r) => [r.student_id, r]));
    const expected = expectedBySession.get(session.id) ?? new Set(sessionRecords.map((r) => r.student_id));
    const identities = await loadStudentIdentities(db, organizationId, [...expected]);
    const rows = [...expected]
      .sort((a, b) => (identities.get(a)?.name ?? "").localeCompare(identities.get(b)?.name ?? ""))
      .map((studentId) => {
        const identity = identities.get(studentId);
        const record = byStudent.get(studentId);
        return [
          identity?.name ?? "Unknown student",
          identity?.matric ?? "",
          record ? record.status.replaceAll("_", " ") : "No check-in recorded",
          record?.check_in_at ? new Date(record.check_in_at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) : "—",
        ];
      });
    const dateLabel = new Date(session.starts_at).toLocaleDateString("en-GB", {
      weekday: "short",
      day: "numeric",
      month: "short",
      year: "numeric",
    });
    return {
      kind: "table",
      title: `${course.code} attendance — ${dateLabel}`,
      text: `Attendance for ${formatCourseLabel(course)} ${range.label}: ${countStatus(sessionRecords, "PRESENT")} present, ${countStatus(sessionRecords, "LATE")} late, ${countStatus(sessionRecords, "ABSENT")} absent, out of ${expected.size} expected student(s).`,
      columns: ["Student", "Matric No.", "Status", "Checked in"],
      rows,
      courseId: course.id,
    };
  }

  const rows = sessions.map((session) => {
    const sessionRecords = records.filter((r) => r.class_session_id === session.id);
    const expected = expectedBySession.get(session.id)?.size ?? sessionRecords.length;
    return [
      new Date(session.starts_at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }),
      String(countStatus(sessionRecords, "PRESENT")),
      String(countStatus(sessionRecords, "LATE")),
      String(countStatus(sessionRecords, "ABSENT")),
      String(countStatus(sessionRecords, "EXCUSED")),
      String(expected),
    ];
  });

  return {
    kind: "table",
    title: `${course.code} attendance — ${range.label}`,
    text: `Attendance for ${formatCourseLabel(course)} ${range.label}. ${totals}`,
    columns: ["Date", "Present", "Late", "Absent", "Excused", "Expected"],
    rows,
    courseId: course.id,
  };
}

async function answerRoster(
  db: AssistantDb,
  organizationId: string,
  course: LecturerCourse,
): Promise<AssistantAnswer> {
  const rosterIds = await loadRosterIds(db, organizationId, course.id);
  if (rosterIds.length === 0) {
    return messageAnswer(`No students are enrolled in ${formatCourseLabel(course)} yet.`, course.id);
  }
  const identities = await loadStudentIdentities(db, organizationId, rosterIds);
  const rows = [...rosterIds]
    .sort((a, b) => (identities.get(a)?.name ?? "").localeCompare(identities.get(b)?.name ?? ""))
    .map((id) => {
      const identity = identities.get(id);
      return [identity?.name ?? "Unknown student", identity?.matric ?? "", identity?.level ?? ""];
    });
  return {
    kind: "table",
    title: `${course.code} class roster`,
    text: `${rows.length} student(s) enrolled in ${formatCourseLabel(course)}.`,
    columns: ["Student", "Matric No.", "Level"],
    rows,
    courseId: course.id,
  };
}

export async function askLecturerAssistantAction(input: {
  message: string;
  currentCourseId?: string | null;
}): Promise<{ ok: true; answer: AssistantAnswer } | { ok: false; error: string }> {
  const membership = await requireBusinessMembership();
  if (!STAFF_ROLES.includes(membership.role)) {
    return { ok: false, error: "The lecturer assistant is available to teaching staff only." };
  }
  const message = input.message?.trim();
  if (!message) return { ok: false, error: "Type a question first." };
  if (message.length > 500) return { ok: false, error: "Please keep the question under 500 characters." };

  const db = assistantDb();
  const scope = await getLecturerScope(db);
  if (scope.courses.length === 0) {
    return {
      ok: true,
      answer: messageAnswer(
        "You do not have any courses assigned to you yet, so there is no course data I can pull. Ask your institution admin to assign you to a course first.",
      ),
    };
  }

  const currentCourse = scope.courses.find((c) => c.id === input.currentCourseId) ?? null;
  const parsed =
    (await classifyLecturerQueryWithClaude({
      message,
      courses: scope.courses,
      currentCourseCode: currentCourse?.code ?? null,
    })) ?? parseAssistantMessageHeuristically(message);

  const resolution = resolveAssistantCourse({
    parsed,
    message,
    courses: scope.courses,
    currentCourseId: currentCourse?.id ?? null,
  });

  if (resolution.status === "forbidden") {
    const list = scope.courses.map((c) => formatCourseLabel(c)).join("; ");
    return {
      ok: true,
      answer: messageAnswer(
        `${resolution.courseCode} is not one of the courses assigned to you, so I cannot pull its data. Your courses: ${list}.`,
      ),
    };
  }
  if (resolution.status === "clarify") {
    return { ok: true, answer: messageAnswer(resolution.message) };
  }

  // Defence in depth: the executor only ever runs for a course in scope.
  const course = assertCourseInScope(resolution.course.id, scope.courses);
  const organizationId = scope.organizationId;

  switch (parsed.intent) {
    case "scores_by_course":
      return { ok: true, answer: await answerScores(db, organizationId, course, parsed) };
    case "attendance_today":
    case "attendance_range":
      return { ok: true, answer: await answerAttendance(db, organizationId, course, parsed, new Date()) };
    case "roster":
      return { ok: true, answer: await answerRoster(db, organizationId, course) };
    default:
      return {
        ok: true,
        answer: messageAnswer(
          `I can pull data from your courses (${scope.courses.map((c) => c.code).join(", ")}). Try: "Get me the test scores for ${course.code}", "Get me today's attendance", "Get me this semester's attendance", or "Show the class roster". You can name any of your course codes to switch course.`,
          course.id,
        ),
      };
  }
}
