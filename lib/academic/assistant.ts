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

/** One generated question as carried inside a pending create draft. */
export interface AssistantDraftQuestion {
  questionType: string;
  prompt: string;
  options: string[];
  marks: number;
  formulaLatex: string;
  acceptedAnswers: string[];
  modelAnswer: string;
  markingGuide: string;
}

/**
 * A not-yet-saved assignment the assistant generated and the lecturer is
 * reviewing. Nothing exists in the database while a draft is in this state:
 * the payload round-trips through the client and is fully re-validated
 * (staff gate, course scope, assignment schema) by the approve action
 * before anything is written.
 */
export interface AssistantAssignmentDraftPayload {
  courseId: string;
  /** Assignment category written on approve (HOMEWORK / CONTINUOUS_ASSESSMENT). */
  category: string;
  title: string;
  /** The topic the lecturer asked for — kept for display in the review card. */
  topic: string;
  markingInstructions: string;
  totalMarks: number;
  questions: AssistantDraftQuestion[];
}

/** A not-yet-created class attendance session awaiting lecturer approval. */
export interface AssistantAttendanceDraftPayload {
  courseId: string;
  title: string | null;
  /** ISO timestamps; attendance closes at planned end by default. */
  startsAt: string;
  plannedEndsAt: string;
  attendanceClosesAt: string;
  lateAfterMinutes: number;
}

/** Structured answer the chat UI renders (text, tables, and work-product cards). */
export type AssistantAnswer =
  | { kind: "message"; text: string; courseId: string | null }
  | {
      kind: "table";
      text: string;
      title: string;
      columns: string[];
      rows: string[][];
      courseId: string;
    }
  | {
      kind: "draft_assignment";
      text: string;
      courseId: string;
      draft: AssistantAssignmentDraftPayload;
    }
  | {
      kind: "draft_attendance";
      text: string;
      courseId: string;
      draft: AssistantAttendanceDraftPayload;
    }
  | {
      kind: "created_assignment";
      text: string;
      courseId: string;
      assignmentId: string;
      title: string;
      status: "DRAFT" | "PUBLISHED";
      /** Student guest link path when published, else null. */
      sharePath: string | null;
      editPath: string;
    }
  | {
      kind: "created_attendance";
      text: string;
      courseId: string;
      classId: string;
      /** Dashboard page that shows the session's check-in QR. */
      checkInPath: string;
    };

export type AssistantIntent =
  | "scores_by_course"
  | "attendance_today"
  | "attendance_range"
  | "attendance_session_count"
  | "attendance_most_absent"
  | "attendance_threshold"
  | "semester_report"
  | "roster"
  | "create_test"
  | "create_homework"
  | "create_attendance_session"
  | "unknown";

/** Intents that prepare a draft for approval instead of answering directly. */
export const CREATE_INTENTS: ReadonlySet<AssistantIntent> = new Set([
  "create_test",
  "create_homework",
  "create_attendance_session",
]);

export function isCreateIntent(intent: AssistantIntent): boolean {
  return CREATE_INTENTS.has(intent);
}

