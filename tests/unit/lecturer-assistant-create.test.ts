import { describe, expect, it } from "vitest";
import {
  buildAttendanceDraftDefaults,
  extractCreateTopic,
  parseAssistantMessageHeuristically,
  resolveAssistantCourse,
  type LecturerCourse,
  type ParsedAssistantQuery,
} from "@/lib/academic/assistant";
import {
  buildAssistantDraftPayload,
  buildAttendanceCreateInput,
  buildCreateAssignmentInput,
  CREATE_HOMEWORK_CATEGORY,
  CREATE_TEST_CATEGORY,
} from "@/lib/academic/assistant-create";
import { createAssignmentSchema } from "@/lib/academic/types";
import { schoolInputSchema } from "@/lib/school/validation";
import type { AiGeneratedAssignmentDraft } from "@/lib/ai/anthropic";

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
    intent: "unknown",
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

describe("create-intent classification (heuristic fallback)", () => {
  it("classifies the owner's exact message as create_test with its topic", () => {
    const p = parseAssistantMessageHeuristically("I want test questions on applied thermodynamics");
    expect(p.intent).toBe("create_test");
    expect(p.topic).toBe("applied thermodynamics");
  });

  it("classifies homework creation and extracts the named course", () => {
    const p = parseAssistantMessageHeuristically("Create homework on quadratic equations for MEE 403");
    expect(p.intent).toBe("create_homework");
    expect(p.courseCode).toBe("MEE 403");
    expect(p.topic).toBe("quadratic equations");
  });

  it("classifies attendance-session creation", () => {
    const p = parseAssistantMessageHeuristically("Create today's attendance for MEE 403");
    expect(p.intent).toBe("create_attendance_session");
    expect(p.courseCode).toBe("MEE 403");
  });

  it("extracts question count and difficulty for generation", () => {
    const p = parseAssistantMessageHeuristically("Generate 12 hard questions on heat transfer");
    expect(p.intent).toBe("create_test");
    expect(p.questionCount).toBe(12);
    expect(p.difficulty).toBe("HARD");
    expect(p.topic).toBe("heat transfer");
  });

  it("keeps read intents read: attendance questions are not creates", () => {
    expect(parseAssistantMessageHeuristically("Get me today's attendance").intent).toBe(
      "attendance_today",
    );
    expect(parseAssistantMessageHeuristically("Get me this semester's attendance").intent).toBe(
      "attendance_range",
    );
  });

  it("keeps score requests as reads even with create-adjacent wording", () => {
    expect(
      parseAssistantMessageHeuristically("Get me the test score of each student in this course")
        .intent,
    ).toBe("scores_by_course");
    expect(parseAssistantMessageHeuristically("Show the class roster").intent).toBe("roster");
  });

  it("topic extraction strips the course code and framing words", () => {
    expect(extractCreateTopic("Create a test on thermodynamics for MEE 403", "MEE 403")).toBe(
      "thermodynamics",
    );
    expect(extractCreateTopic("I want test questions on applied thermodynamics", null)).toBe(
      "applied thermodynamics",
    );
    expect(extractCreateTopic("Create a test", null)).toBeNull();
  });
});

describe("scoping on create intents", () => {
  it("refuses to create in a course the lecturer does not teach", () => {
    const res = resolveAssistantCourse({
      parsed: parsed({ intent: "create_test", courseCode: "MEE 402", topic: "thermodynamics" }),
      message: "Create a test on thermodynamics for MEE 402",
      courses: lecturerCourses,
    });
    expect(res.status).toBe("forbidden");
  });

  it("refuses attendance creation for a foreign course named in the message", () => {
    const res = resolveAssistantCourse({
      parsed: parsed({ intent: "create_attendance_session" }),
      message: "Create today's attendance for EEE 305",
      courses: lecturerCourses,
    });
    expect(res.status).toBe("forbidden");
  });

  it("asks for clarification before creating when the course is ambiguous", () => {
    const res = resolveAssistantCourse({
      parsed: parsed({ intent: "create_homework", topic: "sorting" }),
      message: "Create homework on sorting",
      courses: lecturerCourses,
    });
    expect(res.status).toBe("clarify");
  });

  it("resolves creation against the current course context", () => {
    const res = resolveAssistantCourse({
      parsed: parsed({ intent: "create_test", topic: "entropy" }),
      message: "I want test questions on entropy",
      courses: lecturerCourses,
      currentCourseId: "course-mee-403",
    });
    expect(res.status).toBe("resolved");
    if (res.status === "resolved") expect(res.course.id).toBe("course-mee-403");
  });
});

