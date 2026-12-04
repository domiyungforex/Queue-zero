import { describe, expect, it } from "vitest";
import {
  createMemoryOutboxStore,
  enqueueCheckIn,
  type OutboxDraft,
  type OutboxEntry,
} from "@/lib/school-student/outbox";
import {
  syncOutbox,
  type OutboxTransport,
  type RecordOutcome,
} from "@/lib/school-student/outbox-sync";

// Simulated-offline coverage for the attendance outbox.
//
// The transport below is a fake server that implements the same rules the
// real one does after this build: submissions are keyed by the
// device-generated check-in ID (a replay returns the committed result), a
// second check-in for the same student is a duplicate, and the attendance
// window is judged by the capture time the entry carries, never by when
// the sync happens. The database side of those rules is covered by
// supabase/tests/offline_attendance.test.sql.

const OPENS_AT = "2026-12-04T09:00:00.000Z";
const LATE_AFTER = "2026-12-04T09:10:00.000Z";
const CLOSES_AT = "2026-12-04T10:00:00.000Z";

class FakeAttendanceServer {
  online = true;
  unavailable = false;
  records = new Map<string, { requestId: string; status: string }>();
  committed = new Map<string, RecordOutcome>();
  uploadCalls: string[] = [];
  recordCalls: string[] = [];

  transport(): OutboxTransport {
    return {
      uploadPhoto: async (entry) => {
        if (!this.online) throw new Error("network down");
        this.uploadCalls.push(entry.id);
        return { ok: true, path: `attendance/photos/${entry.id}.jpg` };
      },
      record: async (entry) => {
        if (!this.online) throw new Error("network down");
        this.recordCalls.push(entry.id);
        if (this.unavailable) {
          return { ok: false, status: "UNAVAILABLE", message: "Attendance could not be recorded. Please try again." };
        }
        const prior = this.committed.get(entry.id);
        if (prior) return prior;
        const capture = Date.parse(entry.checkInCapturedAt);
        let result: RecordOutcome;
        if (capture < Date.parse(OPENS_AT) || capture > Date.parse(CLOSES_AT)) {
          result = {
            ok: false,
            status: "CLOSED",
            message:
              "This check-in was captured outside the attendance window for this class, so it could not be recorded. Tell your lecturer what happened.",
          };
        } else if (this.records.has(entry.matricNumber)) {
          result = { ok: false, status: "DUPLICATE", message: "Already recorded. Your attendance cannot be submitted twice." };
        } else {
          const status = capture > Date.parse(LATE_AFTER) ? "LATE" : "PRESENT";
          this.records.set(entry.matricNumber, { requestId: entry.id, status });
          result = { ok: true, status, message: "Attendance recorded.", recorded_at: entry.checkInCapturedAt };
        }
        this.committed.set(entry.id, result);
        return result;
      },
    };
  }
}

function draft(overrides: Partial<OutboxDraft> = {}): OutboxDraft {
  return {
    token: "signed-token",
    sessionId: "22222222-2222-4222-8222-222222222222",
    nonce: "33333333-3333-4333-8333-333333333333",
    fullName: "Akinyele Dominion",
    matricNumber: "PHY/2026/0142",
    photoDataUrl: "data:image/jpeg;base64,AAAA",
    latitude: 6.8139,
    longitude: 3.1051,
    accuracy: 12,
    locationCapturedAt: "2026-12-04T09:05:00.000Z",
    checkInCapturedAt: "2026-12-04T09:05:00.000Z",
    courseCode: "PHY 101",
    courseTitle: "Mechanics",
    organizationName: "Test School",
    ...overrides,
  };
}

let idCounter = 0;
function nextId() {
  idCounter += 1;
  return `44444444-4444-4444-8444-${String(idCounter).padStart(12, "0")}`;
}

async function queuedEntry(store: ReturnType<typeof createMemoryOutboxStore>, overrides: Partial<OutboxDraft> = {}) {
  return enqueueCheckIn(store, draft(overrides), { generateId: nextId, now: () => "2026-12-04T09:05:00.000Z" });
}

