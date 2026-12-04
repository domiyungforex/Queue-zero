import { describe, expect, it } from "vitest";
import { walkInInputSchema, walkInResponseSchema } from "@/lib/validation/walk-in";

const queueId = "f1000000-0000-4000-8000-000000000001";
const requestId = "f1000000-0000-4000-8000-000000000002";

describe("walk-in input", () => {
  it("accepts a number-only walk-in (no name, no phone)", () => {
    expect(walkInInputSchema.safeParse({ queueId, requestId, assistancePriority: false }).success).toBe(true);
  });
  it("accepts a name, phone and assistance marker", () => {
    expect(walkInInputSchema.safeParse({ queueId, requestId, customerName: "Mama Ngozi", phone: "+2348012345678", assistancePriority: true }).success).toBe(true);
  });
  it("rejects an over-long name and phone", () => {
    expect(walkInInputSchema.safeParse({ queueId, requestId, customerName: "x".repeat(81), assistancePriority: false }).success).toBe(false);
    expect(walkInInputSchema.safeParse({ queueId, requestId, phone: "1".repeat(33), assistancePriority: false }).success).toBe(false);
  });
  it("rejects unknown fields and missing ids", () => {
    expect(walkInInputSchema.safeParse({ queueId, requestId, assistancePriority: false, admin: true }).success).toBe(false);
    expect(walkInInputSchema.safeParse({ requestId, assistancePriority: false }).success).toBe(false);
  });
});

describe("walk-in response (slip data)", () => {
  const ticket = {
    ticket_id: "f1000000-0000-4000-8000-000000000003",
    public_token: "f1000000-0000-4000-8000-000000000004",
    display_number: "A042",
    customer_name: null,
    business_name: "Wema Bank — Ifo",
    queue_name: "Customer Service",
    service_name: "Account Enquiries",
    joined_at: "2026-12-04T10:15:00.000Z",
    people_ahead: 3,
  };
  it("accepts a number-only ticket with a null name", () => {
    expect(walkInResponseSchema.safeParse(ticket).success).toBe(true);
  });
  it("rejects a response missing slip fields", () => {
    const rest: Record<string, unknown> = { ...ticket };
    delete rest.business_name;
    expect(walkInResponseSchema.safeParse(rest).success).toBe(false);
  });
});
