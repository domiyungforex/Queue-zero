"use server";

import { z } from "zod";
import { requireBusinessMembership } from "@/lib/business/membership";
import { createUserSupabaseClient } from "@/lib/db/server";
import { classifyLecturerQueryWithClaude, generateQuestionsWithClaude } from "@/lib/ai/anthropic";
import { schoolInputSchema } from "@/lib/school/validation";
import {
  assertCourseInScope,
  buildAttendanceDraftDefaults,
  formatCourseLabel,
  parseAssistantMessageHeuristically,
  resolveAssistantCourse,
  resolveAttendanceRange,
  type AssistantAnswer,
  type LecturerCourse,
  type ParsedAssistantQuery,
} from "./assistant";
import { assistantDb, getLecturerScope, loadStudentIdentities, type AssistantDb } from "./assistant-data";
import {
  categoryLabel,
  computeSemesterMarks,
  computeStudentAttendance,
  formatMark,
  formatPercent,
  isAttendedRecord,
  rankByAbsence,
  splitByThreshold,
  type AttendanceRecordFact,
  type RosterFact,
  type StudentAttendanceStat,
} from "./attendance-insights";
import { ASSIGNMENT_CATEGORIES } from "./types";
import {
  buildAssistantDraftPayload,
  buildAttendanceCreateInput,
  buildCreateAssignmentInput,
  CREATE_HOMEWORK_CATEGORY,
  CREATE_TEST_CATEGORY,
} from "./assistant-create";
import { draftMarkingInstructions } from "./generated-questions";
import { createAssignmentAction, getAssignmentShareLinkAction } from "./actions";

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

interface HeldAttendanceData {
  heldSessions: { id: string; startsAt: string }[];
  roster: RosterFact[];
  records: AttendanceRecordFact[];
  stats: Map<string, StudentAttendanceStat>;
}

/**
 * Load a course's held sessions in a range and compute per-student
 * attendance from them. A session counts as held when it has already
 * started and its register (class_roster) was frozen, which is when
 * arrival opened; every figure the new question families report is
 * computed by the pure layer in attendance-insights from these rows.
 */
