/**
 * Pure helpers for platform-admin pilot grants. A pilot is a time-boxed,
 * complimentary subscription written straight into public.subscriptions by
 * a platform admin: the same row shape public.confirm_checkout writes after
 * a verified payment (plan, status 'active', current_period_end,
 * last_event_at), minus the Paystack provider codes, which stay untouched
 * so a real provider subscription is never detached from its row.
 *
 * The subscriptions table has no current_period_start or metadata column;
 * the grant is recorded in business_events by the calling action instead.
 */

export const PILOT_PLANS = ["STARTER", "EVENTS", "GROWTH"] as const;
export type PilotPlan = (typeof PILOT_PLANS)[number];

export const DEFAULT_PILOT_PLAN: PilotPlan = "GROWTH";
export const PILOT_DURATION_DAYS = 14;

export function isPilotPlan(value: unknown): value is PilotPlan {
  return typeof value === "string" && (PILOT_PLANS as readonly string[]).includes(value);
}

/** The moment a pilot granted at `from` stops being active. */
export function pilotPeriodEnd(from: Date): Date {
  const end = new Date(from.getTime());
  end.setUTCDate(end.getUTCDate() + PILOT_DURATION_DAYS);
  return end;
}

/** The subscriptions row a pilot grant upserts (keyed by business_id). */
export function buildPilotSubscription(businessId: string, plan: PilotPlan, now: Date) {
  return {
    business_id: businessId,
    plan,
    status: "active" as const,
    current_period_end: pilotPeriodEnd(now).toISOString(),
    last_event_at: now.toISOString(),
  };
}