const generatedDraft: AiGeneratedAssignmentDraft = {
  title: "Applied Thermodynamics Test",
  markingInstructions: "Award full marks only for complete derivations.",
  questions: [
    {
      questionType: "MCQ",
      prompt: "Which law states that energy cannot be created or destroyed?",
      options: ["First law", "Second law", "Zeroth law", "Third law"],
      marks: 5,
      formulaLatex: "",
      acceptedAnswers: ["First law"],
      modelAnswer: "The first law of thermodynamics.",
      markingGuide: "1 mark for the correct option.",
    },
    {
      questionType: "SHORT_ANSWER",
      prompt: "State the Kelvin-Planck statement of the second law.",
      options: [],
      marks: 10,
      formulaLatex: "",
      acceptedAnswers: [],
      modelAnswer: "No heat engine can operate in a cycle while transferring heat with a single thermal reservoir only.",
      markingGuide: "Full marks for the complete statement.",
    },
  ],
};

describe("approve → draft creation mapping", () => {
  // createAssignmentSchema requires a real UUID course id, like production data.
  const uuidCourse: LecturerCourse = {
    ...mee403,
    id: "3d0709a6-fcc0-401a-a8a3-a76bd4890406",
  };
  const payload = buildAssistantDraftPayload({
    draft: generatedDraft,
    course: uuidCourse,
    category: CREATE_TEST_CATEGORY,
    topic: "applied thermodynamics",
    markingInstructions: generatedDraft.markingInstructions,
  });

  it("builds the review payload with totals and category", () => {
    expect(payload.courseId).toBe("3d0709a6-fcc0-401a-a8a3-a76bd4890406");
    expect(payload.category).toBe("CONTINUOUS_ASSESSMENT");
    expect(payload.totalMarks).toBe(15);
    expect(payload.questions).toHaveLength(2);
    expect(CREATE_HOMEWORK_CATEGORY).toBe("HOMEWORK");
  });

  it("maps to a createAssignmentSchema-valid draft input", () => {
    const input = buildCreateAssignmentInput(payload, false);
    const result = createAssignmentSchema.safeParse(input);
    expect(result.success).toBe(true);
    expect(input.publishNow).toBe(false);
    expect(input.courseId).toBe("3d0709a6-fcc0-401a-a8a3-a76bd4890406");
    expect(input.totalMarks).toBe(15);
    expect(input.questions[0].options).toEqual([
      "First law",
      "Second law",
      "Zeroth law",
      "Third law",
    ]);
    expect(input.questions[0].acceptedAnswers).toEqual(["First law"]);
    // The marking guide travels with the lecturer-only model answer.
    expect(input.questions[0].modelAnswer).toContain("Marking guide:");
  });

  it("approve & publish only flips publishNow", () => {
    const draftInput = buildCreateAssignmentInput(payload, false);
    const publishInput = buildCreateAssignmentInput(payload, true);
    expect(publishInput.publishNow).toBe(true);
    expect({ ...publishInput, publishNow: false }).toEqual(draftInput);
    expect(createAssignmentSchema.safeParse(publishInput).success).toBe(true);
  });
});

describe("attendance draft defaults and mapping", () => {
  it("produces a schoolInputSchema-valid class payload", () => {
    const now = new Date("2026-11-29T09:00:00.000Z");
    const defaults = buildAttendanceDraftDefaults(now);
    const input = buildAttendanceCreateInput({
      courseId: "3d0709a6-fcc0-401a-a8a3-a76bd4890406",
      title: null,
      ...defaults,
    });
    const result = schoolInputSchema.safeParse(input);
    expect(result.success).toBe(true);
    expect(defaults.lateAfterMinutes).toBe(15);
    expect(Date.parse(defaults.plannedEndsAt)).toBeGreaterThan(Date.parse(defaults.startsAt));
    expect(Date.parse(defaults.attendanceClosesAt)).toBeLessThanOrEqual(
      Date.parse(defaults.plannedEndsAt),
    );
  });
});
