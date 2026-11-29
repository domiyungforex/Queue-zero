/**
 * Lecturer AI assistant — pure intent/scoping logic.
 *
 * The assistant never lets the model touch data. The model (or the heuristic
 * fallback below) only classifies a message into a small set of safe,
 * parameterised intents; server code then resolves the course strictly
 * against the signed-in lecturer's own assigned courses and executes fixed
 * queries. A course code that is not in the lecturer's own list can never
 * resolve — see resolveAssistantCourse.
 */

export interface LecturerCourse {
  id: string;
  code: string;
  title: string;
  departmentName: string;
}

/** Structured answer the chat UI renders (text, or a table with CSV export). */
export type AssistantAnswer =
  | { kind: "message"; text: string; courseId: string | null }
  | {
      kind: "table";
      text: string;
      title: string;
      columns: string[];
      rows: string[][];
      courseId: string;
    };

export type AssistantIntent =
  | "scores_by_course"
  | "attendance_today"
  | "attendance_range"
  | "roster"
  | "unknown";

export interface ParsedAssistantQuery {
  intent: AssistantIntent;
  /** Course code as named by the user/model — validated server-side, never trusted. */
  courseCode: string | null;
  /** Free-text hint for picking one assignment (scores intent). */
  assignmentQuery: string | null;
  /** For attendance_range: which span to cover. */
  rangeKind: "semester" | "custom" | null;
  /** yyyy-mm-dd bounds for a custom range. */
  from: string | null;
  to: string | null;
}

export function formatCourseLabel(course: LecturerCourse): string {
  const dept = course.departmentName.trim();
  return dept
    ? `${course.code} — ${course.title} (${dept})`
    : `${course.code} — ${course.title}`;
}

export function normaliseCourseCode(raw: string): string {
  return raw.toUpperCase().replace(/[\s-]+/g, "");
}

const COURSE_CODE_PATTERN = /\b([A-Za-z]{2,5})\s?-?\s?(\d{3,4})\b/;

/** Extract a course-code-looking token (e.g. "MEE 403", "mee403") from free text. */
export function extractCourseCodeToken(message: string): string | null {
  const match = message.match(COURSE_CODE_PATTERN);
  if (!match) return null;
  return `${match[1].toUpperCase()} ${match[2]}`;
}

/** Find one of the lecturer's own courses named in the message, if any. */
export function findOwnCourseInMessage(
  message: string,
  courses: LecturerCourse[],
): LecturerCourse | null {
  const normalisedMessage = normaliseCourseCode(message);
  return (
    courses.find((c) => normalisedMessage.includes(normaliseCourseCode(c.code))) ?? null
  );
}

export type CourseResolution =
  | { status: "resolved"; course: LecturerCourse }
  | { status: "clarify"; message: string }
  | { status: "forbidden"; courseCode: string };

/**
 * Resolve which of the lecturer's courses a query refers to.
 *
 * Order: explicit course code (from the parser or the message text) →
 * current UI course context → the lecturer's only course → clarify.
 * An explicitly named code that is not one of the lecturer's own courses is
 * "forbidden": the assistant must refuse, never fall back to another course.
 */
export function resolveAssistantCourse(input: {
  parsed: ParsedAssistantQuery;
  message: string;
  courses: LecturerCourse[];
  currentCourseId?: string | null;
}): CourseResolution {
  const { parsed, message, courses, currentCourseId } = input;

  const namedCode = parsed.courseCode ?? extractCourseCodeToken(message);
  if (namedCode) {
    const match = courses.find(
      (c) => normaliseCourseCode(c.code) === normaliseCourseCode(namedCode),
    );
    if (match) return { status: "resolved", course: match };
    return { status: "forbidden", courseCode: namedCode };
  }

  if (currentCourseId) {
    const current = courses.find((c) => c.id === currentCourseId);
    if (current) return { status: "resolved", course: current };
  }

  if (courses.length === 1) {
    return { status: "resolved", course: courses[0] };
  }

  const list = courses.map((c) => formatCourseLabel(c)).join("; ");
  return {
    status: "clarify",
    message:
      courses.length === 0
        ? "You do not have any courses assigned to you yet, so there is no course data I can pull. Ask your institution admin to assign you to a course first."
        : `Which course do you mean? You teach ${courses.length} courses: ${list}. Name one (for example, "attendance for ${courses[0]?.code}") and I will pull it right away.`,
  };
}

