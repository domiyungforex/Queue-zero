import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  assertQueueInScope,
  dateStringInTimezone,
  formatWaitDuration,
  parseOperatorMessageHeuristically,
  resolveOperatorQueue,
  sectorVocabulary,
  type OperatorQueue,
  type ParsedOperatorQuery,
} from "@/lib/operations/assistant";
import {
  answerBookingsToday,
  answerLongestWaiting,
  answerServedToday,
  answerWaitingNow,
} from "@/lib/operations/assistant-queries";
import type { OperationsDb, OperatorScope } from "@/lib/operations/assistant-data";

const generalQueue: OperatorQueue = {
  id: "queue-general",
  name: "General",
  serviceName: "General",
  status: "open",
  locationName: "Main Branch",
};
const cardsQueue: OperatorQueue = {
  id: "queue-cards",
  name: "Cards Desk",
  serviceName: "Cards",
  status: "paused",
  locationName: "Main Branch",
};
const operatorQueues = [generalQueue, cardsQueue];

function parsed(partial: Partial<ParsedOperatorQuery>): ParsedOperatorQuery {
  return { intent: "waiting_now", queueName: null, period: null, ...partial };
}

describe("sectorVocabulary — field-aware wording from the workspace's own type", () => {
  it("maps each organisation type to its people word", () => {
    expect(sectorVocabulary({ organizationType: "HOSPITAL_CLINIC" }).plural).toBe("patients");
    expect(sectorVocabulary({ organizationType: "BANK_FINANCIAL" }).plural).toBe("customers");
    expect(sectorVocabulary({ organizationType: "UNIVERSITY_SCHOOL" }).plural).toBe("students");
    expect(sectorVocabulary({ organizationType: "GOVERNMENT_OFFICE" }).plural).toBe("visitors");
    expect(sectorVocabulary({ organizationType: "SALON_BARBERSHOP" }).plural).toBe("clients");
  });

  it("falls back to the free-text industry, then to customers", () => {
    expect(sectorVocabulary({ organizationType: null, industry: "General Hospital" }).singular).toBe("patient");
    expect(sectorVocabulary({ organizationType: null, industry: "Primary school" }).singular).toBe("student");
    expect(sectorVocabulary({ organizationType: null, industry: null }).plural).toBe("customers");
    expect(sectorVocabulary({ organizationType: "COMPANY_OTHER", industry: "Logistics" }).plural).toBe("customers");
  });
});

describe("parseOperatorMessageHeuristically — every intent family", () => {
  it("classifies waiting-now questions", () => {
    expect(parseOperatorMessageHeuristically("How many patients are waiting right now?").intent).toBe("waiting_now");
    expect(parseOperatorMessageHeuristically("How many are in the queue?").intent).toBe("waiting_now");
  });

  it("classifies longest-waiting questions", () => {
    expect(parseOperatorMessageHeuristically("Who has waited the longest?").intent).toBe("longest_waiting");
    expect(parseOperatorMessageHeuristically("Who has been waiting the longest in General?").intent).toBe("longest_waiting");
  });

  it("classifies served and no-show questions", () => {
    expect(parseOperatorMessageHeuristically("How many did we serve today?").intent).toBe("served_today");
    expect(parseOperatorMessageHeuristically("How many no-shows today?").intent).toBe("served_today");
  });

  it("classifies average wait with its period", () => {
    const week = parseOperatorMessageHeuristically("What is the average wait this week?");
    expect(week.intent).toBe("average_wait");
    expect(week.period).toBe("week");
    const today = parseOperatorMessageHeuristically("What is the average wait today?");
    expect(today.intent).toBe("average_wait");
    expect(today.period).toBe("today");
  });

  it("classifies busiest-period questions", () => {
    expect(parseOperatorMessageHeuristically("When are we busiest this week?").intent).toBe("busiest_periods");
    expect(parseOperatorMessageHeuristically("What is our peak hour?").intent).toBe("busiest_periods");
  });

  it("classifies bookings questions", () => {
    expect(parseOperatorMessageHeuristically("Show today's bookings").intent).toBe("bookings_today");
    expect(parseOperatorMessageHeuristically("Which appointments do we have today?").intent).toBe("bookings_today");
  });

  it("classifies queue-status questions", () => {
    expect(parseOperatorMessageHeuristically("Is the General queue open?").intent).toBe("queue_status");
    expect(parseOperatorMessageHeuristically("What is the status of the queue?").intent).toBe("queue_status");
  });

  it("leaves unrelated messages unknown", () => {
    expect(parseOperatorMessageHeuristically("What is the capital of France?").intent).toBe("unknown");
  });
});

