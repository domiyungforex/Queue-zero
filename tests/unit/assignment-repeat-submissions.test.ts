import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ORG_ID = "b0000000-0000-4000-8000-000000000001";
const ASSIGNMENT_ID = "a1000000-0000-4000-8000-000000000010";
const STUDENT_ID = "51000000-0000-4000-8000-000000000001";
const SECRET = "test-assignment-signing-secret-32-chars";

type Row = Record<string, unknown>;

interface TableCfg {
  /** maybeSingle() result; a function is re-evaluated per call (sequencing). */
  singleData?: unknown | (() => unknown);
  /** Result for order()-terminated / directly awaited selects. */
  listData?: unknown;
  /** Result for .single() after insert(). */
  insertResult?: { data: unknown; error: unknown };
}

const state = vi.hoisted(() => ({
  tables: {} as Record<string, TableCfg>,
  inserts: [] as Array<{ table: string; row: Row }>,
  upserts: [] as Array<{ table: string; row: Row }>,
  updates: [] as Array<{ table: string; row: Row }>,
}));

function chain(table: string) {
  const cfg = () => state.tables[table] ?? {};
  const c: Record<string, unknown> = {
    select: () => c,
    eq: () => c,
    ilike: () => c,
    order: async () => ({ data: cfg().listData ?? null, error: null }),
    maybeSingle: async () => {
      const sd = cfg().singleData;
      return { data: (typeof sd === "function" ? (sd as () => unknown)() : sd) ?? null, error: null };
    },
    single: async () => cfg().insertResult ?? { data: null, error: null },
    insert: (row: Row) => {
      state.inserts.push({ table, row });
      return c;
    },
    upsert: (row: Row) => {
      state.upserts.push({ table, row });
      return c;
    },
    update: (row: Row) => {
      state.updates.push({ table, row });
      return c;
    },
    then: (res: (v: unknown) => void, rej: (e: unknown) => void) =>
      Promise.resolve({ data: cfg().listData ?? null, error: null }).then(res, rej),
  };
  return c;
}

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/business/membership", () => ({
  requireBusinessMembership: async () => ({ businessId: ORG_ID, role: "student" }),
}));
vi.mock("@/lib/auth/server", () => ({ requireUserId: async () => "user_test_student" }));
vi.mock("@/lib/db/join-server", () => ({
  createJoinSupabaseClient: () => ({ from: (table: string) => chain(table) }),
}));
vi.mock("@/lib/db/server", () => ({
  createUserSupabaseClient: async () => ({ from: (table: string) => chain(table) }),
}));
vi.mock("@/lib/ai/anthropic", () => ({
  evaluateSubjectiveAnswerWithClaude: async () => ({ ok: false }),
  generateQuestionsWithClaude: async () => ({ ok: false }),
}));
vi.mock("@/lib/storage/store-image", () => ({ readPrivateImage: async () => null }));
vi.mock("@/lib/academic/ingestion", () => ({ extractTextFromDocxBuffer: async () => null }));

import { signAssignmentGuestToken } from "@/lib/academic/distribution";
import { submitGuestAssignmentAction } from "@/lib/academic/guest-actions";
import { submitAssignmentAction } from "@/lib/academic/actions";

function freshToken() {
  return signAssignmentGuestToken(ORG_ID, ASSIGNMENT_ID, Math.floor(Date.now() / 1000) + 3600);
}

const ASSIGNMENT_ROW = {
  id: ASSIGNMENT_ID,
  course_id: "3d0709a6-fcc0-401a-a8a3-a76bd4890406",
  status: "PUBLISHED",
  due_at: null,
  closes_at: null,
  late_policy: "ALLOW_WITH_FLAG",
  marking_mode: "HYBRID",
  fee_category: "STANDARD",
  release_marks_immediately: false,
};

function baseTables(freeUsed: number) {
  state.tables = {
    assignments: { singleData: ASSIGNMENT_ROW },
    assignment_questions: { listData: [] },
    answer_keys: { listData: [] },
    submission_fee_configs: { singleData: null }, // defaults: 5 free submissions
    student_submission_allowances: { singleData: { free_used: freeUsed, sponsored_credits: 0 } },
    assignment_payments: { singleData: null },
    assignment_submissions: {
      singleData: null, // no idempotent replay
      listData: [],
      insertResult: { data: { id: "5ub00000-0000-4000-8000-000000000099" }, error: null },
    },
  };
  state.inserts = [];
  state.upserts = [];
  state.updates = [];
}

beforeEach(() => {
  vi.stubEnv("ATTENDANCE_QR_SECRET", SECRET);
  baseTables(0);
});

afterEach(() => vi.unstubAllEnvs());

function submissionInserts() {
  return state.inserts.filter((i) => i.table === "assignment_submissions");
}

