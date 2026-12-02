import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * Regression test for the detached-rpc bug: supabase-js rpc() reads its
 * client context (this.rest), so getCustomerTicketContext must call it
 * bound to the client. The fake client below mimics that behaviour — its
 * rpc throws a TypeError when invoked with an unbound `this`, exactly
 * like the real client did in production.
 */
const row = {
  display_number: "A001",
  status: "waiting",
  queue_status: "open",
  queue_name: "Demo Queue",
  business_name: "Turnmark Demo",
  location_timezone: "Africa/Lagos",
  organization_type: "COMPANY_OTHER",
  industry: "other",
  people_ahead: 0,
  people_behind: 1,
  now_serving: null,
  avg_service_seconds_today: null,
  served_today_count: 0,
};

const fakeClient = {
  rest: { url: "https://example.supabase.co/rest/v1" },
  rpc(this: { rest?: unknown }) {
    if (!this || !this.rest) {
      throw new TypeError("Cannot read properties of undefined (reading 'rest')");
    }
    return Promise.resolve({ data: [row], error: null });
  },
};

vi.mock("@/lib/db/public", () => ({
  createPublicSupabaseClient: () => fakeClient,
}));

import { getCustomerTicketContext } from "@/lib/queue/customer-context";

describe("getCustomerTicketContext", () => {
  it("loads the asker's context through a client-bound rpc call", async () => {
    const result = await getCustomerTicketContext("fa43449a-b45c-4b65-8f3b-584154f6181f");
    expect(result?.display_number).toBe("A001");
    expect(result?.people_ahead).toBe(0);
    expect(result?.queue_name).toBe("Demo Queue");
  });

  it("returns null for a malformed token without calling the database", async () => {
    await expect(getCustomerTicketContext("not-a-token")).resolves.toBeNull();
  });
});