describe("attendance outbox", () => {
  it("writes the completed check-in to the outbox before any network attempt", async () => {
    const store = createMemoryOutboxStore();
    const server = new FakeAttendanceServer();
    const entry = await queuedEntry(store);

    const stored = await store.get(entry.id);
    expect(stored?.status).toBe("PENDING");
    expect(stored?.checkInCapturedAt).toBe("2026-12-04T09:05:00.000Z");
    expect(stored?.photoDataUrl).toContain("data:image/jpeg");
    expect(server.recordCalls).toEqual([]);
    expect(server.uploadCalls).toEqual([]);
  });

  it("airplane mode capture, then reconnect, produces exactly one server record", async () => {
    const store = createMemoryOutboxStore();
    const server = new FakeAttendanceServer();
    const entry = await queuedEntry(store);

    server.online = false;
    const first = await syncOutbox(store, server.transport());
    expect(first).toEqual({ sent: 0, rejected: 0, pending: 1 });
    expect(server.records.size).toBe(0);
    expect((await store.get(entry.id))?.status).toBe("PENDING");

    server.online = true;
    const second = await syncOutbox(store, server.transport());
    expect(second).toEqual({ sent: 1, rejected: 0, pending: 0 });
    expect(server.records.size).toBe(1);
    expect(server.records.get("PHY/2026/0142")?.requestId).toBe(entry.id);
    expect((await store.get(entry.id))?.status).toBe("SENT");
  });

  it("capture, close, and reopen still syncs, because the entry lives in the store", async () => {
    const store = createMemoryOutboxStore();
    const server = new FakeAttendanceServer();
    const entry = await queuedEntry(store);

    // The page is closed before any sync runs. A fresh engine over the same
    // store (the next open of Turnmark) is all that is needed.
    const summary = await syncOutbox(store, server.transport());
    expect(summary.sent).toBe(1);
    expect(server.records.size).toBe(1);
    expect((await store.get(entry.id))?.resultStatus).toBe("PRESENT");
  });

  it("a response lost after the server recorded replays to the same single record", async () => {
    const store = createMemoryOutboxStore();
    const server = new FakeAttendanceServer();
    const entry = await queuedEntry(store);
    const inner = server.transport();
    let dropFirstResponse = true;
    const flaky: OutboxTransport = {
      uploadPhoto: inner.uploadPhoto,
      record: async (e, photoPath) => {
        const result = await inner.record(e, photoPath);
        if (dropFirstResponse) {
          dropFirstResponse = false;
          throw new Error("response lost");
        }
        return result;
      },
    };

    await syncOutbox(store, flaky);
    expect(server.records.size).toBe(1);
    expect((await store.get(entry.id))?.status).toBe("PENDING");

    const summary = await syncOutbox(store, flaky);
    expect(summary.sent).toBe(1);
    expect(server.records.size).toBe(1);
    expect(server.recordCalls.filter((id) => id === entry.id)).toHaveLength(2);
  });

  it("a double tap queues two entries but the register still gets one record", async () => {
    const store = createMemoryOutboxStore();
    const server = new FakeAttendanceServer();
    const first = await queuedEntry(store);
    const second = await queuedEntry(store);

    const summary = await syncOutbox(store, server.transport());
    expect(summary.sent).toBe(2);
    expect(server.records.size).toBe(1);
    expect((await store.get(first.id))?.status).toBe("SENT");
    const secondStored = await store.get(second.id);
    expect(secondStored?.status).toBe("SENT");
    expect(secondStored?.resultStatus).toBe("DUPLICATE");
  });

  it("a check-in captured inside the window is accepted even when it syncs after the window closed", async () => {
    const store = createMemoryOutboxStore();
    const server = new FakeAttendanceServer();
    // Captured at 09:05, inside 09:00 to 10:00. The sync runs later; the
    // fake server's arrival time never enters its decision, only the
    // capture time does, which is the rule the real RPC now applies.
    const entry = await queuedEntry(store, { checkInCapturedAt: "2026-12-04T09:05:00.000Z" });
    const summary = await syncOutbox(store, server.transport());
    expect(summary.sent).toBe(1);
    expect((await store.get(entry.id))?.resultStatus).toBe("PRESENT");
  });

  it("a capture outside the window is rejected with its reason and stays in the outbox history", async () => {
    const store = createMemoryOutboxStore();
    const server = new FakeAttendanceServer();
    const entry = await queuedEntry(store, {
      checkInCapturedAt: "2026-12-04T10:30:00.000Z",
      locationCapturedAt: "2026-12-04T10:30:00.000Z",
    });

    const summary = await syncOutbox(store, server.transport());
    expect(summary).toEqual({ sent: 0, rejected: 1, pending: 0 });
    expect(server.records.size).toBe(0);

    const stored = await store.get(entry.id);
    expect(stored?.status).toBe("REJECTED");
    expect(stored?.resultMessage).toContain("captured outside the attendance window");
    expect((await store.all()).map((item: OutboxEntry) => item.id)).toContain(entry.id);
  });

  it("persists the photo path before the record call, so a crash mid-sync never uploads twice", async () => {
    const store = createMemoryOutboxStore();
    const server = new FakeAttendanceServer();
    const entry = await queuedEntry(store);
    const inner = server.transport();
    let crashFirstRecord = true;
    const crashing: OutboxTransport = {
      uploadPhoto: inner.uploadPhoto,
      record: async (e, photoPath) => {
        if (crashFirstRecord) {
          crashFirstRecord = false;
          throw new Error("page closed mid-sync");
        }
        return inner.record(e, photoPath);
      },
    };

    await syncOutbox(store, crashing);
    const midway = await store.get(entry.id);
    expect(midway?.status).toBe("PENDING");
    expect(midway?.photoPath).toBe(`attendance/photos/${entry.id}.jpg`);

    const summary = await syncOutbox(store, crashing);
    expect(summary.sent).toBe(1);
    expect(server.uploadCalls).toHaveLength(1);
  });

  it("a terminal photo refusal rejects the entry with the server reason and never calls the record step", async () => {
    const store = createMemoryOutboxStore();
    const server = new FakeAttendanceServer();
    const transport = server.transport();
    transport.uploadPhoto = async () => ({
      ok: false as const,
      terminal: true,
      error: "Attendance session is closed or QR has expired.",
    });
    const entry = await queuedEntry(store);

    const summary = await syncOutbox(store, transport);
    const stored = await store.get(entry.id);
    expect(summary.rejected).toBe(1);
    expect(stored?.status).toBe("REJECTED");
    expect(stored?.resultStatus).toBe("PHOTO_REJECTED");
    expect(stored?.resultMessage).toContain("session is closed");
    expect(server.recordCalls).toHaveLength(0);
    expect(server.records.size).toBe(0);
  });

  it("a server-answered photo failure keeps the entry pending with its reason, and a later retry sends it", async () => {
    const store = createMemoryOutboxStore();
    const server = new FakeAttendanceServer();
    const transport = server.transport();
    const healthyUpload = transport.uploadPhoto;
    transport.uploadPhoto = async () => ({
      ok: false as const,
      terminal: false,
      error: "Photo storage is unavailable.",
    });
    const entry = await queuedEntry(store);

    const first = await syncOutbox(store, transport);
    const waiting = await store.get(entry.id);
    expect(first.pending).toBe(1);
    expect(waiting?.status).toBe("PENDING");
    expect(waiting?.lastPhotoError).toBe("Photo storage is unavailable.");
    expect(server.recordCalls).toHaveLength(0);

    transport.uploadPhoto = healthyUpload;
    const second = await syncOutbox(store, transport);
    const sent = await store.get(entry.id);
    expect(second.sent).toBe(1);
    expect(sent?.status).toBe("SENT");
    expect(sent?.lastPhotoError).toBeNull();
    expect(server.records.size).toBe(1);
  });

  it("keeps entries pending and stops the run when the server cannot judge yet", async () => {
    const store = createMemoryOutboxStore();
    const server = new FakeAttendanceServer();
    server.unavailable = true;
    const first = await queuedEntry(store);
    const second = await queuedEntry(store, { matricNumber: "PHY/2026/0188", fullName: "Mary Adewale" });

    const summary = await syncOutbox(store, server.transport());
    expect(summary.pending).toBe(2);
    expect((await store.get(first.id))?.attempts).toBe(1);
    expect((await store.get(second.id))?.attempts).toBe(0);
    expect(server.records.size).toBe(0);
  });
});