/** Hard guard used by the data executors: the course must be in scope. */
export function assertCourseInScope(
  courseId: string,
  courses: LecturerCourse[],
): LecturerCourse {
  const course = courses.find((c) => c.id === courseId);
  if (!course) {
    throw new Error("Course is outside the lecturer's assigned courses.");
  }
  return course;
}

/**
 * Start of the current academic semester (Nigerian university calendar):
 * first semester begins 1 September (a January date still belongs to it),
 * second semester begins 1 February.
 */
export function semesterStartFor(date: Date): Date {
  const year = date.getFullYear();
  const month = date.getMonth() + 1; // 1-12
  if (month >= 9) return new Date(year, 8, 1);
  if (month === 1) return new Date(year - 1, 8, 1);
  return new Date(year, 1, 1);
}

export interface AssistantDateRange {
  from: Date;
  to: Date;
  label: string;
}

function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function formatDay(d: Date): string {
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Resolve the date range for an attendance query; null when invalid. */
export function resolveAttendanceRange(
  parsed: ParsedAssistantQuery,
  now: Date,
): AssistantDateRange | null {
  if (parsed.intent === "attendance_today") {
    const from = startOfDay(now);
    const to = new Date(from.getTime() + 24 * 60 * 60 * 1000);
    return { from, to, label: `today (${formatDay(now)})` };
  }
  if (parsed.rangeKind === "custom" && parsed.from && parsed.to) {
    if (!ISO_DATE.test(parsed.from) || !ISO_DATE.test(parsed.to)) return null;
    const from = new Date(`${parsed.from}T00:00:00`);
    const to = new Date(`${parsed.to}T00:00:00`);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from > to) return null;
    const spanDays = (to.getTime() - from.getTime()) / (24 * 60 * 60 * 1000);
    if (spanDays > 370) return null;
    return {
      from,
      to: new Date(to.getTime() + 24 * 60 * 60 * 1000),
      label: `${formatDay(from)} – ${formatDay(to)}`,
    };
  }
  const from = semesterStartFor(now);
  return { from, to: now, label: `this semester (since ${formatDay(from)})` };
}

/**
 * Deterministic fallback parser, used when the AI provider is not configured.
 * Covers the named query families with keyword rules; course codes are
 * extracted from the message and still validated by resolveAssistantCourse.
 */
export function parseAssistantMessageHeuristically(message: string): ParsedAssistantQuery {
  const lower = message.toLowerCase();
  const courseCode = extractCourseCodeToken(message);
  const quoted = message.match(/["“](.+?)["”]/)?.[1]?.trim() ?? null;

  let intent: AssistantIntent = "unknown";
  let rangeKind: ParsedAssistantQuery["rangeKind"] = null;

  if (/\b(score|scores|mark|marks|grade|grades|result|results|performance)\b/.test(lower)) {
    intent = "scores_by_course";
  } else if (/\b(attendance|present|absent|checked in|register)\b/.test(lower)) {
    if (/\btoday\b/.test(lower)) {
      intent = "attendance_today";
    } else if (/\b(semester|term|session)\b/.test(lower)) {
      intent = "attendance_range";
      rangeKind = "semester";
    } else {
      intent = "attendance_today";
    }
  } else if (/\b(roster|class list|students in|enrolled|enrolment|enrollment)\b/.test(lower)) {
    intent = "roster";
  }

  return {
    intent,
    courseCode,
    assignmentQuery: intent === "scores_by_course" ? quoted : null,
    rangeKind,
    from: null,
    to: null,
  };
}
