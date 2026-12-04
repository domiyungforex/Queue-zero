import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Patch = Record<string, unknown>;
const state = vi.hoisted(() => ({
  jobs: [] as Array<Record<string, unknown>>,
  ticket: null as Record<string, unknown> | null,
  patches: [] as Patch[],
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db/join-server", () => ({
  createJoinSupabaseClient: () => ({
    rpc: async (name: string) => {
      if (name !== "claim_notifications") throw new Error(`unexpected rpc ${name}`);
      return { data: state.jobs, error: null };
    },
    from: (table: string) => {
      if (table === "tickets") {
        return { select: () => ({ eq: () => ({ single: async () => ({ data: state.ticket }) }) }) };
      }
      if (table === "gateway_devices") {
        return { select: () => ({ eq: () => ({ is: () => ({ limit: async () => ({ data: [] }) }) }) }) };
      }
      if (table === "notifications") {
        return {
          update: (patch: Patch) => {
            state.patches.push(patch);
            return { eq: () => ({ eq: async () => ({ error: null }) }) };
          },
        };
      }
      throw new Error(`unexpected table ${table}`);
    },
  }),
}));
import { deliverNotifications } from "@/lib/notifications/deliver";

const servingTicket = {
  phone: "+2348012345678",
  display_number: "A042",
  sequence_number: 42,
  status: "serving",
  queues: { business_id: "biz-1", name: "Customer Service", service_name: "Account Enquiries", businesses: { name: "Test Business" } },
};
const smsJob = { id: "job-1", ticket_id: "ticket-1", channel: "sms", type: "your_turn", attempts: 1, lease_token: "lease-1" };

beforeEach(() => {
  state.jobs = [{ ...smsJob }];
  state.ticket = { ...servingTicket };
  state.patches = [];
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("phone alert delivery", () => {
  it("never sends while no gateway phone is paired for the organisation, and logs the honest reason", async () => {
    const fetch = vi.fn(); vi.stubGlobal("fetch", fetch);
    await deliverNotifications();
    expect(fetch).not.toHaveBeenCalled();
    expect(state.patches).toHaveLength(1);
    expect(state.patches[0]).toMatchObject({ status: "skipped", error_message: "No Turnmark Gateway phone is paired for this organisation." });
  });

  it("does not contact any provider when the ticket has no phone, and logs why", async () => {
    state.ticket = { ...servingTicket, phone: null };
    const fetch = vi.fn(); vi.stubGlobal("fetch", fetch);
    await deliverNotifications();
    expect(fetch).not.toHaveBeenCalled();
    expect(state.patches[0]).toMatchObject({ status: "skipped", error_message: "No phone number on this ticket." });
  });

  it("skips alerts for a ticket that is no longer being served", async () => {
    state.ticket = { ...servingTicket, status: "completed" };
    const fetch = vi.fn(); vi.stubGlobal("fetch", fetch);
    await deliverNotifications();
    expect(fetch).not.toHaveBeenCalled();
    expect(state.patches[0]).toMatchObject({ status: "skipped" });
  });
});

