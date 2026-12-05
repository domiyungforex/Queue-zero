import { describe, expect, it } from "vitest";
import {
  computeSemesterMarks,
  computeStudentAttendance,
  formatPercent,
  isAttendedRecord,
  rankByAbsence,
  splitByThreshold,
  type AttendanceRecordFact,
  type RosterFact,
} from "@/lib/academic/attendance-insights";
import {
  parseAssistantMessageHeuristically,
  resolveAssistantCourse,
  type LecturerCourse,
  type ParsedAssistantQuery,
} from "@/lib/academic/assistant";

const sessions = (n: number) => Array.from({ length: n }, (_, i) => `s${i + 1}`);

function rosterFor(studentIds: string[], sessionIds: string[]): RosterFact[] {
  return studentIds.flatMap((studentId) =>
    sessionIds.map((sessionId) => ({ sessionId, studentId })),
  );
}

function record(
  sessionId: string,
  studentId: string,
  status: string,
  checkInAt: string | null = null,
): AttendanceRecordFact {
  return { sessionId, studentId, status, checkInAt };
}

describe("isAttendedRecord — the product's own attended rule", () => {
  it("counts the attended statuses", () => {
    for (const status of ["PRESENT", "LATE", "EARLY_LEAVE", "INCOMPLETE", "FLAGGED"]) {
      expect(isAttendedRecord(status, null)).toBe(true);
    }
  });

  it("counts a sign-in even when the status alone would not", () => {
    expect(isAttendedRecord("ABSENT", "2026-11-02T08:01:00Z")).toBe(true);
  });

  it("does not count absent or excused records without a sign-in", () => {
    expect(isAttendedRecord("ABSENT", null)).toBe(false);
    expect(isAttendedRecord("EXCUSED", null)).toBe(false);
  });
});

describe("computeStudentAttendance", () => {
  it("measures each student only against sessions they were on the register for", () => {
    const held = sessions(3);
    const roster = [
      ...rosterFor(["ada"], held),
      // Bola joined mid-semester: only on the register for the last session.
      { sessionId: "s3", studentId: "bola" },
    ];
    const records = [
      record("s1", "ada", "PRESENT", "2026-11-02T08:00:00Z"),
      record("s2", "ada", "ABSENT"),
      record("s3", "ada", "LATE", "2026-11-16T08:20:00Z"),
      record("s3", "bola", "ABSENT"),
    ];
    const stats = computeStudentAttendance({ heldSessionIds: held, roster, records });
    const ada = stats.get("ada")!;
    expect(ada.held).toBe(3);
    expect(ada.attended).toBe(2);
    expect(ada.checkIns).toBe(2);
    expect(ada.missed).toBe(1);
    expect(ada.percent).toBeCloseTo(200 / 3, 5);
    const bola = stats.get("bola")!;
    expect(bola.held).toBe(1);
    expect(bola.attended).toBe(0);
    expect(bola.missed).toBe(1);
    expect(bola.percent).toBe(0);
  });

  it("treats excused sessions as neither attended nor missed but inside the basis", () => {
    const held = sessions(4);
    const roster = rosterFor(["ada"], held);
    const records = [
      record("s1", "ada", "PRESENT", "t"),
      record("s2", "ada", "PRESENT", "t"),
      record("s3", "ada", "EXCUSED"),
      record("s4", "ada", "ABSENT"),
    ];
    const ada = computeStudentAttendance({ heldSessionIds: held, roster, records }).get("ada")!;
    expect(ada.excused).toBe(1);
    expect(ada.attended).toBe(2);
    expect(ada.missed).toBe(1);
    expect(ada.percent).toBe(50);
  });

  it("ignores records and roster rows for sessions that were not held", () => {
    const roster = rosterFor(["ada"], ["s1", "sX"]);
    const records = [record("sX", "ada", "PRESENT", "t")];
    const ada = computeStudentAttendance({
      heldSessionIds: ["s1"],
      roster,
      records,
    }).get("ada")!;
    expect(ada.held).toBe(1);
    expect(ada.attended).toBe(0);
    expect(ada.missed).toBe(1);
  });
});

