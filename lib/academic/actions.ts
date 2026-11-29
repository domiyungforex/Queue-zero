"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireBusinessMembership } from "@/lib/business/membership";
import { requireUserId } from "@/lib/auth/server";
import { createJoinSupabaseClient } from "@/lib/db/join-server";
import { createUserSupabaseClient } from "@/lib/db/server";
import { archiveAssignmentSchema, createAssignmentSchema, deleteAssignmentSchema, updateAssignmentSchema } from "./types";
import { signAssignmentGuestToken } from "./distribution";
import { evaluateStudentAllowance, type FeeCategory } from "./allowance-ledger";
import { loadFeeConfig } from "./guest-actions";
import { computeLetterGrade, gradeObjectiveSubmission, type ObjectiveQuestionKey } from "./marking";
import { analyzeSubmissionSimilarity, assessAiWritingRisk } from "./integrity";
import { evaluateSubjectiveAnswerWithClaude, generateQuestionsWithClaude } from "@/lib/ai/anthropic";
import { gatherResearchSources, type ResearchSource } from "@/lib/ai/research";
import { draftMarkingInstructions } from "./generated-questions";
import { readPrivateImage } from "@/lib/storage/store-image";
import { extractTextFromDocxBuffer } from "./ingestion";

type DbResult<T = unknown> = Promise<{ data: T | null; error: { message?: string } | null; count?: number | null }>;

function academicDb() {
  return createJoinSupabaseClient() as unknown as {
    from: (table: string) => {
      select: (cols: string, opts?: { count?: "exact"; head?: boolean }) => {
        eq: (c: string, v: unknown) => {
          eq: (c2: string, v2: unknown) => {
            eq: (c3: string, v3: unknown) => {
              maybeSingle: () => DbResult<Record<string, unknown>>;
              order: (c4: string, opts?: { ascending: boolean }) => DbResult<Record<string, unknown>[]>;
            };
            maybeSingle: () => DbResult<Record<string, unknown>>;
            order: (c3: string, opts?: { ascending: boolean }) => DbResult<Record<string, unknown>[]>;
          } & DbResult<Record<string, unknown>[]>;
          maybeSingle: () => DbResult<Record<string, unknown>>;
          order: (c3: string, opts?: { ascending: boolean }) => DbResult<Record<string, unknown>[]>;
        } & DbResult<Record<string, unknown>[]>;
      };
      insert: (row: unknown) => {
        select: (cols: string) => { single: () => DbResult<Record<string, unknown>> };
      } & DbResult<unknown>;
      upsert: (row: unknown, opts?: { onConflict?: string }) => DbResult<unknown>;
      update: (row: unknown) => {
        eq: (c: string, v: unknown) => {
          eq: (c2: string, v2: unknown) => DbResult<unknown>;
        } & DbResult<unknown>;
      };
      delete: () => {
        eq: (c: string, v: unknown) => {
          eq: (c2: string, v2: unknown) => DbResult<unknown>;
        } & DbResult<unknown>;
      };
    };
  };
}

function isStaffRole(role: string) {
  return ["owner", "admin", "manager", "lecturer"].includes(role);
}

function zodFieldErrors(error: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.length > 0 ? issue.path.join(".") : "form";
    if (!out[key]) out[key] = issue.message;
  }
  return out;
}

type DbErrorLike = { code?: string; message?: string; details?: string | null; hint?: string | null } | null | undefined;

/**
 * Assignment saves used to collapse every database failure into
 * "Could not save assignment.", which made a production outage (missing
 * migration on the assignments tables) indistinguishable from a typo.
 * Log the full provider error server-side and return a specific,
 * user-safe reason keyed by the Postgres error code.
 */
function assignmentSaveErrorMessage(error: DbErrorLike): string {
  const code = error?.code ?? "";
  const message = error?.message ?? "";
  if (code === "42P01" || code === "42703" || /does not exist/i.test(message)) {
    return "Assignment storage is not ready on the server yet (a database update is pending). Nothing was saved — please contact support.";
  }
  if (code === "23503") {
    return "The selected course could not be verified for this workspace. Re-select the course and try again.";
  }
  if (code === "23514") {
    return "One of the assignment settings was rejected by the server. Check the marks, dates and limits, then try again.";
  }
  if (code === "23505") {
    return "An assignment with these details already exists.";
  }
  return `Could not save assignment (error ${code || "unknown"}). Please try again; if it keeps happening, contact support with this error code.`;
}

function logAssignmentSaveError(stage: string, error: DbErrorLike, context: Record<string, unknown>) {
  console.error("Assignment save failed", {
    stage,
    code: error?.code ?? null,
    message: error?.message ?? null,
    details: error?.details ?? null,
    hint: error?.hint ?? null,
    ...context,
  });
}