export interface ParsedAssistantQuery {
  intent: AssistantIntent;
  /** Course code as named by the user/model — validated server-side, never trusted. */
  courseCode: string | null;
  /** Free-text hint for picking one assignment (scores intent). */
  assignmentQuery: string | null;
  /** For attendance_range: which span to cover. */
  rangeKind: "semester" | "custom" | "today" | null;
  /** yyyy-mm-dd bounds for a custom range. */
  from: string | null;
  to: string | null;
  /** For attendance_threshold: the attendance percentage asked about (1-100). */
  thresholdPercent: number | null;
  /** For attendance_threshold: at-or-above the percentage, or below it. */
  thresholdDirection: "above" | "below" | null;
  /** For attendance_session_count: which single class session to count. */
  sessionScope: "today" | "last" | "date" | null;
  /** For create_test / create_homework: the topic to generate questions on. */
  topic: string | null;
  /** For create intents: how many questions the lecturer asked for (1–20). */
  questionCount: number | null;
  /** For create intents: difficulty the lecturer asked for. */
  difficulty: "EASY" | "MEDIUM" | "HARD" | null;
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
  if (parsed.intent === "attendance_today" || parsed.rangeKind === "today") {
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
 * Default timing for an assistant-prepared attendance session: starts now,
 * runs two hours, attendance closes when the session ends, and students are
 * late after 15 minutes. The lecturer reviews these on the draft card
 * before anything is created.
 */
export function buildAttendanceDraftDefaults(now: Date): {
  startsAt: string;
  plannedEndsAt: string;
  attendanceClosesAt: string;
  lateAfterMinutes: number;
} {
  const ends = new Date(now.getTime() + 2 * 60 * 60 * 1000);
  return {
    startsAt: now.toISOString(),
    plannedEndsAt: ends.toISOString(),
    attendanceClosesAt: ends.toISOString(),
    lateAfterMinutes: 15,
  };
}

const CREATE_VERB =
  /\b(create|make|generate|set up|setup|prepare|draft|write|start|open|schedule)\b/;
const WANT_PHRASE = /\b(i want|i need|i'd like|i would like)\b/;

/**
 * Pull the generation topic out of a create message: the text after
 * "on/about/covering", with the course code and framing words stripped.
 * Returns null when no topic is stated (the caller falls back to the
 * course title).
 */
export function extractCreateTopic(message: string, courseCode: string | null): string | null {
  const quoted = message.match(/["“](.+?)["”]/)?.[1]?.trim();
  if (quoted) return quoted;

  const onMatch = message.match(/\b(?:on|about|covering)\s+(.+)$/i);
  let topic = onMatch?.[1] ?? null;
  if (!topic) {
    // "Create a test — thermodynamics": take the tail after the assessment noun.
    const tail = message.match(
      /\b(?:test|homework|assignment|quiz|exam|questions?)\b\s*[:\-–—]?\s*(.+)$/i,
    );
    topic = tail?.[1] ?? null;
  }
  if (!topic) return null;

  let cleaned = topic;
  if (courseCode) {
    cleaned = cleaned.replace(
      new RegExp(courseCode.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"),
      " ",
    );
  }
  cleaned = cleaned
    .replace(/\bfor\s+(my|the)\s+(class|course|students)\b/gi, " ")
    .replace(/\bfor\b\s*$/i, " ")
    .replace(/\b(a|an|the|my)\s*$/i, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s:.\-–—]+|[\s.]+$/g, "")
    .trim();
  return cleaned.length >= 2 ? cleaned : null;
}

function extractQuestionCount(lower: string): number | null {
  const match = lower.match(
    /(\d{1,2})\s*(?:(?:easy|medium|hard|difficult|simple)\s+)?(?:questions?|qs|items?)\b/,
  );
  if (!match) return null;
  const n = Number(match[1]);
  if (!Number.isFinite(n)) return null;
  return Math.min(20, Math.max(1, n));
}

function extractDifficulty(lower: string): ParsedAssistantQuery["difficulty"] {
  if (/\b(easy|simple|basic)\b/.test(lower)) return "EASY";
  if (/\b(hard|difficult|advanced|challenging)\b/.test(lower)) return "HARD";
  if (/\b(medium|moderate|intermediate)\b/.test(lower)) return "MEDIUM";
  return null;
}

const ISO_DATE_IN_TEXT = /\b(\d{4}-\d{2}-\d{2})\b/g;

/** Extract up to two ISO dates written in the message, in order. */
function extractIsoDates(message: string): string[] {
  return [...message.matchAll(ISO_DATE_IN_TEXT)].map((m) => m[1]);
}

/** The attendance percentage a threshold question names, e.g. "70%" or "70 percent". */
function extractThresholdPercent(lower: string): number | null {
  const match = lower.match(/(\d{1,3})\s?(?:%|percent\b)/);
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value < 1 || value > 100) return null;
  return value;
}

/**
 * Deterministic fallback parser, used when the AI provider is not configured.
 * Covers the read query families and the create families with keyword rules;
 * course codes are extracted from the message and still validated by
 * resolveAssistantCourse. Create rules run before read rules only where the
 * wording is unambiguously a request to make something: score/grade wording
 * always stays a read, and attendance is only a create when a create verb is
 * present ("create today's attendance", not "get me today's attendance").
 * The attendance question families (semester report, threshold lists,
 * most-absent ranking, single-session counts) run first: their wording is
 * distinctive and the generic rules would otherwise swallow them.
 */
export function parseAssistantMessageHeuristically(message: string): ParsedAssistantQuery {
  const lower = message.toLowerCase();
  const courseCode = extractCourseCodeToken(message);
  const quoted = message.match(/["“](.+?)["”]/)?.[1]?.trim() ?? null;

  const base: ParsedAssistantQuery = {
    intent: "unknown",
    courseCode,
    assignmentQuery: null,
    rangeKind: null,
    from: null,
    to: null,
    thresholdPercent: null,
    thresholdDirection: null,
    sessionScope: null,
    topic: null,
    questionCount: null,
    difficulty: null,
  };

  const hasAttendanceWording =
    /\b(attendance|present|absent|checked in|register|attend|attended|miss|missed)\b/.test(lower);
  const isoDates = extractIsoDates(message);

  // Semester report: "generate the entire semester report for this class".
  if (
    /\breport\b/.test(lower) &&
    (/\bsemester\b/.test(lower) ||
      /\bentire\b/.test(lower) ||
      /\bfull\b/.test(lower) ||
      /\bwhole\b/.test(lower) ||
      /\bclass report\b/.test(lower))
  ) {
    return {
      ...base,
      intent: "semester_report",
      rangeKind: isoDates.length >= 2 ? "custom" : "semester",
      from: isoDates[0] ?? null,
      to: isoDates[1] ?? null,
    };
  }

  // Threshold lists: "how many people attended 70% of the classes" and its
  // negative twin "how many people did not attend 70%".
  const thresholdPercent = extractThresholdPercent(lower);
  if (thresholdPercent !== null && hasAttendanceWording) {
    const below =
      /\b(below|under|less than|fewer than|did not|didn't|do not|don't|not attend|not reach|failed to)\b/.test(
        lower,
      );
    return {
      ...base,
      intent: "attendance_threshold",
      thresholdPercent,
      thresholdDirection: below ? "below" : "above",
      rangeKind: /\btoday\b/.test(lower)
        ? "today"
        : isoDates.length >= 2
          ? "custom"
          : "semester",
      from: isoDates[0] ?? null,
      to: isoDates[1] ?? null,
    };
  }

  // Most-absent ranking: "who missed my class the most".
  if (
    /\b(miss|missed|absent|absence)\b/.test(lower) &&
    /\b(most|highest|worst|often|frequently|regularly)\b/.test(lower)
  ) {
    return {
      ...base,
      intent: "attendance_most_absent",
      rangeKind: /\btoday\b/.test(lower)
        ? "today"
        : isoDates.length >= 2
          ? "custom"
          : "semester",
      from: isoDates[0] ?? null,
      to: isoDates[1] ?? null,
    };
  }

  // Single-session headcount: "how many people attended my class".
  if (
    /\bhow many\b/.test(lower) &&
    /\b(attended|attend|came|present|showed up|turned up)\b/.test(lower)
  ) {
    if (isoDates.length >= 1) {
      return {
        ...base,
        intent: "attendance_session_count",
        sessionScope: "date",
        rangeKind: "custom",
        from: isoDates[0],
        to: isoDates[0],
      };
    }
    return {
      ...base,
      intent: "attendance_session_count",
      sessionScope: /\btoday\b/.test(lower) ? "today" : "last",
    };
  }

  let intent: AssistantIntent = "unknown";
  let rangeKind: ParsedAssistantQuery["rangeKind"] = null;

  const hasScoresWording = /\b(score|scores|mark|marks|grade|grades|result|results|performance)\b/.test(lower);
  const hasAssessmentWording = /\b(test|homework|assignment|quiz|exam|questions?)\b/.test(lower);
  const hasCreateVerb = CREATE_VERB.test(lower);
  const wantsSomething = WANT_PHRASE.test(lower);
  const hasReadVerb = /\b(get|show|pull|list|fetch|display)\b/.test(lower);

  if (hasScoresWording) {
    intent = "scores_by_course";
  } else if (
    hasAttendanceWording &&
    hasCreateVerb &&
    !/\b(get me|show|pull|give me|list)\b/.test(lower)
  ) {
    intent = "create_attendance_session";
  } else if (
    hasAssessmentWording &&
    (hasCreateVerb || wantsSomething) &&
    !hasReadVerb
  ) {
    intent = /\bhomework\b/.test(lower) ? "create_homework" : "create_test";
  } else if (hasAttendanceWording) {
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

  const isCreateAssessment = intent === "create_test" || intent === "create_homework";

  return {
    ...base,
    intent,
    courseCode,
    assignmentQuery: intent === "scores_by_course" ? quoted : null,
    rangeKind,
    from: null,
    to: null,
    topic: isCreateAssessment ? extractCreateTopic(message, courseCode) : null,
    questionCount: isCreateAssessment ? extractQuestionCount(lower) : null,
    difficulty: isCreateAssessment ? extractDifficulty(lower) : null,
  };
}
