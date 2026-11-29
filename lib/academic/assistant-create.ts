import type { AiGeneratedAssignmentDraft } from "@/lib/ai/anthropic";
import { ASSIGNMENT_CATEGORIES, QUESTION_TYPES, type AssignmentCategory } from "./types";
import type {
  AssistantAssignmentDraftPayload,
  AssistantAttendanceDraftPayload,
  AssistantDraftQuestion,
  LecturerCourse,
} from "./assistant";

/**
 * Pure mapping between assistant create drafts and the platform's existing
 * creation contracts.
 *
 * The assistant never writes to the database itself: approving a draft
 * re-validates the payload and hands it to the same contracts the
 * lecturer-facing flows already use — createAssignmentSchema (via
 * createAssignmentAction) for assignments and the "class" variant of
 * schoolInputSchema (via the school_create_accountless_class RPC) for
 * attendance sessions. Keeping the mapping pure makes the approve path
 * unit-testable without a database.
 */

export const CREATE_TEST_CATEGORY: AssignmentCategory = "CONTINUOUS_ASSESSMENT";
export const CREATE_HOMEWORK_CATEGORY: AssignmentCategory = "HOMEWORK";

const SUPPORTED_QUESTION_TYPES: ReadonlySet<string> = new Set(QUESTION_TYPES);

/** Normalise a generated question into the payload shape the chat carries. */
function toDraftQuestion(question: AiGeneratedAssignmentDraft["questions"][number]): AssistantDraftQuestion {
  return {
    questionType: SUPPORTED_QUESTION_TYPES.has(question.questionType)
      ? question.questionType
      : "SHORT_ANSWER",
    prompt: question.prompt.trim(),
    options: question.options.map((o) => o.trim()).filter(Boolean),
    marks: question.marks,
    formulaLatex: question.formulaLatex.trim(),
    acceptedAnswers: question.acceptedAnswers.map((a) => a.trim()).filter(Boolean),
    modelAnswer: question.modelAnswer.trim(),
    markingGuide: question.markingGuide.trim(),
  };
}

/**
 * Build the review-card payload from a generated draft. The marking
 * instructions prefer the AI-drafted assignment-level text and fall back to
 * a synthesis from the per-question guides, mirroring the wizard behaviour
 * in generated-questions.ts.
 */
export function buildAssistantDraftPayload(input: {
  draft: AiGeneratedAssignmentDraft;
  course: LecturerCourse;
  category: AssignmentCategory;
  topic: string;
  markingInstructions: string;
}): AssistantAssignmentDraftPayload {
  const questions = input.draft.questions
    .filter((q) => q.prompt.trim())
    .map(toDraftQuestion);
  const totalMarks = questions.reduce((sum, q) => sum + (Number(q.marks) || 0), 0);
  const fallbackTitle =
    input.category === CREATE_HOMEWORK_CATEGORY
      ? `${input.course.code} Homework — ${input.topic}`
      : `${input.course.code} Test — ${input.topic}`;
  return {
    courseId: input.course.id,
    category: input.category,
    title: input.draft.title.trim() || fallbackTitle,
    topic: input.topic,
    markingInstructions: input.markingInstructions,
    totalMarks,
    questions,
  };
}

/**
 * The lecturer-only model-answer field stores the answer key together with
 * the per-question marking guide — the same combination the assignment
 * wizard applies to AI-generated questions (generated-questions.ts).
 */
function combinedModelAnswer(question: AssistantDraftQuestion): string {
  const modelAnswer = question.modelAnswer.trim();
  const markingGuide = question.markingGuide.trim();
  if (modelAnswer && markingGuide && !modelAnswer.includes(markingGuide)) {
    return `${modelAnswer}\nMarking guide: ${markingGuide}`;
  }
  return modelAnswer || markingGuide;
}

/**
 * Map an approved draft payload to a createAssignmentSchema input.
 * publishNow is the only difference between "save as draft" and
 * "approve & publish"; everything else is identical so both paths are
 * validated by the same schema inside createAssignmentAction.
 */
export function buildCreateAssignmentInput(
  payload: AssistantAssignmentDraftPayload,
  publishNow: boolean,
) {
  const category = (ASSIGNMENT_CATEGORIES as readonly string[]).includes(payload.category)
    ? (payload.category as AssignmentCategory)
    : CREATE_HOMEWORK_CATEGORY;
  const questions = payload.questions
    .filter((q) => q.prompt.trim())
    .map((q) => ({
      questionType: SUPPORTED_QUESTION_TYPES.has(q.questionType)
        ? q.questionType
        : "SHORT_ANSWER",
      prompt: q.prompt.trim(),
      description: "",
      formulaLatex: q.formulaLatex ?? "",
      options: q.options ?? [],
      marks: Number(q.marks) || 0,
      negativeMarks: 0,
      partialCredit: false,
      acceptedAnswers: q.acceptedAnswers ?? [],
      modelAnswer: combinedModelAnswer(q),
      expectedFormula: "",
      expectedUnit: "",
      numericTolerance: 0,
      caseSensitive: false,
    }));
  const totalMarks =
    payload.totalMarks > 0
      ? payload.totalMarks
      : questions.reduce((sum, q) => sum + q.marks, 0);
  return {
    title: payload.title,
    courseId: payload.courseId,
    category,
    markingInstructions: payload.markingInstructions ?? "",
    totalMarks: Math.max(1, totalMarks),
    publishNow,
    questions,
    attachments: [] as never[],
  };
}

/** Map an approved attendance draft to the schoolInputSchema "class" shape. */
export function buildAttendanceCreateInput(payload: AssistantAttendanceDraftPayload) {
  return {
    action: "class" as const,
    course_id: payload.courseId,
    title: payload.title,
    starts_at: payload.startsAt,
    planned_ends_at: payload.plannedEndsAt,
    attendance_closes_at: payload.attendanceClosesAt,
    late_after_minutes: payload.lateAfterMinutes,
    departure_required: false,
    verification_mode: "STANDARD" as const,
  };
}