export async function createAssignmentAction(input: unknown) {
  const membership = await requireBusinessMembership();
  if (!isStaffRole(membership.role)) {
    return { ok: false as const, error: "Not authorized to create assignments." };
  }

  const parsed = createAssignmentSchema.safeParse(input);
  if (!parsed.success) {
    const fieldErrors = zodFieldErrors(parsed.error);
    return {
      ok: false as const,
      error: parsed.error.issues[0]?.message ?? "Invalid assignment data.",
      fieldErrors,
    };
  }

  const v = parsed.data;
  const activeQuestions = v.questions.filter((q) => Boolean(q.prompt?.trim()));
  const hasStudentAttachment = v.attachments.some((a) => a.attachmentRole !== "LECTURER_ONLY");
  if (v.publishNow && activeQuestions.length === 0 && !v.instructions?.trim() && !hasStudentAttachment) {
    return {
      ok: false as const,
      error: "Upload a document, add instructions, or add at least one question before publishing.",
      fieldErrors: { "questions.0.prompt": "Upload a document, add instructions, or add at least one question before publishing." },
    };
  }

  const userId = await requireUserId();
  const userDb = await createUserSupabaseClient();
  if (v.courseId) {
    const { data: course } = await userDb
      .from("courses")
      .select("id")
      .eq("id", v.courseId)
      .eq("organization_id", membership.businessId)
      .maybeSingle();

    if (!course) {
      return {
        ok: false as const,
        error: "Selected course was not found or access was denied.",
        fieldErrors: { courseId: "Selected course was not found or access was denied." },
      };
    }
  }

  const db = academicDb();
  const status = v.publishNow ? "PUBLISHED" : "DRAFT";
  const courseClassificationStatus = v.courseId ? "CATALOG" : "MANUAL_UNVERIFIED";
  const { data: created, error } = await db
    .from("assignments")
    .insert({
      organization_id: membership.businessId,
      course_id: v.courseId || null,
      manual_course_code: v.courseId ? null : v.manualCourseCode || null,
      manual_course_name: v.courseId ? null : v.manualCourseName || null,
      manual_department: v.courseId ? null : v.manualDepartment || null,
      manual_faculty: v.courseId ? null : v.manualFaculty || null,
      manual_level: v.courseId ? null : v.manualLevel || null,
      course_classification_status: courseClassificationStatus,
      created_by: userId,
      title: v.title,
      description: v.description || null,
      instructions: v.instructions || null,
      learning_objectives: v.learningObjectives || null,
      academic_session: v.academicSession || null,
      semester: v.semester || null,
      class_group: v.classGroup || null,
      target_audience: v.targetAudience,
      target_department: v.targetDepartment || null,
      target_level: v.targetLevel || null,
      target_class_session_id: v.targetClassSessionId || null,
      category: v.category,
      status,
      opens_at: v.opensAt || null,
      due_at: v.dueAt || null,
      closes_at: v.closesAt || null,
      published_at: v.publishNow ? new Date().toISOString() : null,
      max_attempts: v.maxAttempts,
      late_policy: v.latePolicy,
      late_penalty_percent: v.latePenaltyPercent,
      allowed_formats: v.allowedFormats,
      max_upload_mb: v.maxUploadMb,
      submission_mode: v.submissionMode,
      allow_text_answer: v.allowTextAnswer,
      allow_file_upload: v.allowFileUpload,
      allow_photo_submission: v.allowPhotoSubmission,
      allow_edit_after_submit: v.allowEditAfterSubmit,
      allow_resubmission: v.allowResubmission,
      marking_mode: v.markingMode,
      subject_domain: v.subjectDomain,
      marking_instructions: v.markingInstructions || null,
      max_attachments: v.maxAttachments,
      total_marks: v.totalMarks,
      release_marks_immediately: v.releaseMarksImmediately,
    })
    .select("id")
    .single();

  if (error || !created?.id) {
    logAssignmentSaveError("assignments.insert", error, {
      organizationId: membership.businessId,
      courseId: v.courseId,
      publishNow: v.publishNow,
    });
    return { ok: false as const, error: assignmentSaveErrorMessage(error) };
  }

  const assignmentId = String(created.id);
  // Question / answer-key / attachment failures used to be ignored, leaving
  // a published assignment with missing questions. Fail the whole save and
  // remove the partial assignment instead (deleting it cascades to any
  // questions already inserted).
  const failSave = async (stage: string, stageError: DbErrorLike) => {
    logAssignmentSaveError(stage, stageError, { organizationId: membership.businessId, assignmentId });
    await db.from("assignments").delete().eq("id", assignmentId).eq("organization_id", membership.businessId);
    return { ok: false as const, error: assignmentSaveErrorMessage(stageError) };
  };

  for (let i = 0; i < activeQuestions.length; i += 1) {
    const q = activeQuestions[i];
    const { data: qRow, error: qError } = await db
      .from("assignment_questions")
      .insert({
        organization_id: membership.businessId,
        assignment_id: assignmentId,
        position: i + 1,
        question_type: q.questionType,
        prompt: q.prompt.trim(),
        description: q.description || null,
        formula_latex: q.formulaLatex || null,
        options: q.options,
        marks: q.marks,
        negative_marks: q.negativeMarks,
        partial_credit: q.partialCredit,
      })
      .select("id")
      .single();

    if (qError || !qRow?.id) {
      return failSave("assignment_questions.insert", qError);
    }

    const { error: keyError } = await db.from("answer_keys").insert({
      organization_id: membership.businessId,
      assignment_id: assignmentId,
      question_id: qRow.id,
      accepted_answers: q.acceptedAnswers,
      model_answer: q.modelAnswer || null,
      expected_formula: q.expectedFormula || null,
      expected_unit: q.expectedUnit || null,
      numeric_tolerance: q.numericTolerance,
      case_sensitive: q.caseSensitive,
    });
    if (keyError) {
      return failSave("answer_keys.insert", keyError);
    }
  }

  if (v.attachments.length > 0) {
    const { error: attError } = await db.from("assignment_attachments").insert(
      v.attachments.map((att, idx) => ({
        organization_id: membership.businessId,
        assignment_id: assignmentId,
        file_name: att.fileName,
        display_title: att.displayTitle || att.fileName,
        description: att.description || null,
        mime_type: att.mimeType,
        size_bytes: att.sizeBytes,
        storage_path: att.storagePath,
        attachment_role: att.attachmentRole,
        sort_order: att.sortOrder || idx + 1,
        uploaded_by: userId,
      })),
    );
    if (attError) {
      return failSave("assignment_attachments.insert", attError);
    }
  }

  revalidatePath("/dashboard/academic");
  revalidatePath("/dashboard/academic/assignments");
  return { ok: true as const, assignmentId };
}

