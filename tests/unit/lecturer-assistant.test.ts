import { describe, expect, it } from "vitest";
import {
  assertCourseInScope,
  extractCourseCodeToken,
  findOwnCourseInMessage,
  parseAssistantMessageHeuristically,
  resolveAssistantCourse,
  resolveAttendanceRange,
  semesterStartFor,
  type LecturerCourse,
  type ParsedAssistantQuery,
} from "@/lib/academic/assistant";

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
const lecturerCourses = [mee403, csc301];

function parsed(partial: Partial<ParsedAssistantQuery>): ParsedAssistantQuery {
  return {
    intent: "attendance_today",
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

describe("resolveAssistantCourse — scoping", () => {
  it("refuses a course the lecturer does not teach, even when named explicitly", () => {
    const res = resolveAssistantCourse({
      parsed: parsed({ courseCode: "MEE 402" }),
      message: "Get me the test scores for MEE 402",
      courses: lecturerCourses,
    });
    expect(res.status).toBe("forbidden");
    if (res.status === "forbidden") expect(res.courseCode).toBe("MEE 402");
  });

  it("refuses a code-like token in the message that is not the lecturer's course", () => {
    const res = resolveAssistantCourse({
      parsed: parsed({ intent: "scores_by_course" }),
      message: "and for EEE 305?",
      courses: lecturerCourses,
    });
    expect(res.status).toBe("forbidden");
  });

  it("never resolves to a course outside the lecturer's list via the current-course context", () => {
    const res = resolveAssistantCourse({
      parsed: parsed({}),
      message: "Get me today's attendance",
      courses: lecturerCourses,
      currentCourseId: "course-belonging-to-someone-else",
    });
    // Unknown context id is ignored; with several courses it must clarify.
    expect(res.status).toBe("clarify");
  });

  it("assertCourseInScope throws for foreign courses and passes for own courses", () => {
    expect(() => assertCourseInScope("course-mee-402", lecturerCourses)).toThrow();
    expect(assertCourseInScope("course-mee-403", lecturerCourses).code).toBe("MEE 403");
  });
});

describe("resolveAssistantCourse — resolution order", () => {
  it("resolves an explicitly named own course (follow-up course switch)", () => {
    const res = resolveAssistantCourse({
      parsed: parsed({ intent: "scores_by_course" }),
      message: "and for CSC 301?",
      courses: lecturerCourses,
      currentCourseId: "course-mee-403",
    });
    expect(res.status).toBe("resolved");
    if (res.status === "resolved") expect(res.course.id).toBe("course-csc-301");
  });

  it("matches course codes case- and spacing-insensitively", () => {
    expect(findOwnCourseInMessage("attendance for mee403 please", lecturerCourses)?.id).toBe(
      "course-mee-403",
    );
    const res = resolveAssistantCourse({
      parsed: parsed({ courseCode: "csc301" }),
      message: "scores",
      courses: lecturerCourses,
    });
    expect(res.status).toBe("resolved");
  });

  it("falls back to the current course context when nothing is named", () => {
    const res = resolveAssistantCourse({
      parsed: parsed({ intent: "roster" }),
      message: "Show the class roster",
      courses: lecturerCourses,
      currentCourseId: "course-mee-403",
    });
    expect(res.status).toBe("resolved");
    if (res.status === "resolved") expect(res.course.code).toBe("MEE 403");
  });

  it("resolves automatically when the lecturer teaches exactly one course", () => {
    const res = resolveAssistantCourse({
      parsed: parsed({}),
      message: "Get me today's attendance",
      courses: [mee403],
    });
    expect(res.status).toBe("resolved");
  });

  it("asks a clarifying question listing the lecturer's courses when ambiguous", () => {
    const res = resolveAssistantCourse({
      parsed: parsed({ intent: "scores_by_course" }),
      message: "Get me the test scores",
      courses: lecturerCourses,
    });
    expect(res.status).toBe("clarify");
    if (res.status === "clarify") {
      expect(res.message).toContain("MEE 403");
      expect(res.message).toContain("CSC 301");
      expect(res.message).toContain("Mechanical Engineering");
      expect(res.message).toContain("Computer Science");
    }
  });
});

describe("parseAssistantMessageHeuristically — the named query families", () => {
  it("classifies test-score requests", () => {
    const p = parseAssistantMessageHeuristically("Get me the test score of each student in this course");
    expect(p.intent).toBe("scores_by_course");
  });

  it("classifies today's attendance", () => {
    const p = parseAssistantMessageHeuristically("Get me today's attendance");
    expect(p.intent).toBe("attendance_today");
  });

  it("classifies semester attendance as a range", () => {
    const p = parseAssistantMessageHeuristically("Get me all of this semester's attendance in this course");
    expect(p.intent).toBe("attendance_range");
    expect(p.rangeKind).toBe("semester");
  });

  it("extracts a named course code for resolution", () => {
    expect(extractCourseCodeToken("scores for MEE 403")).toBe("MEE 403");
    expect(parseAssistantMessageHeuristically("attendance for csc301").courseCode).toBe("CSC 301");
  });

  it("leaves unrelated messages unknown", () => {
    expect(parseAssistantMessageHeuristically("Hello there").intent).toBe("unknown");
  });
});

describe("attendance ranges", () => {
  it("computes today's range", () => {
    const now = new Date(2026, 10, 29, 15, 30);
    const range = resolveAttendanceRange(parsed({ intent: "attendance_today" }), now);
    expect(range?.from.getHours()).toBe(0);
    expect(range?.label).toContain("today");
    expect(range!.to.getTime() - range!.from.getTime()).toBe(24 * 60 * 60 * 1000);
  });

  it("maps semester starts on the Nigerian academic calendar", () => {
    expect(semesterStartFor(new Date(2026, 10, 29))).toEqual(new Date(2026, 8, 1)); // Nov → 1 Sep
    expect(semesterStartFor(new Date(2027, 0, 15))).toEqual(new Date(2026, 8, 1)); // Jan → previous 1 Sep
    expect(semesterStartFor(new Date(2027, 3, 10))).toEqual(new Date(2027, 1, 1)); // Apr → 1 Feb
  });

  it("rejects invalid custom ranges", () => {
    const bad = resolveAttendanceRange(
      parsed({ intent: "attendance_range", rangeKind: "custom", from: "2026-13-01", to: "2026-11-01" }),
      new Date(2026, 10, 29),
    );
    expect(bad).toBeNull();
    const backwards = resolveAttendanceRange(
      parsed({ intent: "attendance_range", rangeKind: "custom", from: "2026-11-10", to: "2026-11-01" }),
      new Date(2026, 10, 29),
    );
    expect(backwards).toBeNull();
  });

  it("accepts a valid custom range", () => {
    const range = resolveAttendanceRange(
      parsed({ intent: "attendance_range", rangeKind: "custom", from: "2026-11-02", to: "2026-11-06" }),
      new Date(2026, 10, 29),
    );
    expect(range).not.toBeNull();
    expect(range?.label).toContain("2 Nov 2026");
  });
});
