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
  queues: { name: "Customer Service", service_name: "Account Enquiries", businesses: { name: "Test Business" } },
};
const smsJob = { id: "job-1", ticket_id: "ticket-1", channel: "sms", type: "your_turn", attempts: 1, lease_token: "lease-1" };

beforeEach(() => {
  state.jobs = [{ ...smsJob }];
  state.ticket = { ...servingTicket };
  state.patches = [];
  vi.stubEnv("TERMII_API_KEY", "test-key");
  vi.stubEnv("TERMII_SENDER_ID", "TuRnMaRk");
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("phone alert delivery", () => {
  it("sends the SMS for a called ticket with a phone and logs it sent with the provider reference", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ message_id: "msg-9" }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetch);
    await deliverNotifications();
    expect(fetch).toHaveBeenCalledOnce();
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain("/api/sms/send");
    expect(JSON.parse(String(init.body)).sms).toContain("A042");
    expect(state.patches).toHaveLength(1);
    expect(state.patches[0]).toMatchObject({ status: "sent", provider_reference: "msg-9", error_message: null });
  });

  it("places a flash call instead of an SMS for a flash_call job", async () => {
    state.jobs = [{ ...smsJob, channel: "flash_call" }];
    const fetch = vi.fn(async () => new Response(JSON.stringify({ pinId: "pin-3" }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetch);
    await deliverNotifications();
    const [url] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain("/api/sms/otp/call");
    expect(state.patches[0]).toMatchObject({ status: "sent", provider_reference: "pin-3" });
  });

  it("does not contact the provider when the ticket has no phone, and logs why", async () => {
    state.ticket = { ...servingTicket, phone: null };
    const fetch = vi.fn(); vi.stubGlobal("fetch", fetch);
    await deliverNotifications();
    expect(fetch).not.toHaveBeenCalled();
    expect(state.patches[0]).toMatchObject({ status: "skipped", error_message: "No phone number on this ticket." });
  });

  it("does not pretend to send when the provider is not configured", async () => {
    vi.stubEnv("TERMII_API_KEY", "");
    vi.stubEnv("TERMII_SENDER_ID", "");
    const fetch = vi.fn(); vi.stubGlobal("fetch", fetch);
    await deliverNotifications();
    expect(fetch).not.toHaveBeenCalled();
    expect(state.patches[0]).toMatchObject({ status: "skipped", error_message: "Phone alerts are not configured on this deployment." });
  });

  it("surfaces a provider failure honestly and retries before failing", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ message: "Insufficient balance" }), { status: 400, headers: { "Content-Type": "application/json" } })));
    await deliverNotifications();
    expect(state.patches[0]).toMatchObject({ status: "pending", error_message: "SMS failed: the messaging account is out of credit." });
    state.jobs = [{ ...smsJob, attempts: 5 }];
    state.patches = [];
    await deliverNotifications();
    expect(state.patches[0]).toMatchObject({ status: "failed", error_message: "SMS failed: the messaging account is out of credit." });
  });

  it("skips alerts for a ticket that is no longer being served", async () => {
    state.ticket = { ...servingTicket, status: "completed" };
    const fetch = vi.fn(); vi.stubGlobal("fetch", fetch);
    await deliverNotifications();
    expect(fetch).not.toHaveBeenCalled();
    expect(state.patches[0]).toMatchObject({ status: "skipped" });
  });
});