export async function publishAssignmentAction(assignmentId: string) {
  const membership = await requireBusinessMembership();
  if (!isStaffRole(membership.role)) return { ok: false as const, error: "Not authorized." };
  if (!z.uuid().safeParse(assignmentId).success) return { ok: false as const, error: "Invalid assignment." };

  const db = academicDb();
  const { error } = await db
    .from("assignments")
    .update({ status: "PUBLISHED", published_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    .eq("id", assignmentId)
    .eq("organization_id", membership.businessId);

  if (error) return { ok: false as const, error: "Could not publish assignment." };
  revalidatePath("/dashboard/academic/assignments");
  revalidatePath(`/dashboard/academic/assignments/${assignmentId}`);
  return { ok: true as const };
}

export async function saveSubmissionDraftAction(input: {
  assignmentId: string;
  studentId: string;
  textContent: string;
  answers: Record<string, unknown>;
}) {
  const membership = await requireBusinessMembership();
  if (!z.uuid().safeParse(input.assignmentId).success || !z.uuid().safeParse(input.studentId).success) {
    return { ok: false as const, error: "Invalid submission request." };
  }

  const db = academicDb();
  // A student may have several attempts for one assignment. The editable
  // row (DRAFT, or RETURNED for correction) is the one autosave writes to;
  // a completed attempt is never edited — a new draft opens the next
  // attempt instead of rejecting the save.
  const { data: attemptRows } = await db
    .from("assignment_submissions")
    .select("id,status,attempt_number")
    .eq("assignment_id", input.assignmentId)
    .eq("student_id", input.studentId)
    .order("attempt_number", { ascending: false });
  const attempts = attemptRows ?? [];
  const existing = attempts.find((r) => ["DRAFT", "RETURNED"].includes(String(r.status))) ?? null;
  const maxAttempt = attempts.reduce((m, r) => Math.max(m, Number(r.attempt_number ?? 0)), 0);

  const now = new Date().toISOString();
  if (existing?.id) {
    await db
      .from("assignment_submissions")
      .update({
        text_content: input.textContent,
        answers_json: input.answers,
        last_autosaved_at: now,
        updated_at: now,
      })
      .eq("id", existing.id)
      .eq("organization_id", membership.businessId);
    return { ok: true as const, submissionId: String(existing.id), savedAt: now };
  }

  const ref = `SUB-${randomUUID().slice(0, 8).toUpperCase()}`;
  const { data: created, error } = await db
    .from("assignment_submissions")
    .insert({
      organization_id: membership.businessId,
      assignment_id: input.assignmentId,
      student_id: input.studentId,
      submission_reference: ref,
      request_id: randomUUID(),
      status: "DRAFT",
      attempt_number: maxAttempt + 1,
      text_content: input.textContent,
      answers_json: input.answers,
      last_autosaved_at: now,
    })
    .select("id")
    .single();

  if (error || !created?.id) return { ok: false as const, error: "Autosave failed." };
  return { ok: true as const, submissionId: String(created.id), savedAt: now };
}

export async function submitAssignmentAction(input: {
  assignmentId: string;
  studentId: string;
  requestId: string;
  textContent: string;
  answers: Record<string, unknown>;
  files?: Array<{ fileName: string; mimeType: string; sizeBytes: number; storagePath: string; pageOrder: number; isHandwritten: boolean }>;
}) {
  const membership = await requireBusinessMembership();
  if (!z.uuid().safeParse(input.assignmentId).success || !z.uuid().safeParse(input.studentId).success || !z.uuid().safeParse(input.requestId).success) {
    return { ok: false as const, error: "Invalid submission request." };
  }

  const db = academicDb();
  const { data: assignment } = await db
    .from("assignments")
    .select("id,course_id,status,due_at,closes_at,late_policy,marking_mode,release_marks_immediately,fee_category")
    .eq("id", input.assignmentId)
    .eq("organization_id", membership.businessId)
    .maybeSingle();

  if (!assignment || assignment.status !== "PUBLISHED") {
    return { ok: false as const, error: "This assignment is not accepting submissions." };
  }

  const now = new Date();
  const dueAt = assignment.due_at ? new Date(String(assignment.due_at)) : null;
  const closesAt = assignment.closes_at ? new Date(String(assignment.closes_at)) : null;
  if (closesAt && now > closesAt) {
    return { ok: false as const, error: "The closing deadline has passed." };
  }
  const isLate = Boolean(dueAt && now > dueAt);
  if (isLate && assignment.late_policy === "BLOCK") {
    return { ok: false as const, error: "Late submissions are not allowed for this assignment." };
  }

  // Idempotency check
  const { data: replay } = await db
    .from("assignment_submissions")
    .select("id,submission_reference,status,submitted_at")
    .eq("assignment_id", input.assignmentId)
    .eq("request_id", input.requestId)
    .maybeSingle();

  if (replay?.id && replay.status !== "DRAFT") {
    return {
      ok: true as const,
      submissionId: String(replay.id),
      reference: String(replay.submission_reference),
      submittedAt: String(replay.submitted_at),
      isLate,
    };
  }

  // Repeat submissions: a completed attempt no longer blocks the student.
  // The editable row (DRAFT, or RETURNED for correction) is submitted in
  // place; anything else opens a new attempt with the next attempt_number.
  const { data: attemptRows } = await db
    .from("assignment_submissions")
    .select("id,submission_reference,status,attempt_number")
    .eq("assignment_id", input.assignmentId)
    .eq("student_id", input.studentId)
    .order("attempt_number", { ascending: false });
  const attempts = attemptRows ?? [];
  const existingDraft = attempts.find((r) => ["DRAFT", "RETURNED"].includes(String(r.status))) ?? null;
  const maxAttempt = attempts.reduce((m, r) => Math.max(m, Number(r.attempt_number ?? 0)), 0);

  // Same free-allowance rule as the guest flow: a first submission of an
  // attempt consumes allowance and is blocked once it is exhausted. A
  // RETURNED correction resubmits an attempt that already consumed its
  // allowance, so it is neither re-checked nor re-charged.
  const isCorrection = existingDraft?.status === "RETURNED";
  let allowance: ReturnType<typeof evaluateStudentAllowance> | null = null;
  let allowanceRow: { free_used?: unknown; sponsored_credits?: unknown } | null = null;
  let paidRow: { id?: unknown } | null = null;
  if (!isCorrection) {
    const [allowanceRes, paidRes, config] = await Promise.all([
      db
        .from("student_submission_allowances")
        .select("free_used,sponsored_credits")
        .eq("organization_id", membership.businessId)
        .eq("student_id", input.studentId)
        .maybeSingle(),
      db
        .from("assignment_payments")
        .select("id,status")
        .eq("assignment_id", input.assignmentId)
        .eq("student_id", input.studentId)
        .eq("status", "PAID")
        .maybeSingle(),
      loadFeeConfig(membership.businessId),
    ]);
    allowanceRow = allowanceRes.data;
    paidRow = paidRes.data;
    allowance = evaluateStudentAllowance({
      freeUsed: Number(allowanceRes.data?.free_used ?? 0),
      sponsoredCredits: Number(allowanceRes.data?.sponsored_credits ?? 0),
      hasPaidCreditForAssignment: Boolean(paidRes.data?.id),
      feeCategory: String(assignment.fee_category ?? "STANDARD") as FeeCategory,
      config,
    });
    if (allowance.requiresPayment) {
      return {
        ok: false as const,
        error: "Free submission allowance exhausted. Complete payment before submitting.",
      };
    }
  }

  // Run objective auto-marking
  const { data: qRows } = await db
    .from("assignment_questions")
    .select("id,question_type,marks,negative_marks,partial_credit")
    .eq("assignment_id", input.assignmentId)
    .eq("organization_id", membership.businessId)
    .order("position", { ascending: true });

  const { data: keyRows } = await db
    .from("answer_keys")
    .select("question_id,accepted_answers,model_answer,expected_unit,numeric_tolerance,case_sensitive")
    .eq("assignment_id", input.assignmentId)
    .eq("organization_id", membership.businessId)
    .order("created_at", { ascending: true });

  const keyMap = new Map((keyRows ?? []).map((k) => [String(k.question_id), k]));
  const objectiveKeys: ObjectiveQuestionKey[] = (qRows ?? []).map((q) => {
    const k = keyMap.get(String(q.id));
    return {
      questionId: String(q.id),
      questionType: String(q.question_type) as ObjectiveQuestionKey["questionType"],
      marks: Number(q.marks ?? 0),
      negativeMarks: Number(q.negative_marks ?? 0),
      partialCredit: Boolean(q.partial_credit),
      acceptedAnswers: Array.isArray(k?.accepted_answers) ? k.accepted_answers.map(String) : [],
      modelAnswer: k?.model_answer ? String(k.model_answer) : null,
      expectedUnit: k?.expected_unit ? String(k.expected_unit) : null,
      numericTolerance: k?.numeric_tolerance != null ? Number(k.numeric_tolerance) : 0,
      caseSensitive: Boolean(k?.case_sensitive),
    };
  });

  const autoEval = gradeObjectiveSubmission(objectiveKeys, input.answers);
  const allObjective = !autoEval.hasSubjective && objectiveKeys.length > 0;
  const finalStatus = allObjective ? "AUTO_MARKED" : isLate ? "LATE" : "SUBMITTED";
  const releaseNow = allObjective && Boolean(assignment.release_marks_immediately);
  const submittedAt = now.toISOString();
  const ref = existingDraft?.submission_reference
    ? String(existingDraft.submission_reference)
    : `SUB-${randomUUID().slice(0, 8).toUpperCase()}`;

  let submissionId: string;
  if (existingDraft?.id) {
    submissionId = String(existingDraft.id);
    await db
      .from("assignment_submissions")
      .update({
        request_id: input.requestId,
        status: finalStatus,
        text_content: input.textContent,
        answers_json: input.answers,
        is_late: isLate,
        submitted_at: submittedAt,
        auto_score: autoEval.totalAutoScore,
        final_score: allObjective ? autoEval.totalAutoScore : null,
        grade_released: releaseNow,
        updated_at: submittedAt,
      })
      .eq("id", submissionId)
      .eq("organization_id", membership.businessId);
  } else {
    const { data: created, error } = await db
      .from("assignment_submissions")
      .insert({
        organization_id: membership.businessId,
        assignment_id: input.assignmentId,
        student_id: input.studentId,
        submission_reference: ref,
        request_id: input.requestId,
        status: finalStatus,
        attempt_number: maxAttempt + 1,
        text_content: input.textContent,
        answers_json: input.answers,
        is_late: isLate,
        submitted_at: submittedAt,
        auto_score: autoEval.totalAutoScore,
        final_score: allObjective ? autoEval.totalAutoScore : null,
        grade_released: releaseNow,
      })
      .select("id")
      .single();
    if (error || !created?.id) return { ok: false as const, error: "Could not persist submission." };
    submissionId = String(created.id);
  }

  // Persist per-question auto-marking outcomes
  for (const res of autoEval.results) {
    await db.from("grading_results").upsert(
      {
        organization_id: membership.businessId,
        submission_id: submissionId,
        question_id: res.questionId,
        awarded_marks: res.awardedMarks,
        max_marks: res.maxMarks,
        marking_source: res.markingSource,
        lecturer_comment: res.explanation,
        criteria_satisfied: res.criteriaSatisfied,
        criteria_missing: res.criteriaMissing,
        updated_at: submittedAt,
      },
      { onConflict: "submission_id,question_id" },
    );
  }

  // Persist immutable file references
  for (const f of input.files ?? []) {
    await db.from("submission_files").insert({
      organization_id: membership.businessId,
      submission_id: submissionId,
      file_name: f.fileName,
      mime_type: f.mimeType,
      size_bytes: f.sizeBytes,
      storage_path: f.storagePath,
      page_order: f.pageOrder,
      is_handwritten: f.isHandwritten,
      immutable_at: submittedAt,
    });
    if (f.mimeType === "application/pdf" || f.isHandwritten) {
      await db.from("document_processing_jobs").insert({
        organization_id: membership.businessId,
        submission_id: submissionId,
        status: "QUEUED",
      });
    }
  }

  // Run non-blocking AI risk heuristic assessment on text answer
  if (input.textContent.trim().length > 0) {
    const risk = assessAiWritingRisk(submissionId, input.textContent);
    await db.from("ai_risk_assessments").upsert(
      {
        organization_id: membership.businessId,
        assignment_id: input.assignmentId,
        submission_id: submissionId,
        risk_category: risk.riskCategory,
        indicators: risk.indicators,
        excerpts: risk.excerpts,
        method: risk.method,
        limitations_note: risk.limitationsNote,
      },
      { onConflict: "submission_id" },
    );
  }

  // Consume free allowance or sponsored credit ONLY after the submission
  // has persisted — identical accounting to the guest flow. Corrections
  // (allowance === null) were already charged on their first submission.
  if (allowance?.paymentSource === "FREE_ALLOWANCE") {
    await db.from("student_submission_allowances").upsert(
      {
        organization_id: membership.businessId,
        student_id: input.studentId,
        free_used: Number(allowanceRow?.free_used ?? 0) + 1,
        sponsored_credits: Number(allowanceRow?.sponsored_credits ?? 0),
        updated_at: submittedAt,
      },
      { onConflict: "organization_id,student_id" },
    );
  } else if (allowance?.paymentSource === "SPONSORED_CREDIT") {
    await db.from("student_submission_allowances").upsert(
      {
        organization_id: membership.businessId,
        student_id: input.studentId,
        free_used: Number(allowanceRow?.free_used ?? 0),
        sponsored_credits: Math.max(0, Number(allowanceRow?.sponsored_credits ?? 0) - 1),
        updated_at: submittedAt,
      },
      { onConflict: "organization_id,student_id" },
    );
  } else if (allowance?.paymentSource === "PAID_CREDIT" && paidRow?.id) {
    await db
      .from("assignment_payments")
      .update({ consumed_submission_id: submissionId })
      .eq("id", paidRow.id)
      .eq("organization_id", membership.businessId);
  }

  revalidatePath(`/dashboard/academic/student/${input.assignmentId}`);
  revalidatePath(`/dashboard/academic/assignments/${input.assignmentId}`);
  return { ok: true as const, submissionId, reference: ref, submittedAt, isLate };
}

export async function gradeSubmissionAction(input: {
  submissionId: string;
  assignmentId: string;
  score: number;
  remarks: string;
  releaseNow: boolean;
  returnForCorrection?: boolean;
}) {
  const membership = await requireBusinessMembership();
  if (!isStaffRole(membership.role)) return { ok: false as const, error: "Not authorized to grade." };
  const userId = await requireUserId();

  const db = academicDb();
  const { data: sub } = await db
    .from("assignment_submissions")
    .select("id,student_id,assignment_id,final_score,auto_score")
    .eq("id", input.submissionId)
    .eq("organization_id", membership.businessId)
    .maybeSingle();

  if (!sub) return { ok: false as const, error: "Submission not found." };

  const status = input.returnForCorrection ? "RETURNED" : "MARKED";
  const now = new Date().toISOString();
  await db
    .from("assignment_submissions")
    .update({
      final_score: input.score,
      lecturer_remarks: input.remarks,
      status,
      graded_by: userId,
      graded_at: now,
      grade_released: input.releaseNow,
      updated_at: now,
    })
    .eq("id", input.submissionId)
    .eq("organization_id", membership.businessId);

  const prevScore = sub.final_score != null ? Number(sub.final_score) : sub.auto_score != null ? Number(sub.auto_score) : null;
  const auditAction = input.returnForCorrection
    ? "RETURNED_FOR_RESUBMISSION"
    : input.releaseNow
      ? "GRADE_RELEASED"
      : prevScore != null && prevScore !== input.score
        ? "LECTURER_OVERRIDE"
        : "GRADE_APPROVED";
  try {
    await db.from("grading_audit_logs").insert({
      organization_id: membership.businessId,
      assignment_id: input.assignmentId,
      submission_id: input.submissionId,
      actor_id: userId,
      action_type: auditAction,
      previous_score: prevScore,
      new_score: input.score,
      notes: input.remarks || null,
    });
  } catch {
    // Non-blocking audit log insert
  }

  // Update gradebook entry
  const { data: assignment } = await db
    .from("assignments")
    .select("course_id,total_marks,category")
    .eq("id", input.assignmentId)
    .eq("organization_id", membership.businessId)
    .maybeSingle();

  if (assignment?.course_id) {
    const pct = Number(assignment.total_marks) > 0 ? (input.score / Number(assignment.total_marks)) * 100 : input.score;
    const letter = computeLetterGrade(pct, []);
    await db.from("gradebook_entries").upsert(
      {
        organization_id: membership.businessId,
        course_id: assignment.course_id,
        student_id: sub.student_id,
        ca_score: assignment.category === "EXAM" ? 0 : input.score,
        exam_score: assignment.category === "EXAM" ? input.score : 0,
        total_score: input.score,
        letter_grade: letter,
        lecturer_remarks: input.remarks,
        status: input.releaseNow ? "PUBLISHED" : "APPROVED",
        updated_by: userId,
        updated_at: now,
      },
      { onConflict: "course_id,student_id" },
    );
  }

  revalidatePath(`/dashboard/academic/assignments/${input.assignmentId}`);
  revalidatePath("/dashboard/academic/gradebook");
  return { ok: true as const };
}

export async function runSimilarityAnalysisAction(assignmentId: string) {
  const membership = await requireBusinessMembership();
  if (!isStaffRole(membership.role)) return { ok: false as const, error: "Not authorized." };

  const db = academicDb();
  const { data: subs } = await db
    .from("assignment_submissions")
    .select("id,student_id,text_content,submitted_at,status")
    .eq("assignment_id", assignmentId)
    .eq("organization_id", membership.businessId)
    .order("submitted_at", { ascending: true });

  const eligible = (subs ?? [])
    .filter((s) => s.status !== "DRAFT" && typeof s.text_content === "string" && s.text_content.trim().length > 20)
    .map((s) => ({
      submissionId: String(s.id),
      studentName: "Student",
      matricNumber: String(s.student_id).slice(0, 8),
      text: String(s.text_content),
      submittedAt: s.submitted_at ? String(s.submitted_at) : null,
    }));

  const matches = analyzeSubmissionSimilarity(eligible, 20);
  for (const m of matches) {
    await db.from("similarity_matches").insert({
      organization_id: membership.businessId,
      assignment_id: assignmentId,
      submission_a_id: m.submissionAId,
      submission_b_id: m.submissionBId,
      similarity_score: m.similarityScore,
      matching_passages: m.matchingPassages,
      explanation: m.explanation,
      review_status: "PENDING",
    });
  }

  revalidatePath("/dashboard/academic/integrity");
  return { ok: true as const, matchesFound: matches.length };
}

export async function reviewIntegrityMatchAction(input: {
  matchId: string;
  status: "DISMISSED" | "INVESTIGATING" | "ESCALATED" | "RESOLVED";
  note: string;
}) {
  const membership = await requireBusinessMembership();
  if (!isStaffRole(membership.role)) return { ok: false as const, error: "Not authorized." };
  const userId = await requireUserId();

  const db = academicDb();
  await db
    .from("similarity_matches")
    .update({
      review_status: input.status,
      review_note: input.note,
      reviewed_by: userId,
      reviewed_at: new Date().toISOString(),
    })
    .eq("id", input.matchId)
    .eq("organization_id", membership.businessId);

  revalidatePath("/dashboard/academic/integrity");
  return { ok: true as const };
}

export async function createQuestionBankItemAction(input: {
  title: string;
  prompt: string;
  subject: string;
  topic: string;
  difficulty: "EASY" | "MEDIUM" | "HARD";
  questionType: string;
  marks: number;
  explanation?: string;
}) {
  const membership = await requireBusinessMembership();
  if (!isStaffRole(membership.role)) return { ok: false as const, error: "Not authorized." };
  const userId = await requireUserId();

  const db = academicDb();
  const { error } = await db.from("question_bank_items").insert({
    organization_id: membership.businessId,
    created_by: userId,
    title: input.title,
    prompt: input.prompt,
    subject: input.subject || null,
    topic: input.topic || null,
    difficulty: input.difficulty,
    question_type: input.questionType,
    marks: input.marks,
    explanation: input.explanation || null,
  });

  if (error) return { ok: false as const, error: "Could not save question to bank." };
  revalidatePath("/dashboard/academic/question-bank");
  return { ok: true as const };
}

export async function updateAssignmentAction(input: unknown) {
  const membership = await requireBusinessMembership();
  if (!isStaffRole(membership.role)) {
    return { ok: false as const, error: "Not authorized to edit assignments." };
  }

  const parsed = updateAssignmentSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false as const,
      error: parsed.error.issues[0]?.message ?? "Invalid assignment update.",
      fieldErrors: zodFieldErrors(parsed.error),
    };
  }

  const v = parsed.data;
  const userId = await requireUserId();
  const db = academicDb();

  const { data: existing } = await db
    .from("assignments")
    .select("*")
    .eq("id", v.assignmentId)
    .eq("organization_id", membership.businessId)
    .maybeSingle();

  if (!existing || existing.deleted_at) {
    return { ok: false as const, error: "Assignment not found." };
  }

  const isPrivileged = ["owner", "admin", "manager"].includes(membership.role);
  if (!isPrivileged && existing.created_by && existing.created_by !== userId) {
    return { ok: false as const, error: "Only the assignment creator or an administrator can edit this assignment." };
  }

  if (v.courseId) {
    const userDb = await createUserSupabaseClient();
    const { data: course } = await userDb
      .from("courses")
      .select("id")
      .eq("id", v.courseId)
      .eq("organization_id", membership.businessId)
      .maybeSingle();
    if (!course) {
      return {
        ok: false as const,
        error: "Selected course was not found or access was denied.",
        fieldErrors: { courseId: "Selected course was not found or access was denied." },
      };
    }
  }

  const activeQuestions = v.questions.filter((q) => Boolean(q.prompt?.trim()));
  const hasStudentAttachment = v.attachments.some((a) => a.attachmentRole !== "LECTURER_ONLY");
  if ((existing.status === "PUBLISHED" || v.publishNow) && activeQuestions.length === 0 && !v.instructions?.trim() && !hasStudentAttachment) {
    return {
      ok: false as const,
      error: "Published assignments must include a document, instructions, or at least one question.",
      fieldErrors: { "questions.0.prompt": "Add a document, instructions, or at least one question." },
    };
  }

  const nowIso = new Date().toISOString();
  const existingQuestionsRes = await db
    .from("assignment_questions")
    .select("*")
    .eq("assignment_id", v.assignmentId)
    .order("position", { ascending: true });

  const existingVersionsRes = await db
    .from("assignment_versions")
    .select("version_number")
    .eq("assignment_id", v.assignmentId)
    .order("version_number", { ascending: false });

  const nextVersion = Number(existingVersionsRes.data?.[0]?.version_number ?? 0) + 1;
  await db.from("assignment_versions").insert({
    organization_id: membership.businessId,
    assignment_id: v.assignmentId,
    version_number: nextVersion,
    edited_by: userId,
    change_summary: v.changeSummary || `Updated assignment (v${nextVersion})`,
    snapshot: {
      assignment: existing,
      questions: existingQuestionsRes.data ?? [],
    },
  });

  const priorAudit = Array.isArray(existing.audit_history) ? existing.audit_history : [];
  const nextAudit = [
    ...priorAudit,
    {
      version: nextVersion,
      editedBy: userId,
      editedAt: nowIso,
      summary: v.changeSummary || "Updated assignment details",
      previousStatus: existing.status,
    },
  ];

  const nextStatus = v.publishNow && existing.status === "DRAFT" ? "PUBLISHED" : String(existing.status);
  const { error: updateErr } = await db
    .from("assignments")
    .update({
      course_id: v.courseId || null,
      manual_course_code: v.courseId ? null : v.manualCourseCode || null,
      manual_course_name: v.courseId ? null : v.manualCourseName || null,
      manual_department: v.courseId ? null : v.manualDepartment || null,
      manual_faculty: v.courseId ? null : v.manualFaculty || null,
      manual_level: v.courseId ? null : v.manualLevel || null,
      course_classification_status: v.courseId ? "CATALOG" : "MANUAL_UNVERIFIED",
      title: v.title,
      description: v.description || null,
      instructions: v.instructions || null,
      learning_objectives: v.learningObjectives || null,
      academic_session: v.academicSession || null,
      semester: v.semester || null,
      class_group: v.classGroup || null,
      target_audience: v.targetAudience,
      target_department: v.targetDepartment || null,
      target_level: v.targetLevel || null,
      target_class_session_id: v.targetClassSessionId || null,
      category: v.category,
      status: nextStatus,
      opens_at: v.opensAt || null,
      due_at: v.dueAt || null,
      closes_at: v.closesAt || null,
      published_at: nextStatus === "PUBLISHED" && !existing.published_at ? nowIso : existing.published_at,
      max_attempts: v.maxAttempts,
      late_policy: v.latePolicy,
      late_penalty_percent: v.latePenaltyPercent,
      allowed_formats: v.allowedFormats,
      max_upload_mb: v.maxUploadMb,
      submission_mode: v.submissionMode,
      allow_text_answer: v.allowTextAnswer,
      allow_file_upload: v.allowFileUpload,
      allow_photo_submission: v.allowPhotoSubmission,
      allow_edit_after_submit: v.allowEditAfterSubmit,
      allow_resubmission: v.allowResubmission,
      marking_mode: v.markingMode,
      subject_domain: v.subjectDomain,
      marking_instructions: v.markingInstructions || null,
      max_attachments: v.maxAttachments,
      total_marks: v.totalMarks,
      release_marks_immediately: v.releaseMarksImmediately,
      edited_by: userId,
      edited_at: nowIso,
      audit_history: nextAudit,
      updated_at: nowIso,
    })
    .eq("id", v.assignmentId)
    .eq("organization_id", membership.businessId);

  if (updateErr) {
    return { ok: false as const, error: "Could not update assignment." };
  }

  // Replace questions & answer keys cleanly without touching submissions/payments
  await db.from("answer_keys").delete().eq("assignment_id", v.assignmentId).eq("organization_id", membership.businessId);
  await db.from("assignment_questions").delete().eq("assignment_id", v.assignmentId).eq("organization_id", membership.businessId);

  for (let i = 0; i < activeQuestions.length; i += 1) {
    const q = activeQuestions[i];
    const { data: qRow } = await db
      .from("assignment_questions")
      .insert({
        organization_id: membership.businessId,
        assignment_id: v.assignmentId,
        position: i + 1,
        question_type: q.questionType,
        prompt: q.prompt.trim(),
        description: q.description || null,
        formula_latex: q.formulaLatex || null,
        options: q.options,
        marks: q.marks,
        negative_marks: q.negativeMarks,
        partial_credit: q.partialCredit,
      })
      .select("id")
      .single();

    if (qRow?.id) {
      await db.from("answer_keys").insert({
        organization_id: membership.businessId,
        assignment_id: v.assignmentId,
        question_id: qRow.id,
        accepted_answers: q.acceptedAnswers,
        model_answer: q.modelAnswer || null,
        expected_formula: q.expectedFormula || null,
        expected_unit: q.expectedUnit || null,
        numeric_tolerance: q.numericTolerance,
        case_sensitive: q.caseSensitive,
      });
    }
  }

  // Replace attachments cleanly
  await db.from("assignment_attachments").delete().eq("assignment_id", v.assignmentId).eq("organization_id", membership.businessId);
  if (v.attachments.length > 0) {
    await db.from("assignment_attachments").insert(
      v.attachments.map((att, idx) => ({
        organization_id: membership.businessId,
        assignment_id: v.assignmentId,
        file_name: att.fileName,
        display_title: att.displayTitle || att.fileName,
        description: att.description || null,
        mime_type: att.mimeType,
        size_bytes: att.sizeBytes,
        storage_path: att.storagePath,
        attachment_role: att.attachmentRole,
        sort_order: att.sortOrder || idx + 1,
        uploaded_by: userId,
      })),
    );
  }

  // Notify affected recipients if published and material fields changed
  const materialChange =
    existing.status === "PUBLISHED" &&
    v.notifyStudents &&
    (existing.due_at !== (v.dueAt || null) ||
      existing.title !== v.title ||
      existing.instructions !== (v.instructions || null));

  if (materialChange) {
    try {
      await db.from("workspace_notifications").insert({
        business_id: membership.businessId,
        type: "assignment_updated",
        title: `Assignment updated: ${v.title}`,
        message: v.changeSummary || "Assignment instructions or deadline were updated. Review before submitting.",
        href: `/dashboard/academic/student/${v.assignmentId}`,
      });
    } catch {
      // Non-blocking notification
    }
  }

  revalidatePath("/dashboard/academic");
  revalidatePath("/dashboard/academic/assignments");
  revalidatePath(`/dashboard/academic/assignments/${v.assignmentId}`);
  return { ok: true as const, assignmentId: v.assignmentId };
}

