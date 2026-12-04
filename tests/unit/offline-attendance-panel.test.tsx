// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/school-student/actions", () => ({
  recordAttendance: vi.fn(),
}));

import { OutboxPanel } from "@/components/school/outbox-panel";
import { attendanceOutbox } from "@/lib/school-student/outbox-client";
import { enqueueCheckIn, type OutboxDraft } from "@/lib/school-student/outbox";

// The panel reads the shared browser outbox. In jsdom there is no
// IndexedDB, so the store is the in-memory fallback with the same
// semantics; these tests seed it through the real enqueue path.

function draft(overrides: Partial<OutboxDraft> = {}): OutboxDraft {
  return {
    token: "signed-token",
    sessionId: "22222222-2222-4222-8222-222222222222",
    nonce: "33333333-3333-4333-8333-333333333333",
    fullName: "Akinyele Dominion",
    matricNumber: "PHY/2026/0142",
    photoDataUrl: "data:image/jpeg;base64,AAAA",
    latitude: null,
    longitude: null,
    accuracy: null,
    locationCapturedAt: null,
    checkInCapturedAt: "2026-12-04T09:05:00.000Z",
    courseCode: "PHY 101",
    courseTitle: "Mechanics",
    organizationName: "Test School",
    ...overrides,
  };
}

afterEach(async () => {
  cleanup();
  const store = attendanceOutbox();
  for (const entry of await store.all()) await store.remove(entry.id);
});

describe("attendance outbox panel", () => {
  it("renders nothing when the outbox is empty", async () => {
    const { container } = render(<OutboxPanel />);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(container.textContent).toBe("");
  });

  it("shows the pending count and the waiting entry", async () => {
    await enqueueCheckIn(attendanceOutbox(), draft());
    render(<OutboxPanel />);
    expect(await screen.findByText(/1 attendance is waiting to send/)).toBeTruthy();
    expect(screen.getByText(/PHY 101 · PHY\/2026\/0142/)).toBeTruthy();
    expect(screen.getByText("Waiting to send")).toBeTruthy();
    expect(screen.getByText(/reopen Turnmark when you have network/)).toBeTruthy();
  });

  it("keeps a rejected entry visible with the server reason", async () => {
    const store = attendanceOutbox();
    const entry = await enqueueCheckIn(store, draft());
    await store.put({
      ...entry,
      status: "REJECTED",
      resultStatus: "CLOSED",
      resultMessage:
        "This check-in was captured outside the attendance window for this class, so it could not be recorded. Tell your lecturer what happened.",
      photoDataUrl: null,
    });
    render(<OutboxPanel />);
    expect(await screen.findByText("Not accepted")).toBeTruthy();
    expect(screen.getByText(/captured outside the attendance window/)).toBeTruthy();
  });

  it("shows a sent entry with its recorded state", async () => {
    const store = attendanceOutbox();
    const entry = await enqueueCheckIn(store, draft());
    await store.put({
      ...entry,
      status: "SENT",
      resultStatus: "PRESENT",
      resultMessage: "Attendance recorded.",
      recordedAt: "2026-12-04T09:20:00.000Z",
      photoDataUrl: null,
      photoPath: "attendance/photos/x.jpg",
    });
    render(<OutboxPanel />);
    expect(await screen.findByText("Sent")).toBeTruthy();
    expect(screen.queryByText(/waiting to send/)).toBeNull();
  });
});
