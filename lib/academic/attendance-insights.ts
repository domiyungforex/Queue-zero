/**
 * Deterministic attendance and marks computation for the lecturer assistant.
 *
 * Pure functions only: the assistant's executors load rows from the database
 * (scoped to the signed-in lecturer's own courses) and hand them here; every
 * number the lecturer sees is produced by this code, never by the language
 * model. The attended rule mirrors lib/school/dashboard.ts exactly: a record
 * counts as attended when the student signed in (check_in_at set) or the
 * record status is one of the attended statuses.
 */

export const ATTENDED_STATUSES: ReadonlySet<string> = new Set([
  "PRESENT",
  "LATE",
  "EARLY_LEAVE",
  "INCOMPLETE",
  "FLAGGED",
]);

export function isAttendedRecord(status: string, checkInAt: string | null): boolean {
  return checkInAt !== null || ATTENDED_STATUSES.has(status);
}

export interface AttendanceRecordFact {
  sessionId: string;
  studentId: string;
  status: string;
  checkInAt: string | null;
}

export interface RosterFact {
  sessionId: string;
  studentId: string;
}

export interface StudentAttendanceStat {
  studentId: string;
  /** Sessions actually held where the student was on the frozen register. */
  held: number;
  attended: number;
  /** Sessions where the student signed in (a check-in was recorded). */
  checkIns: number;
  excused: number;
  /** Held sessions the student neither attended nor was excused from. */
  missed: number;
  /** attended / held as a percentage, or null when no sessions were held for them. */
  percent: number | null;
}

/**
 * Per-student attendance over a set of held sessions. A student's basis is
 * the sessions where they appear on the session register (class_roster is
 * frozen when a session opens, so a student who joined the course mid
 * semester is only measured against sessions they were expected at).
 * Excused sessions count in the basis but are neither attended nor missed.
 */
export function computeStudentAttendance(input: {
  heldSessionIds: readonly string[];
  roster: readonly RosterFact[];
  records: readonly AttendanceRecordFact[];
}): Map<string, StudentAttendanceStat> {
  const held = new Set(input.heldSessionIds);
  const stats = new Map<string, StudentAttendanceStat>();
  const ensure = (studentId: string): StudentAttendanceStat => {
    let stat = stats.get(studentId);
    if (!stat) {
      stat = {
        studentId,
        held: 0,
        attended: 0,
        checkIns: 0,
        excused: 0,
        missed: 0,
        percent: null,
      };
      stats.set(studentId, stat);
    }
    return stat;
  };

  const rosteredSessions = new Map<string, Set<string>>();
  for (const row of input.roster) {
    if (!held.has(row.sessionId)) continue;
    const set = rosteredSessions.get(row.studentId) ?? new Set<string>();
    set.add(row.sessionId);
    rosteredSessions.set(row.studentId, set);
    ensure(row.studentId).held = set.size;
  }

  const attendedSessions = new Map<string, Set<string>>();
  const excusedSessions = new Map<string, Set<string>>();
  for (const record of input.records) {
    if (!held.has(record.sessionId)) continue;
    const stat = ensure(record.studentId);
    if (record.checkInAt !== null) stat.checkIns += 1;
    if (isAttendedRecord(record.status, record.checkInAt)) {
      const set = attendedSessions.get(record.studentId) ?? new Set<string>();
      set.add(record.sessionId);
      attendedSessions.set(record.studentId, set);
    } else if (record.status === "EXCUSED") {
      const set = excusedSessions.get(record.studentId) ?? new Set<string>();
      set.add(record.sessionId);
      excusedSessions.set(record.studentId, set);
    }
  }

  for (const stat of stats.values()) {
    stat.attended = attendedSessions.get(stat.studentId)?.size ?? 0;
    stat.excused = excusedSessions.get(stat.studentId)?.size ?? 0;
    stat.missed = Math.max(0, stat.held - stat.attended - stat.excused);
    stat.percent = stat.held > 0 ? (stat.attended * 100) / stat.held : null;
  }
  return stats;
}

/**
 * Rank students by sessions missed, worst first. Ties break on the lower
 * attendance percentage, then on name, so the order is stable and fair.
 */
export function rankByAbsence(
  stats: Iterable<StudentAttendanceStat>,
  nameOf: (studentId: string) => string,
): StudentAttendanceStat[] {
  return [...stats]
    .filter((s) => s.missed > 0)
    .sort((a, b) => {
      if (b.missed !== a.missed) return b.missed - a.missed;
      const pa = a.percent ?? 0;
      const pb = b.percent ?? 0;
      if (pa !== pb) return pa - pb;
      return nameOf(a.studentId).localeCompare(nameOf(b.studentId));
    });
}

export interface ThresholdSplit {
  atOrAbove: StudentAttendanceStat[];
  below: StudentAttendanceStat[];
  /** Students with no held sessions in scope: no percentage exists for them. */
  noBasis: StudentAttendanceStat[];
}

/**
 * Split students at an attendance percentage. A student exactly at the
 * threshold counts as at or above it. The comparison uses the unrounded
 * percentage, so 7 of 10 sessions is exactly 70 percent.
 */