export async function archiveAssignmentAction(assignmentId: string) {
  const membership = await requireBusinessMembership();
  if (!isStaffRole(membership.role)) return { ok: false as const, error: "Not authorized." };
  const parsed = archiveAssignmentSchema.safeParse({ assignmentId });
  if (!parsed.success) return { ok: false as const, error: "Invalid assignment." };

  const userId = await requireUserId();
  const nowIso = new Date().toISOString();
  const db = academicDb();
  const { error } = await db
    .from("assignments")
    .update({
      status: "ARCHIVED",
      archived_at: nowIso,
      edited_by: userId,
      edited_at: nowIso,
      updated_at: nowIso,
    })
    .eq("id", parsed.data.assignmentId)
    .eq("organization_id", membership.businessId);

  if (error) return { ok: false as const, error: "Could not archive assignment." };
  revalidatePath("/dashboard/academic/assignments");
  revalidatePath(`/dashboard/academic/assignments/${parsed.data.assignmentId}`);
  return { ok: true as const };
}

export async function restoreAssignmentAction(assignmentId: string) {
  const membership = await requireBusinessMembership();
  if (!isStaffRole(membership.role)) return { ok: false as const, error: "Not authorized." };
  const parsed = archiveAssignmentSchema.safeParse({ assignmentId });
  if (!parsed.success) return { ok: false as const, error: "Invalid assignment." };

  const userId = await requireUserId();
  const nowIso = new Date().toISOString();
  const db = academicDb();
  const { data: existing } = await db
    .from("assignments")
    .select("published_at")
    .eq("id", parsed.data.assignmentId)
    .eq("organization_id", membership.businessId)
    .maybeSingle();

  if (!existing) return { ok: false as const, error: "Assignment not found." };
  const restoredStatus = existing.published_at ? "PUBLISHED" : "DRAFT";

  const { error } = await db
    .from("assignments")
    .update({
      status: restoredStatus,
      archived_at: null,
      deleted_at: null,
      edited_by: userId,
      edited_at: nowIso,
      updated_at: nowIso,
    })
    .eq("id", parsed.data.assignmentId)
    .eq("organization_id", membership.businessId);

  if (error) return { ok: false as const, error: "Could not restore assignment." };
  revalidatePath("/dashboard/academic/assignments");
  revalidatePath(`/dashboard/academic/assignments/${parsed.data.assignmentId}`);
  return { ok: true as const };
}