async function loadHeldAttendance(
  db: AssistantDb,
  organizationId: string,
  course: LecturerCourse,
  range: { from: Date; to: Date },
  now: Date,
): Promise<HeldAttendanceData> {
  const { data: classRows } = await db
    .from("class_sessions")
    .select("id")
    .eq("organization_id", organizationId)
    .eq("course_id", course.id);
  const classIds = (classRows ?? []).map((r) => String(r.id));
  if (classIds.length === 0) {
    return { heldSessions: [], roster: [], records: [], stats: new Map() };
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
    return { heldSessions: [], roster: [], records: [], stats: new Map() };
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
  const roster: RosterFact[] = (rosterRows ?? []).map((r) => ({
    sessionId: String(r.class_session_id),
    studentId: String(r.student_id),
  }));
  const records: AttendanceRecordFact[] = (recordRows ?? []).map((r) => ({
    sessionId: String(r.class_session_id),
    studentId: String(r.student_id),
    status: String(r.status),
    checkInAt: r.check_in_at ? String(r.check_in_at) : null,
  }));

  const rosterCount = new Map<string, number>();
  for (const row of roster) {
    rosterCount.set(row.sessionId, (rosterCount.get(row.sessionId) ?? 0) + 1);
  }
  const heldSessions = sessions
    .filter((s) => new Date(s.starts_at) <= now && (rosterCount.get(s.id) ?? 0) > 0)
    .map((s) => ({ id: s.id, startsAt: s.starts_at }));

  const stats = computeStudentAttendance({
    heldSessionIds: heldSessions.map((s) => s.id),
    roster,
    records,
  });
  return { heldSessions, roster, records, stats };
}

function formatSessionDay(iso: string): string {
  return new Date(iso).toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

async function answerSessionCount(
  db: AssistantDb,
  organizationId: string,
  course: LecturerCourse,
  parsed: ParsedAssistantQuery,
  now: Date,
): Promise<AssistantAnswer> {
  const scope = parsed.sessionScope ?? "last";
  let range: { from: Date; to: Date };
  if (scope === "today") {
    const from = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    range = { from, to: new Date(from.getTime() + 24 * 60 * 60 * 1000) };
  } else if (scope === "date" && parsed.from) {
    const from = new Date(`${parsed.from}T00:00:00`);
    if (Number.isNaN(from.getTime())) {
      return messageAnswer("That date does not look valid. Give it like 2026-11-28, or ask for today's class or your last class.", course.id);
    }
    range = { from, to: new Date(from.getTime() + 24 * 60 * 60 * 1000) };
  } else {
    range = { from: resolveAttendanceRange({ ...parsed, intent: "attendance_range", rangeKind: "semester" }, now)!.from, to: now };
  }

  const data = await loadHeldAttendance(db, organizationId, course, range, now);
  if (data.heldSessions.length === 0) {
    return messageAnswer(
      scope === "today"
        ? `No class session has been held for ${formatCourseLabel(course)} today yet.`
        : scope === "date"
          ? `No class session was held for ${formatCourseLabel(course)} on that date.`
          : `No class sessions have been held for ${formatCourseLabel(course)} yet, so there is no class to count yet.`,
      course.id,
    );
  }

  // For "last", narrow to the most recent held day.
  let daySessions = data.heldSessions;
  if (scope === "last") {
    const lastDay = data.heldSessions[data.heldSessions.length - 1].startsAt.slice(0, 10);
    daySessions = data.heldSessions.filter((s) => s.startsAt.slice(0, 10) === lastDay);
  }
  const dayIds = new Set(daySessions.map((s) => s.id));
  const expected = new Set(data.roster.filter((r) => dayIds.has(r.sessionId)).map((r) => r.studentId));
  const dayRecords = data.records.filter((r) => dayIds.has(r.sessionId));
  const attendedStudents = new Set(
    dayRecords.filter((r) => isAttendedRecord(r.status, r.checkInAt)).map((r) => r.studentId),
  );
  const countStatus = (status: string) => dayRecords.filter((r) => r.status === status).length;
  const dayLabel = formatSessionDay(daySessions[0].startsAt);
  const scopeNote =
    scope === "last" ? `Your most recent held class for ${formatCourseLabel(course)} was on ${dayLabel}. ` : "";
  const summary = `${scopeNote}${attendedStudents.size} of ${expected.size} expected student(s) attended ${formatCourseLabel(course)} on ${dayLabel}: ${countStatus("PRESENT")} present, ${countStatus("LATE")} late, ${countStatus("ABSENT")} absent.`;

  if (daySessions.length === 1) {
    return messageAnswer(summary, course.id);
  }
  const rows = daySessions.map((session) => {
    const sessionRecords = dayRecords.filter((r) => r.sessionId === session.id);
    const sessionExpected = new Set(
      data.roster.filter((r) => r.sessionId === session.id).map((r) => r.studentId),
    );
    const sessionAttended = new Set(
      sessionRecords.filter((r) => isAttendedRecord(r.status, r.checkInAt)).map((r) => r.studentId),
    );
    return [
      new Date(session.startsAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }),
      String(sessionAttended.size),
      String(sessionExpected.size),
    ];
  });
  return {
    kind: "table",
    title: `${course.code} attendance count — ${dayLabel}`,
    text: `${summary} The class met ${daySessions.length} times that day:`,
    columns: ["Session start", "Attended", "Expected"],
    rows,
    courseId: course.id,
  };
}

async function answerMostAbsent(
  db: AssistantDb,
  organizationId: string,
  course: LecturerCourse,
  parsed: ParsedAssistantQuery,
  now: Date,
): Promise<AssistantAnswer> {
  const range = resolveAttendanceRange(parsed, now);
  if (!range) {
    return messageAnswer("That date range does not look valid. Try \"who missed my class the most this semester\", or give dates like \"from 2026-11-02 to 2026-11-06\".", course.id);
  }
  const data = await loadHeldAttendance(db, organizationId, course, range, now);
  if (data.heldSessions.length === 0) {
    return messageAnswer(
      `No class sessions have been held for ${formatCourseLabel(course)} ${range.label}, so there is no absence record to rank yet.`,
      course.id,
    );
  }
  const identities = await loadStudentIdentities(db, organizationId, [...data.stats.keys()]);
  const nameOf = (id: string) => identities.get(id)?.name ?? "Unknown student";
  const ranked = rankByAbsence(data.stats.values(), nameOf);
  if (ranked.length === 0) {
    return messageAnswer(
      `Nobody on the register missed a session of ${formatCourseLabel(course)} ${range.label}: every expected student attended or was excused across ${data.heldSessions.length} held session(s).`,
      course.id,
    );
  }
  const rows = ranked.map((stat) => {
    const identity = identities.get(stat.studentId);
    return [
      identity?.name ?? "Unknown student",
      identity?.matric ?? "",
      String(stat.missed),
      String(stat.attended),
      String(stat.held),
      formatPercent(stat.percent),
    ];
  });
  return {
    kind: "table",
    title: `${course.code} most absent — ${range.label}`,
    text: `Students ranked by sessions missed in ${formatCourseLabel(course)} ${range.label}, over ${data.heldSessions.length} session(s) held. A session counts as missed when the student was on the register and neither attended nor was excused.`,
    columns: ["Student", "Matric No.", "Sessions missed", "Sessions attended", "Sessions held", "Attendance"],
    rows,
    courseId: course.id,
  };
}

async function answerThreshold(
  db: AssistantDb,
  organizationId: string,
  course: LecturerCourse,
  parsed: ParsedAssistantQuery,
  now: Date,
): Promise<AssistantAnswer> {
  const threshold = parsed.thresholdPercent;
  if (threshold === null) {
    return messageAnswer(
      `Tell me the cut-off you mean, for example "How many people attended at least 70% of ${course.code} classes?" or "Who is below 70% attendance in ${course.code}?"`,
      course.id,
    );
  }
  const range = resolveAttendanceRange(parsed, now);
  if (!range) {
    return messageAnswer("That date range does not look valid. Try \"this semester\", or give dates like \"from 2026-11-02 to 2026-11-06\".", course.id);
  }
  const data = await loadHeldAttendance(db, organizationId, course, range, now);
  if (data.heldSessions.length === 0) {
    return messageAnswer(
      `No class sessions have been held for ${formatCourseLabel(course)} ${range.label}, so no attendance percentages exist yet.`,
      course.id,
    );
  }
  const direction = parsed.thresholdDirection ?? "above";
  const split = splitByThreshold(data.stats.values(), threshold);
  const group = direction === "above" ? split.atOrAbove : split.below;
  const basis = `Percentages are of the sessions each student was on the register for, over ${data.heldSessions.length} session(s) held ${range.label}.`;
  const noBasisNote =
    split.noBasis.length > 0
      ? ` ${split.noBasis.length} student(s) were not on the register for any held session, so they have no percentage yet.`
      : "";
  const headline =
    direction === "above"
      ? `${group.length} of ${split.atOrAbove.length + split.below.length} student(s) with attendance records attended at least ${threshold}% of the classes in ${formatCourseLabel(course)}.`
      : `${group.length} of ${split.atOrAbove.length + split.below.length} student(s) with attendance records attended less than ${threshold}% of the classes in ${formatCourseLabel(course)}.`;
  if (group.length === 0) {
    return messageAnswer(`${headline} ${basis}${noBasisNote}`, course.id);
  }
  const identities = await loadStudentIdentities(db, organizationId, group.map((s) => s.studentId));
  const rows = group.map((stat) => {
    const identity = identities.get(stat.studentId);
    return [
      identity?.name ?? "Unknown student",
      identity?.matric ?? "",
      String(stat.attended),
      String(stat.held),
      formatPercent(stat.percent),
    ];
  });
  return {
    kind: "table",
    title:
      direction === "above"
        ? `${course.code} at or above ${threshold}% attendance — ${range.label}`
        : `${course.code} below ${threshold}% attendance — ${range.label}`,
    text: `${headline} ${basis}${noBasisNote}`,
    columns: ["Student", "Matric No.", "Sessions attended", "Sessions held", "Attendance"],
    rows,
    courseId: course.id,
  };
}

async function answerSemesterReport(
  db: AssistantDb,
  organizationId: string,
  course: LecturerCourse,
  parsed: ParsedAssistantQuery,
  now: Date,
): Promise<AssistantAnswer> {
  const range = resolveAttendanceRange(parsed, now);
  if (!range) {
    return messageAnswer("That date range does not look valid. Try \"generate the entire semester report\" or give dates like \"from 2026-11-02 to 2026-11-06\".", course.id);
  }

  const [attendance, enrolledIds, { data: assignmentRows }] = await Promise.all([
    loadHeldAttendance(db, organizationId, course, range, now),
    loadRosterIds(db, organizationId, course.id),
    db
      .from("assignments")
      .select("id,title,total_marks,category,created_at")
      .eq("organization_id", organizationId)
      .eq("course_id", course.id)
      .in("status", ["PUBLISHED", "CLOSED"])
      .is("deleted_at", null)
      .order("created_at", { ascending: true }),
  ]);
  const assignments = (assignmentRows ?? []) as Array<{
    id: string;
    title: string;
    total_marks: number;
    category: string;
  }>;

  let submissionRows: Array<{
    assignment_id: string;
    student_id: string;
    attempt_number: number;
    auto_score: number | null;
    final_score: number | null;
  }> = [];
  if (assignments.length > 0) {
    const { data } = await db
      .from("assignment_submissions")
      .select("student_id,assignment_id,auto_score,final_score,attempt_number")
      .eq("organization_id", organizationId)
      .in("assignment_id", assignments.map((a) => a.id))
      .neq("status", "DRAFT");
    submissionRows = (data ?? []) as typeof submissionRows;
  }

  const marks = computeSemesterMarks({
    assignments: assignments.map((a) => ({
      id: a.id,
      category: a.category,
      totalMarks: Number(a.total_marks) || 0,
    })),
    submissions: submissionRows.map((s) => {
      const rawScore = s.final_score ?? s.auto_score;
      return {
        assignmentId: String(s.assignment_id),
        studentId: String(s.student_id),
        attemptNumber: Number(s.attempt_number ?? 1),
        score: rawScore === null || rawScore === undefined ? null : Number(rawScore),
      };
    }),
    categoryOrder: ASSIGNMENT_CATEGORIES,
  });

  const studentIds = Array.from(
    new Set([...enrolledIds, ...attendance.stats.keys(), ...marks.perStudent.keys()]),
  );
  if (studentIds.length === 0) {
    return messageAnswer(
      `No students are enrolled in ${formatCourseLabel(course)} yet, so there is nobody to report on.`,
      course.id,
    );
  }
  if (attendance.heldSessions.length === 0 && assignments.length === 0) {
    return messageAnswer(
      `There is nothing to report for ${formatCourseLabel(course)} ${range.label} yet: no class sessions have been held and no assessments have been published.`,
      course.id,
    );
  }

  const identities = await loadStudentIdentities(db, organizationId, studentIds);
  const hasAttendance = attendance.heldSessions.length > 0;
  const categoryColumns = marks.categoriesPresent.map((c) => `${categoryLabel(c)} (marks)`);
  const columns = [
    "Student",
    "Matric No.",
    ...categoryColumns,
    ...(marks.categoriesPresent.length > 0 ? ["Total marks"] : []),
    ...(hasAttendance ? ["Sessions held", "Attended", "Check-ins", "Attendance"] : []),
  ];

  const sortedIds = [...studentIds].sort((a, b) =>
    (identities.get(a)?.name ?? "").localeCompare(identities.get(b)?.name ?? ""),
  );
  const rows = sortedIds.map((studentId) => {
    const identity = identities.get(studentId);
    const studentMarks = marks.perStudent.get(studentId);
    const stat = attendance.stats.get(studentId);
    const row = [identity?.name ?? "Unknown student", identity?.matric ?? ""];
    for (const category of marks.categoriesPresent) {
      const categoryMarks = studentMarks?.byCategory.get(category);
      row.push(
        categoryMarks
          ? `${formatMark(categoryMarks.obtained)} / ${formatMark(categoryMarks.available)}`
          : "No record",
      );
    }
    if (marks.categoriesPresent.length > 0) {
      row.push(
        studentMarks && studentMarks.recordedAssessments > 0
          ? `${formatMark(studentMarks.totalObtained)} / ${formatMark(studentMarks.totalAvailable)}`
          : "No marks recorded",
      );
    }
    if (hasAttendance) {
      row.push(
        String(stat?.held ?? 0),
        String(stat?.attended ?? 0),
        String(stat?.checkIns ?? 0),
        formatPercent(stat?.percent ?? null),
      );
    }
    return row;
  });

  const categorySummary = marks.categoriesPresent
    .map((c) => `${categoryLabel(c)}: ${assignments.filter((a) => a.category === c).length}`)
    .join(", ");
  const unmarkedTotal = [...marks.perStudent.values()].reduce(
    (sum, m) => sum + m.unmarkedSubmissions,
    0,
  );
  const noMarksCount = [...marks.perStudent.values()].filter(
    (m) => m.recordedAssessments === 0,
  ).length;
  const studentsWithSubmissions = marks.perStudent.size;
  const neverSubmittedCount = studentIds.length - studentsWithSubmissions;

  const parts = [
    `Semester report for ${formatCourseLabel(course)} ${range.label}.`,
    hasAttendance
      ? `Attendance covers ${attendance.heldSessions.length} session(s) held; each student's percentage is of the sessions they were on the register for.`
      : "No class sessions were held in this period, so the report has no attendance figures.",
    assignments.length > 0
      ? `Marks cover ${assignments.length} published assessment(s) (${categorySummary}). A student with no mark recorded for an assessment shows "No record" for it; nothing is counted as a zero.`
      : "No marks have been recorded for this course yet, so the report carries attendance only.",
  ];
  if (unmarkedTotal > 0) {
    parts.push(`${unmarkedTotal} submission(s) are still awaiting marks and are not included in the totals.`);
  }
  if (assignments.length > 0 && noMarksCount + neverSubmittedCount > 0) {
    parts.push(
      `${noMarksCount + neverSubmittedCount} student(s) have no recorded marks yet.`,
    );
  }

  return {
    kind: "table",
    title: `${course.code} semester report — ${range.label}`,
    text: parts.join(" "),
    columns,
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

/**
 * Prepare (but do not save) an AI-generated test/homework draft for the
 * lecturer to review. The generation step works from the course context —
 * course code, title and department — so questions are pitched at the right
 * course; it does not browse the web. Nothing is written to the database
 * until approveAssistantDraftAction runs.
 */
async function prepareAssignmentDraft(
  course: LecturerCourse,
  parsed: ParsedAssistantQuery,
  intent: "create_test" | "create_homework",
): Promise<AssistantAnswer> {
  const topic = parsed.topic?.trim() || course.title;
  const isHomework = intent === "create_homework";
  const res = await generateQuestionsWithClaude({
    topic,
    courseCode: course.code,
    difficulty: parsed.difficulty ?? "MEDIUM",
    count: parsed.questionCount ?? (isHomework ? 5 : 10),
    questionTypes: ["MCQ", "TRUE_FALSE", "SHORT_ANSWER", "LONG_ANSWER"],
  });
  if (!res.ok) {
    return messageAnswer(res.error, course.id);
  }
  const payload = buildAssistantDraftPayload({
    draft: res.draft,
    course,
    category: isHomework ? CREATE_HOMEWORK_CATEGORY : CREATE_TEST_CATEGORY,
    topic,
    markingInstructions: draftMarkingInstructions(res.draft),
  });
  if (payload.questions.length === 0) {
    return messageAnswer(
      "TuRnMaRk AI could not draft questions for that topic. Try naming the topic a little differently.",
      course.id,
    );
  }
  return {
    kind: "draft_assignment",
    courseId: course.id,
    draft: payload,
    text: `I've prepared a draft ${isHomework ? "homework" : "test"} on "${topic}" for ${formatCourseLabel(course)}, pitched at the course from its title and department — ${payload.questions.length} question(s), ${payload.totalMarks} marks in total. Review it below: nothing is saved until you approve it.`,
  };
}

/** Prepare (but do not create) an attendance session draft for approval. */
function prepareAttendanceDraft(course: LecturerCourse): AssistantAnswer {
  const defaults = buildAttendanceDraftDefaults(new Date());
  return {
    kind: "draft_attendance",
    courseId: course.id,
    draft: { courseId: course.id, title: null, ...defaults },
    text: `I've prepared today's attendance session for ${formatCourseLabel(course)}: it starts now, attendance closes in 2 hours, and students are marked late after 15 minutes. Nothing is created until you approve it below.`,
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
    case "attendance_session_count":
      return { ok: true, answer: await answerSessionCount(db, organizationId, course, parsed, new Date()) };
    case "attendance_most_absent":
      return { ok: true, answer: await answerMostAbsent(db, organizationId, course, parsed, new Date()) };
    case "attendance_threshold":
      return { ok: true, answer: await answerThreshold(db, organizationId, course, parsed, new Date()) };
    case "semester_report":
      return { ok: true, answer: await answerSemesterReport(db, organizationId, course, parsed, new Date()) };
    case "roster":
      return { ok: true, answer: await answerRoster(db, organizationId, course) };
    case "create_test":
    case "create_homework":
      return { ok: true, answer: await prepareAssignmentDraft(course, parsed, parsed.intent) };
    case "create_attendance_session":
      return { ok: true, answer: prepareAttendanceDraft(course) };
    default:
      return {
        ok: true,
        answer: messageAnswer(
          `I can pull data from your courses (${scope.courses.map((c) => c.code).join(", ")}) and prepare work for your approval. Try: "Get me the test scores for ${course.code}", "How many people attended my class?", "Who missed my class the most?", "How many people attended 70% of the classes?", "Who is below 70% attendance?", "Generate the entire semester report for this class", "Get me today's attendance", "Show the class roster", "I want test questions on a topic", or "Create today's attendance". You can name any of your course codes to switch course.`,
          course.id,
        ),
      };
  }
}

const approveAssignmentDraftSchema = z.object({
  kind: z.literal("assignment"),
  publishNow: z.boolean().default(false),
  draft: z.object({
    courseId: z.uuid(),
    category: z.string().min(1).max(40),
    title: z.string().trim().min(1).max(200),
    topic: z.string().max(500).default(""),
    markingInstructions: z.string().max(10000).default(""),
    totalMarks: z.number().min(0).max(10000).default(0),
    questions: z
      .array(
        z.object({
          questionType: z.string().min(1).max(40),
          prompt: z.string().trim().min(1).max(10000),
          options: z.array(z.string().max(2000)).max(20).default([]),
          marks: z.number().min(0).max(1000),
          formulaLatex: z.string().max(1000).default(""),
          acceptedAnswers: z.array(z.string().max(2000)).max(50).default([]),
          modelAnswer: z.string().max(10000).default(""),
          markingGuide: z.string().max(10000).default(""),
        }),
      )
      .min(1)
      .max(20),
  }),
});

const approveAttendanceDraftSchema = z.object({
  kind: z.literal("attendance"),
  draft: z.object({
    courseId: z.uuid(),
    title: z.string().trim().max(200).nullable().default(null),
    startsAt: z.string().min(1),
    plannedEndsAt: z.string().min(1),
    attendanceClosesAt: z.string().min(1),
    lateAfterMinutes: z.number().int().min(0).max(120),
  }),
});

const approveDraftSchema = z.discriminatedUnion("kind", [
  approveAssignmentDraftSchema,
  approveAttendanceDraftSchema,
]);

type RpcResult = { data: unknown; error: { code?: string; message?: string } | null };

/**
 * Create a class session through the same RPC the school attendance flow
 * uses (school_create_accountless_class), with the same legacy-signature
 * fallbacks as manageSchool, then open it for check-in.
 */
async function createClassSessionForAssistant(
  organizationId: string,
  fields: {
    courseId: string;
    title: string | null;
    startsAt: string;
    plannedEndsAt: string;
    attendanceClosesAt: string;
    lateAfterMinutes: number;
    verificationMode: "STANDARD" | "VERIFIED";
  },
): Promise<{ ok: true; classId: string; opened: boolean } | { ok: false; error: string }> {
  const db = await createUserSupabaseClient();
  // The shim must stay bound to the client: supabase-js rpc() reads its
  // client context (this.rest), so a detached reference throws at call time.
  const rpc = db.rpc.bind(db) as unknown as (
    name: string,
    args: Record<string, unknown>,
  ) => Promise<RpcResult>;
  const base = {
    p_organization_id: organizationId,
    p_course_id: fields.courseId,
    p_starts_at: fields.startsAt,
    p_planned_ends_at: fields.plannedEndsAt,
    p_late_after_minutes: fields.lateAfterMinutes,
    p_attendance_closes_at: fields.attendanceClosesAt,
  };
  const isSchemaCacheMiss = (r: RpcResult) =>
    Boolean(
      r.error &&
        (r.error.code === "PGRST202" || r.error.message?.includes("schema cache")),
    );

  let result = await rpc("school_create_accountless_class", {
    ...base,
    p_verification_mode: fields.verificationMode,
    p_title: fields.title,
    p_location_lat: null,
    p_location_lng: null,
    p_geofence_radius_meters: 100,
  });
  if (isSchemaCacheMiss(result)) {
    result = await rpc("school_create_accountless_class", {
      ...base,
      p_verification_mode: fields.verificationMode,
    });
    if (isSchemaCacheMiss(result)) {
      result = await rpc("school_create_accountless_class", { ...base });
    }
  }
  if (result.error) {
    if (result.error.code === "42501") {
      return { ok: false, error: "You do not have permission to create a session for this course." };
    }
    return { ok: false, error: "The attendance session could not be created. Please try again." };
  }
  const idParsed = z.object({ id: z.uuid() }).safeParse(result.data);
  if (!idParsed.success) {
    return {
      ok: false,
      error:
        "The session may have been created but its details could not be confirmed. Check the attendance dashboard before retrying.",
    };
  }
  const classId = idParsed.data.id;
  let opened = false;
  try {
    const openRes = await rpc("school_manage", {
      p_action: "open",
      p_payload: { class_id: classId, organization_id: organizationId },
    });
    opened = !openRes.error;
  } catch {
    opened = false;
  }
  return { ok: true, classId, opened };
}

/**
 * Approve a draft the assistant prepared. This is the ONLY assistant path
 * that writes: the payload is re-validated end to end (staff gate, zod
 * shape, lecturer course scope, then the platform's own creation contract)
 * before anything is created, and assignments are created as drafts unless
 * the lecturer explicitly chose "approve & publish".
 */
export async function approveAssistantDraftAction(
  input: unknown,
): Promise<{ ok: true; answer: AssistantAnswer } | { ok: false; error: string }> {
  const membership = await requireBusinessMembership();
  if (!STAFF_ROLES.includes(membership.role)) {
    return { ok: false, error: "The lecturer assistant is available to teaching staff only." };
  }
  const parsed = approveDraftSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: "That draft is no longer valid. Ask the assistant to prepare it again.",
    };
  }

  const db = assistantDb();
  const scope = await getLecturerScope(db);
  let course: LecturerCourse;
  try {
    course = assertCourseInScope(parsed.data.draft.courseId, scope.courses);
  } catch {
    return {
      ok: false,
      error:
        "That course is not one of your assigned courses, so the assistant cannot create work in it.",
    };
  }

  if (parsed.data.kind === "assignment") {
    const createInput = buildCreateAssignmentInput(parsed.data.draft, parsed.data.publishNow);
    const created = await createAssignmentAction(createInput);
    if (!created.ok) {
      return { ok: false, error: created.error };
    }
    let sharePath: string | null = null;
    if (parsed.data.publishNow) {
      const link = await getAssignmentShareLinkAction(created.assignmentId);
      if (link.ok) sharePath = link.guestPath;
    }
    return {
      ok: true,
      answer: {
        kind: "created_assignment",
        courseId: course.id,
        assignmentId: created.assignmentId,
        title: parsed.data.draft.title,
        status: parsed.data.publishNow ? "PUBLISHED" : "DRAFT",
        sharePath,
        editPath: `/dashboard/academic/assignments/${created.assignmentId}/edit`,
        text: parsed.data.publishNow
          ? `"${parsed.data.draft.title}" is now published for ${formatCourseLabel(course)}.${sharePath ? " The student link is ready below." : ""}`
          : `"${parsed.data.draft.title}" was saved as a draft for ${formatCourseLabel(course)}. Students cannot see it until you publish it — open it in the wizard when you are ready.`,
      },
    };
  }

  const attendanceInput = buildAttendanceCreateInput(parsed.data.draft);
  const validated = schoolInputSchema.safeParse(attendanceInput);
  if (!validated.success || validated.data.action !== "class") {
    return {
      ok: false,
      error: "Those session times are not valid. Ask the assistant to prepare the session again.",
    };
  }
  const v = validated.data;
  const created = await createClassSessionForAssistant(scope.organizationId, {
    courseId: v.course_id,
    title: v.title ?? null,
    startsAt: v.starts_at,
    plannedEndsAt: v.planned_ends_at ?? v.attendance_closes_at,
    attendanceClosesAt: v.attendance_closes_at,
    lateAfterMinutes: v.late_after_minutes,
    verificationMode: v.verification_mode,
  });
  if (!created.ok) {
    return { ok: false, error: created.error };
  }
  return {
    ok: true,
    answer: {
      kind: "created_attendance",
      courseId: course.id,
      classId: created.classId,
      checkInPath: `/dashboard/attendance/${created.classId}`,
      text: created.opened
        ? `Attendance session created for ${formatCourseLabel(course)} and opened for check-in. Open the check-in page to show students the QR code.`
        : `Attendance session created for ${formatCourseLabel(course)}. Open the check-in page to open it and show students the QR code.`,
    },
  };
}