describe("resolveOperatorQueue — scoping", () => {
  it("refuses a queue outside the workspace, even when named explicitly", () => {
    const res = resolveOperatorQueue({
      parsed: parsed({ intent: "queue_status", queueName: "Airport Desk" }),
      message: "Is the Airport Desk queue open?",
      queues: operatorQueues,
    });
    expect(res.status).toBe("forbidden");
    if (res.status === "forbidden") expect(res.queueName).toBe("Airport Desk");
  });

  it("resolves a queue named in the message text", () => {
    const res = resolveOperatorQueue({
      parsed: parsed({ intent: "longest_waiting" }),
      message: "Who has waited the longest in Cards Desk?",
      queues: operatorQueues,
    });
    expect(res.status).toBe("resolved");
    if (res.status === "resolved") expect(res.queue.id).toBe("queue-cards");
  });

  it("falls back to the current queue context", () => {
    const res = resolveOperatorQueue({
      parsed: parsed({ intent: "queue_status" }),
      message: "Is it open?",
      queues: operatorQueues,
      currentQueueId: "queue-general",
    });
    expect(res.status).toBe("resolved");
    if (res.status === "resolved") expect(res.queue.id).toBe("queue-general");
  });

  it("never resolves via a context id from another workspace", () => {
    const res = resolveOperatorQueue({
      parsed: parsed({ intent: "queue_status" }),
      message: "Is it open?",
      queues: operatorQueues,
      currentQueueId: "queue-from-another-workspace",
    });
    expect(res.status).toBe("clarify");
  });

  it("resolves automatically when the workspace has exactly one queue", () => {
    const res = resolveOperatorQueue({
      parsed: parsed({ intent: "longest_waiting" }),
      message: "Who has waited the longest?",
      queues: [generalQueue],
    });
    expect(res.status).toBe("resolved");
  });

  it("asks a clarifying question listing the workspace's queues when a queue-scoped intent is ambiguous", () => {
    const res = resolveOperatorQueue({
      parsed: parsed({ intent: "queue_status" }),
      message: "Is the queue open?",
      queues: operatorQueues,
    });
    expect(res.status).toBe("clarify");
    if (res.status === "clarify") {
      expect(res.message).toContain("General");
      expect(res.message).toContain("Cards Desk");
    }
  });

  it("answers workspace-wide intents across all queues without clarifying", () => {
    const res = resolveOperatorQueue({
      parsed: parsed({ intent: "waiting_now" }),
      message: "How many are waiting?",
      queues: operatorQueues,
    });
    expect(res.status).toBe("all");
  });

  it("assertQueueInScope throws for foreign queues and passes for own queues", () => {
    expect(() => assertQueueInScope("queue-foreign", operatorQueues)).toThrow();
    expect(assertQueueInScope("queue-general", operatorQueues).name).toBe("General");
  });
});

/** Minimal in-memory OperationsDb that actually applies the filters. */
type Row = Record<string, unknown>;

class FakeQuery {
  private filters: Array<(row: Row) => boolean> = [];
  private orderSpec: { col: string; ascending: boolean } | null = null;
  private limitCount: number | null = null;

  constructor(private readonly rows: Row[]) {}

  eq(col: string, val: unknown) {
    this.filters.push((r) => r[col] === val);
    return this;
  }
  neq(col: string, val: unknown) {
    this.filters.push((r) => r[col] !== val);
    return this;
  }
  is(col: string, val: unknown) {
    this.filters.push((r) => r[col] === val);
    return this;
  }
  in(col: string, vals: unknown[]) {
    this.filters.push((r) => vals.includes(r[col]));
    return this;
  }
  gte(col: string, val: unknown) {
    this.filters.push((r) => String(r[col]) >= String(val));
    return this;
  }
  lt(col: string, val: unknown) {
    this.filters.push((r) => String(r[col]) < String(val));
    return this;
  }
  order(col: string, opts?: { ascending: boolean }) {
    this.orderSpec = { col, ascending: opts?.ascending ?? true };
    return this;
  }
  limit(count: number) {
    this.limitCount = count;
    return this;
  }
  then(resolve: (value: { data: Row[]; error: null }) => void) {
    let out = this.rows.filter((r) => this.filters.every((f) => f(r)));
    if (this.orderSpec) {
      const { col, ascending } = this.orderSpec;
      out = [...out].sort((a, b) => {
        const cmp = String(a[col]) < String(b[col]) ? -1 : String(a[col]) > String(b[col]) ? 1 : 0;
        return ascending ? cmp : -cmp;
      });
    }
    if (this.limitCount !== null) out = out.slice(0, this.limitCount);
    resolve({ data: out, error: null });
  }
}

function fakeDb(tables: Record<string, Row[]>): OperationsDb {
  return {
    from: (table: string) => ({
      select: () => new FakeQuery(tables[table] ?? []) as never,
    }),
  } as unknown as OperationsDb;
}