export async function deleteAssignmentAction(input: { assignmentId: string; confirmed: boolean }) {
  const membership = await requireBusinessMembership();
  if (!isStaffRole(membership.role)) return { ok: false as const, error: "Not authorized." };
  const parsed = deleteAssignmentSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false as const, error: parsed.error.issues[0]?.message ?? "Deletion confirmation required." };
  }

  const { assignmentId } = parsed.data;
  const userId = await requireUserId();
  const db = academicDb();

  const { data: existing } = await db
    .from("assignments")
    .select("id,created_by")
    .eq("id", assignmentId)
    .eq("organization_id", membership.businessId)
    .maybeSingle();

  if (!existing) return { ok: false as const, error: "Assignment not found." };
  const isPrivileged = ["owner", "admin", "manager"].includes(membership.role);
  if (!isPrivileged && existing.created_by && existing.created_by !== userId) {
    return { ok: false as const, error: "Only the assignment creator or an administrator can delete this assignment." };
  }

  // Check protected student submissions, payments, grades, and ledger records
  const [subsRes, paymentsRes] = await Promise.all([
    db.from("assignment_submissions").select("id", { count: "exact", head: true }).eq("assignment_id", assignmentId),
    db.from("assignment_payments").select("id", { count: "exact", head: true }).eq("assignment_id", assignmentId),
  ]);

  const hasProtectedRecords = (subsRes.count ?? 0) > 0 || (paymentsRes.count ?? 0) > 0;
  const nowIso = new Date().toISOString();

  // Always soft-delete / archive when submissions or payments exist to preserve financial & academic evidence
  const { error } = await db
    .from("assignments")
    .update({
      status: "ARCHIVED",
      archived_at: nowIso,
      deleted_at: nowIso,
      edited_by: userId,
      edited_at: nowIso,
      updated_at: nowIso,
    })
    .eq("id", assignmentId)
    .eq("organization_id", membership.businessId);

  if (error) return { ok: false as const, error: "Could not delete assignment." };
  revalidatePath("/dashboard/academic/assignments");
  return {
    ok: true as const,
    preservedEvidence: hasProtectedRecords,
    message: hasProtectedRecords
      ? "Assignment has existing student submissions or payment records. It was safely archived and hidden while preserving all academic and financial records."
      : "Assignment deleted safely.",
  };
}