describe("guest flow — repeat submissions while free allowance remains", () => {
  it("first submission is attempt 1 and consumes one free submission", async () => {
    const res = await submitGuestAssignmentAction({
      token: freshToken(),
      studentId: STUDENT_ID,
      requestId: crypto.randomUUID(),
      textContent: "My answer",
      answers: {},
      files: [],
    });
    expect(res.ok).toBe(true);
    expect(submissionInserts()).toHaveLength(1);
    expect(submissionInserts()[0].row.attempt_number).toBe(1);
    const consume = state.upserts.find((u) => u.table === "student_submission_allowances");
    expect(consume?.row.free_used).toBe(1);
  });

  it("second submission to the same assignment succeeds as attempt 2", async () => {
    baseTables(1); // one free submission already used, four remain
    state.tables.assignment_submissions.listData = [{ attempt_number: 1 }];

    const res = await submitGuestAssignmentAction({
      token: freshToken(),
      studentId: STUDENT_ID,
      requestId: crypto.randomUUID(),
      textContent: "Second try",
      answers: {},
      files: [],
    });
    expect(res.ok).toBe(true);
    expect(submissionInserts()).toHaveLength(1);
    expect(submissionInserts()[0].row.attempt_number).toBe(2);
    const consume = state.upserts.find((u) => u.table === "student_submission_allowances");
    expect(consume?.row.free_used).toBe(2);
  });

  it("blocks with the allowance message (not a duplicate message) once the allowance is exhausted", async () => {
    baseTables(5); // default limit is 5 — nothing left
    state.tables.assignment_submissions.listData = [{ attempt_number: 1 }];

    const res = await submitGuestAssignmentAction({
      token: freshToken(),
      studentId: STUDENT_ID,
      requestId: crypto.randomUUID(),
      textContent: "One too many",
      answers: {},
      files: [],
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toBe("Free submission allowance exhausted. Complete payment before submitting.");
      expect(res.error).not.toMatch(/duplicate/i);
    }
    expect(submissionInserts()).toHaveLength(0);
  });

  it("a genuine persistence failure reports a save error, not a duplicate", async () => {
    state.tables.assignment_submissions.insertResult = {
      data: null,
      error: { code: "XX000", message: "internal error" },
    };
    const res = await submitGuestAssignmentAction({
      token: freshToken(),
      studentId: STUDENT_ID,
      requestId: crypto.randomUUID(),
      textContent: "Answer",
      answers: {},
      files: [],
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toBe("Could not save your submission. Please try again.");
      expect(res.error).not.toMatch(/duplicate/i);
    }
  });

  it("a double-click race on the same request returns the landed submission's receipt", async () => {
    let singleCalls = 0;
    state.tables.assignment_submissions.singleData = () => {
      singleCalls += 1;
      // First call is the pre-insert replay check (miss); the post-error
      // re-check finds the row the racing submit inserted.
      return singleCalls === 1
        ? null
        : {
            id: "5ub00000-0000-4000-8000-000000000077",
            submission_reference: "SUB-RACE0001",
            submitted_at: "2026-11-29T00:00:00.000Z",
            is_late: false,
          };
    };
    state.tables.assignment_submissions.insertResult = {
      data: null,
      error: { code: "23505", message: "duplicate key value violates unique constraint" },
    };
    const res = await submitGuestAssignmentAction({
      token: freshToken(),
      studentId: STUDENT_ID,
      requestId: crypto.randomUUID(),
      textContent: "Answer",
      answers: {},
      files: [],
    });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.reference).toBe("SUB-RACE0001");
  });
});

describe("student portal flow — repeat submissions", () => {
  function portalInput() {
    return {
      assignmentId: ASSIGNMENT_ID,
      studentId: STUDENT_ID,
      requestId: crypto.randomUUID(),
      textContent: "",
      answers: {},
      files: [],
    };
  }

  it("first submission inserts attempt 1 and consumes allowance", async () => {
    const res = await submitAssignmentAction(portalInput());
    expect(res.ok).toBe(true);
    expect(submissionInserts()).toHaveLength(1);
    expect(submissionInserts()[0].row.attempt_number).toBe(1);
    const consume = state.upserts.find((u) => u.table === "student_submission_allowances");
    expect(consume?.row.free_used).toBe(1);
  });

  it("a completed attempt no longer blocks: the next submission is attempt 2", async () => {
    baseTables(1);
    state.tables.assignment_submissions.listData = [
      { id: "attempt-1", submission_reference: "SUB-FIRST001", status: "SUBMITTED", attempt_number: 1 },
    ];
    const res = await submitAssignmentAction(portalInput());
    expect(res.ok).toBe(true);
    expect(submissionInserts()).toHaveLength(1);
    expect(submissionInserts()[0].row.attempt_number).toBe(2);
    if (res.ok) expect(res.reference).not.toBe("SUB-FIRST001");
  });

  it("blocks with the allowance message once the allowance is exhausted", async () => {
    baseTables(5);
    state.tables.assignment_submissions.listData = [
      { id: "attempt-1", submission_reference: "SUB-FIRST001", status: "SUBMITTED", attempt_number: 1 },
    ];
    const res = await submitAssignmentAction(portalInput());
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toBe("Free submission allowance exhausted. Complete payment before submitting.");
    }
    expect(submissionInserts()).toHaveLength(0);
  });

  it("resubmitting a RETURNED attempt updates it in place and does not consume allowance again", async () => {
    baseTables(5); // allowance exhausted — a correction must still go through
    state.tables.assignment_submissions.listData = [
      { id: "attempt-1", submission_reference: "SUB-FIRST001", status: "RETURNED", attempt_number: 1 },
    ];
    const res = await submitAssignmentAction(portalInput());
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.submissionId).toBe("attempt-1");
      expect(res.reference).toBe("SUB-FIRST001");
    }
    expect(submissionInserts()).toHaveLength(0);
    expect(state.upserts.filter((u) => u.table === "student_submission_allowances")).toHaveLength(0);
  });
});
