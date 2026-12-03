"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { asRow, asString, createAdminDb } from "@/lib/admin/data";
import { requirePlatformAdmin } from "@/lib/admin/gate";
import { buildPilotSubscription, isPilotPlan } from "@/lib/admin/pilot";

/**
 * Mutations for the platform admin organisation page. Every action re-runs
 * the platform admin gate (server actions are their own entry points, the
 * /admin layout does not cover them) and writes through the service-role
 * client. Successful actions are recorded in public.business_events, the
 * platform's per-business audit trail; logging is best-effort so an audit
 * write can never mask the result of the change itself.
 */

export type AdminActionResult = { ok: true } | { error: string };

const businessIdSchema = z.string().uuid();

async function logBusinessEvent(
  db: SupabaseClient,
  businessId: string,
  type: string,
  actorUserId: string,
  metadata: Record<string, unknown>,
): Promise<void> {
  try {
    await db.from("business_events").insert({
      business_id: businessId,
      type,
      actor_user_id: actorUserId,
      metadata,
    });
  } catch {
    // Best-effort audit: the mutation has already been applied.
  }
}

/**
 * Mark an organisation's workspace profile VERIFIED. Bank/financial
 * organisations cannot open queues until this is set, and no customer-facing
 * flow sets it, so verification is a platform decision made here.
 */
export async function verifyOrganisationAction(businessId: unknown): Promise<AdminActionResult> {
  const admin = await requirePlatformAdmin();
  const parsed = businessIdSchema.safeParse(businessId);
  if (!parsed.success) return { error: "Invalid organisation." };
  const id = parsed.data;
  try {
    const db = createAdminDb();
    const { data: profile, error: readError } = await db
      .from("organization_workspace_profiles")
      .select("verification_status")
      .eq("business_id", id)
      .maybeSingle();
    if (readError) return { error: "Could not load the workspace profile. Please try again." };
    if (!profile) return { error: "This organisation has no workspace profile to verify." };
    const previousStatus = asString(asRow(profile).verification_status);
    if (previousStatus === "VERIFIED") return { ok: true };
    const { error: updateError } = await db
      .from("organization_workspace_profiles")
      .update({ verification_status: "VERIFIED", updated_at: new Date().toISOString() })
      .eq("business_id", id);
    if (updateError) return { error: "Verification could not be saved. Please try again." };
    await logBusinessEvent(db, id, "admin_organisation_verified", admin.userId, {
      admin_email: admin.email,
      previous_status: previousStatus,
    });
    revalidatePath(`/admin/organisations/${id}`);
    return { ok: true };
  } catch {
    return { error: "Verification is unavailable right now. Please try again." };
  }
}

/**
 * Grant a 14-day pilot on a sellable plan: upsert the subscriptions row the
 * way public.confirm_checkout does (status 'active', period end set) and
 * move businesses.subscription_tier to the same plan. Provider codes on an
 * existing row are left untouched; only the plan, status and period move.
 */
export async function grantPilotAction(businessId: unknown, plan: unknown): Promise<AdminActionResult> {
  const admin = await requirePlatformAdmin();
  const parsed = businessIdSchema.safeParse(businessId);
  if (!parsed.success) return { error: "Invalid organisation." };
  if (!isPilotPlan(plan)) return { error: "Choose a valid pilot plan." };
  const id = parsed.data;
  try {
    const db = createAdminDb();
    const row = buildPilotSubscription(id, plan, new Date());
    const { error: subscriptionError } = await db
      .from("subscriptions")
      .upsert(row, { onConflict: "business_id" });
    if (subscriptionError) return { error: "The pilot subscription could not be saved. Please try again." };
    const { error: tierError } = await db
      .from("businesses")
      .update({ subscription_tier: plan })
      .eq("id", id);
    if (tierError) {
      return { error: "The pilot was saved but the organisation tier could not be updated. Please try again." };
    }
    await logBusinessEvent(db, id, "admin_pilot_granted", admin.userId, {
      admin_email: admin.email,
      plan,
      current_period_end: row.current_period_end,
    });
    revalidatePath(`/admin/organisations/${id}`);
    return { ok: true };
  } catch {
    return { error: "Granting a pilot is unavailable right now. Please try again." };
  }
}