export async function getAssignmentShareLinkAction(assignmentId: string) {
  const membership = await requireBusinessMembership();
  if (!isStaffRole(membership.role)) return { ok: false as const, error: "Not authorized." };
  if (!z.uuid().safeParse(assignmentId).success) return { ok: false as const, error: "Invalid assignment." };

  const db = academicDb();
  const { data: existing } = await db
    .from("assignments")
    .select("id,title,status,due_at")
    .eq("id", assignmentId)
    .eq("organization_id", membership.businessId)
    .maybeSingle();

  if (!existing) return { ok: false as const, error: "Assignment not found." };

  const defaultExpiry = Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 30;
  const dueExpiry = existing.due_at ? Math.floor(new Date(String(existing.due_at)).getTime() / 1000) + 60 * 60 * 24 * 7 : defaultExpiry;
  const exp = Math.max(defaultExpiry, dueExpiry);
  const token = signAssignmentGuestToken(membership.businessId, assignmentId, exp);

  return {
    ok: true as const,
    guestPath: `/submit/${encodeURIComponent(token)}`,
    studentPortalPath: `/dashboard/academic/student/${assignmentId}`,
    status: String(existing.status ?? "DRAFT"),
  };
}

export async function generateAssignmentQuestionsAction(input: {
  topic: string;
  courseCode?: string;
  difficulty: "EASY" | "MEDIUM" | "HARD";
  count: number;
  questionTypes: Array<
    "MCQ" | "TRUE_FALSE" | "SHORT_ANSWER" | "LONG_ANSWER" | "ESSAY" | "MATH"
  >;
  /**
   * When true, the server first gathers web research sources for the topic
   * (lib/ai/research) and grounds the generated questions in them. When
   * research is requested but unavailable, generation falls back to the
   * topic alone and researchNote says so plainly.
   */
  research?: boolean;
}) {
  const membership = await requireBusinessMembership();
  if (!isStaffRole(membership.role)) {
    return { ok: false as const, error: "Not authorized to generate questions." };
  }
  if (!input.topic?.trim()) {
    return { ok: false as const, error: "Enter a topic for question generation." };
  }

  let sources: ResearchSource[] = [];
  let researchNote: string | null = null;
  if (input.research) {
    const outcome = await gatherResearchSources(input.topic.trim());
    if (outcome.ok) {
      sources = outcome.sources;
      researchNote = `Questions were grounded in ${sources.length} web source(s) — review the sources below before approving.`;
    } else {
      researchNote =
        "Web research was unavailable — questions were generated from the topic alone.";
    }
  }

  const res = await generateQuestionsWithClaude({
    topic: input.topic.trim(),
    courseCode: input.courseCode?.trim(),
    difficulty: input.difficulty,
    count: Math.min(20, Math.max(1, Number(input.count || 5))),
    questionTypes: input.questionTypes.length > 0 ? input.questionTypes : ["SHORT_ANSWER"],
    sources,
  });

  if (!res.ok) {
    return { ok: false as const, error: res.error };
  }
  return {
    ok: true as const,
    questions: res.draft.questions,
    title: res.draft.title,
    markingInstructions: draftMarkingInstructions(res.draft),
    usage: res.usage,
    sources,
    researchNote,
  };
}

