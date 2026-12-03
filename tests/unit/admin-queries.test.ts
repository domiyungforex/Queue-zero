import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db/join-server", () => ({ createJoinSupabaseClient: vi.fn() }));

import { sessionStatus } from "@/lib/admin/queries";

describe("sessionStatus", () => {
  it("reports a session that was never opened", () => {
    expect(sessionStatus({ opened_at: null, arrival_open: false })).toBe("Not opened");
    expect(sessionStatus({})).toBe("Not opened");
  });

  it("reports an opened session with arrival open", () => {
    expect(sessionStatus({ opened_at: "2026-12-02T08:00:00Z", arrival_open: true })).toBe("Open for arrival");
  });

  it("reports an opened session with arrival closed", () => {
    expect(sessionStatus({ opened_at: "2026-12-02T08:00:00Z", arrival_open: false })).toBe("Closed");
  });
});