describe("rankByAbsence", () => {
  it("ranks by sessions missed, breaking ties on percentage then name", () => {
    const held = sessions(4);
    const roster = rosterFor(["ada", "bola", "chidi", "dara"], held);
    const records = [
      // Ada misses 2, Bola misses 2 (same percent), Chidi misses 3, Dara misses 0.
      record("s1", "ada", "ABSENT"), record("s2", "ada", "ABSENT"),
      record("s3", "ada", "PRESENT", "t"), record("s4", "ada", "PRESENT", "t"),
      record("s1", "bola", "ABSENT"), record("s2", "bola", "ABSENT"),
      record("s3", "bola", "PRESENT", "t"), record("s4", "bola", "PRESENT", "t"),
      record("s1", "chidi", "ABSENT"), record("s2", "chidi", "ABSENT"),
      record("s3", "chidi", "ABSENT"), record("s4", "chidi", "PRESENT", "t"),
      record("s1", "dara", "PRESENT", "t"), record("s2", "dara", "PRESENT", "t"),
      record("s3", "dara", "PRESENT", "t"), record("s4", "dara", "PRESENT", "t"),
    ];
    const stats = computeStudentAttendance({ heldSessionIds: held, roster, records });
    const names: Record<string, string> = {
      ada: "Ada Lovelace",
      bola: "Bola Ahmed",
      chidi: "Chidi Okeke",
      dara: "Dara Bello",
    };
    const ranked = rankByAbsence(stats.values(), (id) => names[id] ?? id);
    expect(ranked.map((s) => s.studentId)).toEqual(["chidi", "ada", "bola"]);
    expect(ranked[0].missed).toBe(3);
    // Dara never missed, so she is not on an absence ranking at all.
    expect(ranked.some((s) => s.studentId === "dara")).toBe(false);
  });
});

describe("splitByThreshold", () => {
  it("counts a student exactly at the threshold as at or above it", () => {
    const held = sessions(10);
    const roster = rosterFor(["ada", "bola"], held);
    const records: AttendanceRecordFact[] = [];
    // Ada attends exactly 7 of 10 (70%). Bola attends 6 of 10 (60%).
    for (let i = 1; i <= 10; i += 1) {
      records.push(record(`s${i}`, "ada", i <= 7 ? "PRESENT" : "ABSENT", i <= 7 ? "t" : null));
      records.push(record(`s${i}`, "bola", i <= 6 ? "PRESENT" : "ABSENT", i <= 6 ? "t" : null));
    }
    const stats = computeStudentAttendance({ heldSessionIds: held, roster, records });
    const split = splitByThreshold(stats.values(), 70);
    expect(split.atOrAbove.map((s) => s.studentId)).toEqual(["ada"]);
    expect(split.below.map((s) => s.studentId)).toEqual(["bola"]);
    expect(formatPercent(stats.get("ada")!.percent)).toBe("70%");
  });

  it("puts students with no held sessions in noBasis, in neither list", () => {
    const stats = computeStudentAttendance({
      heldSessionIds: ["s1"],
      roster: [{ sessionId: "s1", studentId: "ada" }],
      records: [record("s1", "ada", "PRESENT", "t")],
    });
    // A student known to the caller but never on a register.
    stats.set("ghost", {
      studentId: "ghost", held: 0, attended: 0, checkIns: 0, excused: 0, missed: 0, percent: null,
    });
    const split = splitByThreshold(stats.values(), 70);
    expect(split.noBasis.map((s) => s.studentId)).toEqual(["ghost"]);
    expect(split.atOrAbove.map((s) => s.studentId)).toEqual(["ada"]);
  });
});

describe("computeSemesterMarks — the semester report's mark layer", () => {
  const assignments = [
    { id: "a1", category: "CONTINUOUS_ASSESSMENT", totalMarks: 30 },
    { id: "a2", category: "HOMEWORK", totalMarks: 10 },
    { id: "a3", category: "EXAM", totalMarks: 70 },
  ];
  const order = ["HOMEWORK", "CONTINUOUS_ASSESSMENT", "EXAM"];

  it("totals each student's marks per mark type and overall", () => {
    const { categoriesPresent, perStudent } = computeSemesterMarks({
      assignments,
      categoryOrder: order,
      submissions: [
        { assignmentId: "a1", studentId: "ada", attemptNumber: 1, score: 24 },
        { assignmentId: "a2", studentId: "ada", attemptNumber: 1, score: 8 },
        { assignmentId: "a3", studentId: "ada", attemptNumber: 1, score: 55 },
        { assignmentId: "a1", studentId: "bola", attemptNumber: 1, score: 12 },
      ],
    });
    expect(categoriesPresent).toEqual(["HOMEWORK", "CONTINUOUS_ASSESSMENT", "EXAM"]);
    const ada = perStudent.get("ada")!;
    expect(ada.byCategory.get("CONTINUOUS_ASSESSMENT")).toEqual({ obtained: 24, available: 30, recordedCount: 1 });
    expect(ada.byCategory.get("HOMEWORK")).toEqual({ obtained: 8, available: 10, recordedCount: 1 });
    expect(ada.byCategory.get("EXAM")).toEqual({ obtained: 55, available: 70, recordedCount: 1 });
    expect(ada.totalObtained).toBe(87);
    expect(ada.totalAvailable).toBe(110);
    const bola = perStudent.get("bola")!;
    // Bola has no exam record: the category is absent, never a fabricated zero.
    expect(bola.byCategory.has("EXAM")).toBe(false);
    expect(bola.totalObtained).toBe(12);
    expect(bola.totalAvailable).toBe(30);
  });

  it("uses only the latest attempt, like the scores view", () => {
    const { perStudent } = computeSemesterMarks({
      assignments,
      categoryOrder: order,
      submissions: [
        { assignmentId: "a1", studentId: "ada", attemptNumber: 1, score: 10 },
        { assignmentId: "a1", studentId: "ada", attemptNumber: 2, score: 27 },
      ],
    });
    const ada = perStudent.get("ada")!;
    expect(ada.byCategory.get("CONTINUOUS_ASSESSMENT")?.obtained).toBe(27);
    expect(ada.recordedAssessments).toBe(1);
  });

  it("never presents an unmarked submission as a zero", () => {
    const { categoriesPresent, perStudent } = computeSemesterMarks({
      assignments,
      categoryOrder: order,
      submissions: [
        { assignmentId: "a1", studentId: "ada", attemptNumber: 1, score: null },
      ],
    });
    const ada = perStudent.get("ada")!;
    expect(ada.recordedAssessments).toBe(0);
    expect(ada.unmarkedSubmissions).toBe(1);
    expect(ada.byCategory.size).toBe(0);
    expect(categoriesPresent).toEqual([]);
  });
});