const scope: OperatorScope = {
  organizationId: "org-own",
  userId: "user-1",
  role: "staff",
  businessName: "Test Bank",
  timeZone: "Africa/Lagos",
  vocabulary: { singular: "customer", plural: "customers" },
  queues: [generalQueue],
};

const today = dateStringInTimezone(new Date(), "Africa/Lagos");

function ticket(partial: Partial<Row>): Row {
  return {
    queue_id: "queue-general",
    status: "waiting",
    display_number: "A001",
    joined_at: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
    called_at: null,
    service_date: today,
    ...partial,
  };
}

describe("operator executors — workspace scoping", () => {
  it("waiting_now counts only the operator's own queues, never another workspace's", async () => {
    const db = fakeDb({
      tickets: [
        ticket({ status: "waiting" }),
        ticket({ status: "waiting", display_number: "A002" }),
        ticket({ status: "serving", display_number: "A003" }),
        // Another workspace's queue: must never appear.
        ticket({ queue_id: "queue-foreign", status: "waiting", display_number: "Z999" }),
        ticket({ queue_id: "queue-foreign", status: "waiting", display_number: "Z998" }),
      ],
    });
    const answer = await answerWaitingNow(db, scope, null);
    expect(answer.kind).toBe("message");
    if (answer.kind === "message") {
      expect(answer.text).toContain("2 customers waiting");
      expect(answer.text).not.toContain("Z999");
    }
  });

  it("served_today counts only today's tickets in scope", async () => {
    const db = fakeDb({
      tickets: [
        ticket({ status: "completed" }),
        ticket({ status: "completed", display_number: "A002" }),
        ticket({ status: "no_show", display_number: "A003" }),
        ticket({ status: "completed", display_number: "A004", service_date: "2020-01-01" }),
        ticket({ queue_id: "queue-foreign", status: "completed", display_number: "Z999" }),
      ],
    });
    const answer = await answerServedToday(db, scope, null, new Date());
    expect(answer.kind).toBe("message");
    if (answer.kind === "message") {
      expect(answer.text).toContain("served 2 customers today");
      expect(answer.text).toContain("1 no-show");
    }
  });

  it("longest_waiting reports the earliest in-scope waiting ticket by number, not name", async () => {
    const now = new Date();
    const db = fakeDb({
      tickets: [
        ticket({ display_number: "A010", joined_at: new Date(now.getTime() - 5 * 60 * 1000).toISOString() }),
        ticket({ display_number: "A004", joined_at: new Date(now.getTime() - 30 * 60 * 1000).toISOString() }),
        ticket({ queue_id: "queue-foreign", display_number: "Z001", joined_at: new Date(now.getTime() - 90 * 60 * 1000).toISOString() }),
      ],
    });
    const answer = await answerLongestWaiting(db, scope, generalQueue, now);
    expect(answer.kind).toBe("message");
    if (answer.kind === "message") {
      expect(answer.text).toContain("A004");
      expect(answer.text).toContain("30 min");
      expect(answer.text).not.toContain("Z001");
    }
  });

  it("bookings_today returns only this workspace's bookings for today", async () => {
    const db = fakeDb({
      bookings: [
        {
          organization_id: "org-own",
          queue_id: "queue-general",
          customer_name: "Ada Lovelace",
          booking_reference: "TM-OWN1",
          start_time: "09:00:00",
          status: "CONFIRMED",
          booking_date: today,
        },
        {
          organization_id: "org-foreign",
          queue_id: "queue-foreign",
          customer_name: "Foreign Person",
          booking_reference: "TM-FRN1",
          start_time: "10:00:00",
          status: "CONFIRMED",
          booking_date: today,
        },
        {
          organization_id: "org-own",
          queue_id: "queue-general",
          customer_name: "Cancelled Person",
          booking_reference: "TM-CXL1",
          start_time: "11:00:00",
          status: "CANCELLED",
          booking_date: today,
        },
      ],
    });
    const answer = await answerBookingsToday(db, scope, null, new Date());
    expect(answer.kind).toBe("table");
    if (answer.kind === "table") {
      expect(answer.rows).toHaveLength(1);
      expect(answer.rows[0]).toContain("TM-OWN1");
      expect(JSON.stringify(answer.rows)).not.toContain("TM-FRN1");
      expect(JSON.stringify(answer.rows)).not.toContain("TM-CXL1");
    }
  });
});

describe("formatWaitDuration", () => {
  it("formats seconds, minutes and hours", () => {
    expect(formatWaitDuration(45)).toBe("under a minute");
    expect(formatWaitDuration(300)).toBe("5 min");
    expect(formatWaitDuration(3900)).toBe("1 h 5 min");
    expect(formatWaitDuration(7200)).toBe("2 h");
  });
});
