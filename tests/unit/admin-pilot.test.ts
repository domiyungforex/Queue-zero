import { describe, expect, it } from "vitest";
import {
  DEFAULT_PILOT_PLAN,
  PILOT_DURATION_DAYS,
  PILOT_PLANS,
  buildPilotSubscription,
  isPilotPlan,
  pilotPeriodEnd,
} from "@/lib/admin/pilot";

describe("pilot plan selection", () => {
  it("offers exactly the currently sellable plans", () => {
    expect(PILOT_PLANS).toEqual(["STARTER", "EVENTS", "GROWTH"]);
  });

  it("defaults to Growth", () => {
    expect(DEFAULT_PILOT_PLAN).toBe("GROWTH");
    expect(isPilotPlan(DEFAULT_PILOT_PLAN)).toBe(true);
  });

  it.each(["STARTER", "EVENTS", "GROWTH"])("accepts %s", (plan) => {
    expect(isPilotPlan(plan)).toBe(true);
  });

  it.each(["FREE", "PROFESSIONAL", "EDUCATION", "ENTERPRISE", "BUSINESS", "growth", "", null, undefined, 42])(
    "rejects %s",
    (value) => {
      expect(isPilotPlan(value)).toBe(false);
    },
  );
});

describe("pilot period", () => {
  it("lasts 14 days", () => {
    expect(PILOT_DURATION_DAYS).toBe(14);
    const start = new Date("2026-12-03T10:00:00.000Z");
    expect(pilotPeriodEnd(start).toISOString()).toBe("2026-12-17T10:00:00.000Z");
  });

  it("does not mutate the start date", () => {
    const start = new Date("2026-12-03T10:00:00.000Z");
    pilotPeriodEnd(start);
    expect(start.toISOString()).toBe("2026-12-03T10:00:00.000Z");
  });
});

describe("pilot subscription row", () => {
  it("mirrors the confirm_checkout insert shape without provider codes", () => {
    const now = new Date("2026-12-03T10:00:00.000Z");
    const row = buildPilotSubscription("b1000000-0000-4000-8000-000000000001", "GROWTH", now);
    expect(row).toEqual({
      business_id: "b1000000-0000-4000-8000-000000000001",
      plan: "GROWTH",
      status: "active",
      current_period_end: "2026-12-17T10:00:00.000Z",
      last_event_at: "2026-12-03T10:00:00.000Z",
    });
    expect(row).not.toHaveProperty("provider_customer_code");
    expect(row).not.toHaveProperty("provider_subscription_code");
    expect(row).not.toHaveProperty("provider_plan_code");
  });
});