const mee403: LecturerCourse = {
  id: "course-mee-403",
  code: "MEE 403",
  title: "Thermodynamics",
  departmentName: "Mechanical Engineering",
};
const csc301: LecturerCourse = {
  id: "course-csc-301",
  code: "CSC 301",
  title: "Data Structures",
  departmentName: "Computer Science",
};

describe("parseAssistantMessageHeuristically — the attendance question families", () => {
  it("classifies a single-session headcount, defaulting to the last class", () => {
    const p = parseAssistantMessageHeuristically("How many people attended my class?");
    expect(p.intent).toBe("attendance_session_count");
    expect(p.sessionScope).toBe("last");
  });

  it("classifies today's headcount", () => {
    const p = parseAssistantMessageHeuristically("How many students attended my class today?");
    expect(p.intent).toBe("attendance_session_count");
    expect(p.sessionScope).toBe("today");
  });

  it("classifies the most-absent ranking", () => {
    const p = parseAssistantMessageHeuristically("Who missed my class the most?");
    expect(p.intent).toBe("attendance_most_absent");
    expect(p.rangeKind).toBe("semester");
  });

  it("classifies the at-or-above threshold question with its percentage", () => {
    const p = parseAssistantMessageHeuristically("How many people attended 70% of the classes?");
    expect(p.intent).toBe("attendance_threshold");
    expect(p.thresholdPercent).toBe(70);
    expect(p.thresholdDirection).toBe("above");
  });

  it("classifies the below-threshold question as the negative direction", () => {
    const p = parseAssistantMessageHeuristically("How many people did not attend 70% of the class?");
    expect(p.intent).toBe("attendance_threshold");
    expect(p.thresholdPercent).toBe(70);
    expect(p.thresholdDirection).toBe("below");
    const q = parseAssistantMessageHeuristically("Who is below 80 percent attendance?");
    expect(q.intent).toBe("attendance_threshold");
    expect(q.thresholdPercent).toBe(80);
    expect(q.thresholdDirection).toBe("below");
  });

  it("classifies the semester report request", () => {
    const p = parseAssistantMessageHeuristically("Generate the entire semester report for this class");
    expect(p.intent).toBe("semester_report");
    expect(p.rangeKind).toBe("semester");
  });

  it("keeps the older families intact", () => {
    expect(parseAssistantMessageHeuristically("Get me today's attendance").intent).toBe("attendance_today");
    expect(parseAssistantMessageHeuristically("Get me the test scores").intent).toBe("scores_by_course");
    expect(parseAssistantMessageHeuristically("Create a test on thermodynamics").intent).toBe("create_test");
  });
});

describe("scope — the new families refuse foreign courses", () => {
  function parsed(partial: Partial<ParsedAssistantQuery>): ParsedAssistantQuery {
    return {
      intent: "semester_report",
      courseCode: null,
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
      ...partial,
    };
  }

  it("refuses a semester report for a course the lecturer does not teach", () => {
    const res = resolveAssistantCourse({
      parsed: parsed({ courseCode: "EEE 305" }),
      message: "Generate the entire semester report for EEE 305",
      courses: [mee403, csc301],
    });
    expect(res.status).toBe("forbidden");
  });

  it("refuses a threshold question naming a foreign course", () => {
    const res = resolveAssistantCourse({
      parsed: parsed({ intent: "attendance_threshold", thresholdPercent: 70, thresholdDirection: "below" }),
      message: "How many people did not attend 70% of EEE 305 classes?",
      courses: [mee403, csc301],
    });
    expect(res.status).toBe("forbidden");
  });

  it("asks which course when a report request names none and several exist", () => {
    const res = resolveAssistantCourse({
      parsed: parsed({}),
      message: "Generate the entire semester report for this class",
      courses: [mee403, csc301],
    });
    expect(res.status).toBe("clarify");
  });
});