export function splitByThreshold(
  stats: Iterable<StudentAttendanceStat>,
  thresholdPercent: number,
): ThresholdSplit {
  const atOrAbove: StudentAttendanceStat[] = [];
  const below: StudentAttendanceStat[] = [];
  const noBasis: StudentAttendanceStat[] = [];
  for (const stat of stats) {
    if (stat.percent === null) {
      noBasis.push(stat);
    } else if (stat.percent >= thresholdPercent - 1e-9) {
      atOrAbove.push(stat);
    } else {
      below.push(stat);
    }
  }
  const byPercentThenName = (a: StudentAttendanceStat, b: StudentAttendanceStat) =>
    (b.percent ?? 0) - (a.percent ?? 0);
  atOrAbove.sort(byPercentThenName);
  below.sort((a, b) => (a.percent ?? 0) - (b.percent ?? 0));
  return { atOrAbove, below, noBasis };
}

/** One decimal place at most, without a trailing ".0". */
export function formatPercent(percent: number | null): string {
  if (percent === null) return "—";
  const rounded = Math.round(percent * 10) / 10;
  return `${Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1)}%`;
}

/** Marks are numeric(8,2): show at most two decimals, trimming trailing zeros. */
export function formatMark(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : String(rounded);
}

export const CATEGORY_LABELS: Record<string, string> = {
  CONTINUOUS_ASSESSMENT: "Tests / CA",
  HOMEWORK: "Homework",
  EXAM: "Exam",
  CLASSWORK: "Classwork",
  TAKE_HOME: "Take-home",
  INDIVIDUAL_PROJECT: "Individual project",
  GROUP_PROJECT: "Group project",
  PRACTICAL: "Practical",
  LAB_REPORT: "Lab report",
  RESEARCH_PAPER: "Research paper",
  ESSAY: "Essay",
  OTHER: "Other",
};

export function categoryLabel(category: string): string {
  return CATEGORY_LABELS[category] ?? category.replaceAll("_", " ");
}

export interface AssignmentMarkSource {
  id: string;
  category: string;
  totalMarks: number;
}

export interface SubmissionMarkSource {
  assignmentId: string;
  studentId: string;
  attemptNumber: number;
  /** final_score ?? auto_score; null when submitted but not marked yet. */
  score: number | null;
}

export interface StudentCategoryMarks {
  obtained: number;
  /** Total marks of the assessments in this category where a mark is recorded. */
  available: number;
  recordedCount: number;
}

export interface StudentMarks {
  studentId: string;
  byCategory: Map<string, StudentCategoryMarks>;
  totalObtained: number;
  totalAvailable: number;
  /** Assessments with a recorded mark for this student. */
  recordedAssessments: number;
  /** Latest submissions that exist but carry no mark yet. */
  unmarkedSubmissions: number;
}

/**
 * Aggregate recorded marks per student and category. Only the latest attempt
 * per student per assignment counts (the same rule the scores view uses).
 * A submission with no score contributes nothing: it is counted as unmarked,
 * never as a zero.
 */
export function computeSemesterMarks(input: {
  assignments: readonly AssignmentMarkSource[];
  submissions: readonly SubmissionMarkSource[];
  categoryOrder: readonly string[];
}): { categoriesPresent: string[]; perStudent: Map<string, StudentMarks> } {
  const assignmentById = new Map(input.assignments.map((a) => [a.id, a]));

  const latest = new Map<string, SubmissionMarkSource>();
  for (const sub of input.submissions) {
    if (!assignmentById.has(sub.assignmentId)) continue;
    const key = `${sub.assignmentId}:${sub.studentId}`;
    const existing = latest.get(key);
    if (existing && existing.attemptNumber >= sub.attemptNumber) continue;
    latest.set(key, sub);
  }

  const perStudent = new Map<string, StudentMarks>();
  const ensure = (studentId: string): StudentMarks => {
    let marks = perStudent.get(studentId);
    if (!marks) {
      marks = {
        studentId,
        byCategory: new Map(),
        totalObtained: 0,
        totalAvailable: 0,
        recordedAssessments: 0,
        unmarkedSubmissions: 0,
      };
      perStudent.set(studentId, marks);
    }
    return marks;
  };

  const present = new Set<string>();
  for (const sub of latest.values()) {
    const assignment = assignmentById.get(sub.assignmentId);
    if (!assignment) continue;
    const marks = ensure(sub.studentId);
    if (sub.score === null) {
      marks.unmarkedSubmissions += 1;
      continue;
    }
    present.add(assignment.category);
    let categoryMarks = marks.byCategory.get(assignment.category);
    if (!categoryMarks) {
      categoryMarks = { obtained: 0, available: 0, recordedCount: 0 };
      marks.byCategory.set(assignment.category, categoryMarks);
    }
    categoryMarks.obtained += sub.score;
    categoryMarks.available += assignment.totalMarks;
    categoryMarks.recordedCount += 1;
    marks.totalObtained += sub.score;
    marks.totalAvailable += assignment.totalMarks;
    marks.recordedAssessments += 1;
  }

  const categoriesPresent = input.categoryOrder.filter((c) => present.has(c));
  for (const category of present) {
    if (!categoriesPresent.includes(category)) categoriesPresent.push(category);
  }
  return { categoriesPresent, perStudent };
}
