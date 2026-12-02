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
          `I can pull data from your courses (${scope.courses.map((c) => c.code).join(", ")}) and prepare work for your approval. Try: "Get me the test scores for ${course.code}", "Get me today's attendance", "Get me this semester's attendance", "Show the class roster", "I want test questions on a topic", or "Create today's attendance". You can name any of your course codes to switch course.`,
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