export async function suggestAiMarkingForSubmissionAction(input: {
  assignmentId: string;
  submissionId: string;
}) {
  const membership = await requireBusinessMembership();
  if (!isStaffRole(membership.role)) {
    return { ok: false as const, error: "Not authorized to run TuRnMaRk AI marking." };
  }
  if (!z.uuid().safeParse(input.assignmentId).success || !z.uuid().safeParse(input.submissionId).success) {
    return { ok: false as const, error: "Invalid assignment or submission ID." };
  }

  const userId = await requireUserId();
  const db = academicDb();
  const rawStorageDb = createJoinSupabaseClient();
  const [assignRes, subRes, qRes, keysRes, filesRes] = await Promise.all([
    db
      .from("assignments")
      .select("id,title,instructions,marking_instructions,subject_domain,total_marks,marking_mode")
      .eq("id", input.assignmentId)
      .eq("organization_id", membership.businessId)
      .maybeSingle(),
    db
      .from("assignment_submissions")
      .select("id,answers_json,text_content,auto_score")
      .eq("id", input.submissionId)
      .eq("organization_id", membership.businessId)
      .maybeSingle(),
    db
      .from("assignment_questions")
      .select("id,question_type,prompt,marks")
      .eq("assignment_id", input.assignmentId)
      .eq("organization_id", membership.businessId)
      .order("position", { ascending: true }),
    db
      .from("answer_keys")
      .select("question_id,model_answer,accepted_answers")
      .eq("assignment_id", input.assignmentId)
      .eq("organization_id", membership.businessId),
    db
      .from("submission_files")
      .select("id,file_name,mime_type,storage_path,question_id")
      .eq("submission_id", input.submissionId)
      .eq("organization_id", membership.businessId)
      .order("page_order", { ascending: true }),
  ]);

  if (!assignRes.data || !subRes.data) return { ok: false as const, error: "Submission not found." };

  const answers = (subRes.data.answers_json ?? {}) as Record<string, unknown>;
  const keyMap = new Map<string, Record<string, unknown>>(
    (keysRes.data ?? []).map((k) => [String(k.question_id), k]),
  );

  // Load readable submission attachments from private storage
  const loadedFiles: Array<{ fileName: string; mimeType: string; buffer: Buffer; docxText?: string }> = [];
  let hasUnsupportedFile = false;
  for (const f of (filesRes.data ?? []).slice(0, 6)) {
    const mime = String(f.mime_type ?? "").toLowerCase();
    const fileName = String(f.file_name ?? "submission-file");
    const isAiReadable =
      mime === "application/pdf" ||
      mime === "image/jpeg" ||
      mime === "image/png" ||
      mime === "image/webp" ||
      mime === "image/gif" ||
      mime.startsWith("text/") ||
      mime.includes("wordprocessingml") ||
      fileName.toLowerCase().endsWith(".docx");

    if (!isAiReadable) {
      hasUnsupportedFile = true;
      await db
        .from("submission_files")
        .update({ processing_status: "UNSUPPORTED" })
        .eq("id", String(f.id))
        .eq("organization_id", membership.businessId);
      continue;
    }

    const stored = await readPrivateImage(rawStorageDb, String(f.storage_path), "full");
    if (!stored) {
      hasUnsupportedFile = true;
      await db
        .from("submission_files")
        .update({ processing_status: "UNREADABLE" })
        .eq("id", String(f.id))
        .eq("organization_id", membership.businessId);
      continue;
    }

    const buf = Buffer.from(stored.body);
    let docxText: string | undefined;
    if (mime.includes("wordprocessingml") || fileName.toLowerCase().endsWith(".docx")) {
      docxText = (await extractTextFromDocxBuffer(buf)) ?? "";
    }
    loadedFiles.push({ fileName, mimeType: mime, buffer: buf, docxText });
    await db
      .from("submission_files")
      .update({ processing_status: "PROCESSED" })
      .eq("id", String(f.id))
      .eq("organization_id", membership.businessId);
  }

  const extraDocxText = loadedFiles
    .map((f) => (f.docxText ? `\n[${f.fileName}]:\n${f.docxText}` : ""))
    .filter(Boolean)
    .join("\n");

  const suggestions: Array<{
    questionId: string;
    suggestedMarks: number;
    maxMarks: number;
    confidence: "HIGH" | "MEDIUM" | "LOW";
    explanation: string;
    criteriaSatisfied: string[];
    criteriaMissing: string[];
    requiresLecturerReview: boolean;
  }> = [];

  const questionsList = qRes.data ?? [];
  const totalMaxMarks = Math.max(1, Number(assignRes.data.total_marks ?? 100));

  if (questionsList.length === 0) {
    // Document-based assignment without structured questions: assess overall submission
    const combinedResponse = [String(subRes.data.text_content ?? ""), extraDocxText].filter(Boolean).join("\n");
    const evalRes = await evaluateSubjectiveAnswerWithClaude({
      questionPrompt: String(assignRes.data.title ?? "Assignment Submission"),
      assignmentInstructions: assignRes.data.instructions ? String(assignRes.data.instructions) : null,
      markingInstructions: assignRes.data.marking_instructions ? String(assignRes.data.marking_instructions) : null,
      subjectDomain: assignRes.data.subject_domain ? String(assignRes.data.subject_domain) : "GENERAL",
      maxMarks: totalMaxMarks,
      studentResponse: combinedResponse,
      attachments: loadedFiles.filter((f) => !f.docxText),
    });
    if (!evalRes.ok) return { ok: false as const, error: evalRes.error };

    const boundedTotal = Math.min(totalMaxMarks, Math.max(0, evalRes.suggestedMarks));
    const needsReview = hasUnsupportedFile || evalRes.requiresLecturerReview || evalRes.confidence === "LOW";
    await db
      .from("assignment_submissions")
      .update({
        auto_score: boundedTotal,
        status: needsReview || assignRes.data.marking_mode !== "AUTO_OBJECTIVE" ? "UNDER_REVIEW" : "AUTO_MARKED",
        updated_at: new Date().toISOString(),
      })
      .eq("id", input.submissionId)
      .eq("organization_id", membership.businessId);

    try {
      await db.from("grading_audit_logs").insert({
        organization_id: membership.businessId,
        assignment_id: input.assignmentId,
        submission_id: input.submissionId,
        actor_id: userId,
        action_type: "AI_MARKED",
        previous_score: subRes.data.auto_score != null ? Number(subRes.data.auto_score) : null,
        new_score: boundedTotal,
        notes: evalRes.explanation,
      });
    } catch {}

    revalidatePath(`/dashboard/academic/assignments/${input.assignmentId}`);
    return {
      ok: true as const,
      totalSuggested: boundedTotal,
      requiresLecturerReview: needsReview,
      suggestions: [
        {
          questionId: "overall",
          suggestedMarks: boundedTotal,
          maxMarks: totalMaxMarks,
          confidence: evalRes.confidence,
          explanation: hasUnsupportedFile
            ? `${evalRes.explanation} (Note: Some attached technical/binary files require manual lecturer inspection.)`
            : evalRes.explanation,
          criteriaSatisfied: evalRes.criteriaSatisfied,
          criteriaMissing: evalRes.criteriaMissing,
          requiresLecturerReview: needsReview,
        },
      ],
    };
  }

  for (const q of questionsList) {
    const qId = String(q.id);
    const qMax = Math.max(0, Number(q.marks ?? 10));
    const key = keyMap.get(qId);
    const responseRaw = answers[qId] ?? subRes.data.text_content ?? "";
    const responseStr = [typeof responseRaw === "string" ? responseRaw : JSON.stringify(responseRaw), extraDocxText]
      .filter(Boolean)
      .join("\n");

    const evalRes = await evaluateSubjectiveAnswerWithClaude({
      questionPrompt: String(q.prompt ?? ""),
      assignmentInstructions: assignRes.data.instructions ? String(assignRes.data.instructions) : null,
      markingInstructions: assignRes.data.marking_instructions ? String(assignRes.data.marking_instructions) : null,
      subjectDomain: assignRes.data.subject_domain ? String(assignRes.data.subject_domain) : "GENERAL",
      maxMarks: qMax,
      modelAnswer: key?.model_answer ? String(key.model_answer) : null,
      rubricCriteria: Array.isArray(key?.accepted_answers) ? key.accepted_answers.map(String) : [],
      studentResponse: responseStr,
      attachments: loadedFiles.filter((f) => !f.docxText),
    });

    if (!evalRes.ok) {
      return { ok: false as const, error: evalRes.error };
    }

    const boundedMarks = Math.min(qMax, Math.max(0, evalRes.suggestedMarks));
    const needsReview = hasUnsupportedFile || evalRes.requiresLecturerReview;

    await db.from("grading_results").upsert(
      {
        organization_id: membership.businessId,
        submission_id: input.submissionId,
        question_id: qId,
        awarded_marks: boundedMarks,
        max_marks: qMax,
        marking_source: "AI_SUGGESTED",
        ai_suggested_marks: boundedMarks,
        ai_explanation: evalRes.explanation,
        ai_confidence: evalRes.confidence,
        criteria_satisfied: evalRes.criteriaSatisfied,
        criteria_missing: evalRes.criteriaMissing,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "submission_id,question_id" },
    );

    suggestions.push({
      questionId: qId,
      suggestedMarks: boundedMarks,
      maxMarks: qMax,
      confidence: evalRes.confidence,
      explanation: evalRes.explanation,
      criteriaSatisfied: evalRes.criteriaSatisfied,
      criteriaMissing: evalRes.criteriaMissing,
      requiresLecturerReview: needsReview,
    });
  }

  // Application calculates validated total from question-level marks
  const rawSum = suggestions.reduce((sum, s) => sum + s.suggestedMarks, 0);
  const validatedTotal = Math.min(totalMaxMarks, Math.round(rawSum * 100) / 100);
  const anyReviewRequired = hasUnsupportedFile || suggestions.some((s) => s.requiresLecturerReview || s.confidence === "LOW");

  await db
    .from("assignment_submissions")
    .update({
      auto_score: validatedTotal,
      status: anyReviewRequired || assignRes.data.marking_mode !== "AUTO_OBJECTIVE" ? "UNDER_REVIEW" : "AUTO_MARKED",
      updated_at: new Date().toISOString(),
    })
    .eq("id", input.submissionId)
    .eq("organization_id", membership.businessId);

  try {
    await db.from("grading_audit_logs").insert({
      organization_id: membership.businessId,
      assignment_id: input.assignmentId,
      submission_id: input.submissionId,
      actor_id: userId,
      action_type: "AI_MARKED",
      previous_score: subRes.data.auto_score != null ? Number(subRes.data.auto_score) : null,
      new_score: validatedTotal,
      notes: `TuRnMaRk AI evaluated ${suggestions.length} question(s).`,
    });
  } catch {}

  revalidatePath(`/dashboard/academic/assignments/${input.assignmentId}`);
  return {
    ok: true as const,
    totalSuggested: validatedTotal,
    requiresLecturerReview: anyReviewRequired,
    suggestions,
  };
}
