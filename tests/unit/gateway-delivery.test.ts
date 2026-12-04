import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  ticket: null as null | Record<string, unknown>,
  devices: [] as Array<Record<string, unknown>>,
  updates: [] as Array<Record<string, unknown>>,
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db/join-server", () => ({
  createJoinSupabaseClient: () => ({
    rpc: mocks.rpc,
    from: (table: string) => {
      if (table === "tickets") {
        return { select: () => ({ eq: () => ({ single: async () => ({ data: mocks.ticket }) }) }) };
      }
      if (table === "gateway_devices") {
        return { select: () => ({ eq: () => ({ is: () => ({ limit: async () => ({ data: mocks.devices }) }) }) }) };
      }
      if (table === "notifications") {
        return {
          update: (patch: Record<string, unknown>) => {
            mocks.updates.push(patch);
            return { eq: () => ({ eq: async () => ({ error: null }) }) };
          },
        };
      }
      throw new Error(`unexpected table ${table}`);
    },
  }),
}));

import { deliverNotifications } from "@/lib/notifications/deliver";

const SMS_JOB = {
  id: "9b2f2072-8f6d-4c1e-9a3b-2f6d8c1e5a70",
  ticket_id: "ticket-1",
  channel: "sms",
  type: "your_turn",
  attempts: 0,
  lease_token: "lease-1",
};

const SERVING_TICKET = {
  phone: "+2348012345678",
  display_number: "A042",
  sequence_number: 42,
  status: "serving",
  queues: {
    business_id: "biz-1",
    name: "General consultation",
    service_name: "Counter 3",
    businesses: { name: "Wema Bank" },
  },
};

beforeEach(() => {
  mocks.rpc.mockReset();
  mocks.rpc.mockResolvedValue({ data: [{ ...SMS_JOB }], error: null });
  mocks.ticket = { ...SERVING_TICKET };
  mocks.devices = [];
  mocks.updates = [];
});

describe("gateway delivery triage", () => {
  it("records the alert as skipped when no gateway phone is paired", async () => {
    const outcome = await deliverNotifications();
    expect(outcome).toEqual({ processed: 1 });
    expect(mocks.updates).toHaveLength(1);
    expect(mocks.updates[0]).toMatchObject({
      status: "skipped",
      error_message: "No Turnmark Gateway phone is paired for this organisation.",
    });
  });

  it("queues the alert for the paired phone and never marks it sent", async () => {
    mocks.devices = [{ id: "gwd_abcdefghijklmnop" }];
    await deliverNotifications();
    expect(mocks.updates).toHaveLength(1);
    expect(mocks.updates[0]).toMatchObject({ status: "queued", error_message: null });
    expect(mocks.updates[0].status).not.toBe("sent");
    expect(mocks.updates[0]).not.toHaveProperty("sent_at");
  });

  it("skips with the reason when the ticket has no phone number", async () => {
    mocks.ticket = { ...SERVING_TICKET, phone: null };
    mocks.devices = [{ id: "gwd_abcdefghijklmnop" }];
    await deliverNotifications();
    expect(mocks.updates[0]).toMatchObject({
      status: "skipped",
      error_message: "No phone number on this ticket.",
    });
  });

  it("skips silently when the ticket is no longer being served", async () => {
    mocks.ticket = { ...SERVING_TICKET, status: "completed" };
    mocks.devices = [{ id: "gwd_abcdefghijklmnop" }];
    await deliverNotifications();
    expect(mocks.updates[0]).toMatchObject({ status: "skipped", error_message: null });
  });
});
