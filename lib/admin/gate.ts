import "server-only";
import { currentUser } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createJoinSupabaseClient } from "@/lib/db/join-server";

/**
 * Platform admin gate for /admin.
 *
 * Authorization is membership of public.platform_admins, checked with the
 * server-side service-role client (the table has RLS enabled and no client
 * policies, so only the service role can read it). The check fails closed:
 * no signed-in user, no primary email, a missing table or any query error
 * all deny access.
 */

/** Trim + lowercase an email for comparison; null when it cannot be one. */
export function normalizeAdminEmail(email: string | null | undefined): string | null {
  if (!email) return null;
  const normalized = email.trim().toLowerCase();
  if (!normalized || !normalized.includes("@") || normalized.length > 254) return null;
  return normalized;
}

/**
 * The membership decision, isolated from Clerk/Supabase so it can be unit
 * tested. `lookup` resolves true only when the email is on the allowlist.
 * Any failure — no usable email, lookup error — resolves false.
 */
export async function resolveAdminAccess(
  email: string | null | undefined,
  lookup: (email: string) => Promise<boolean>,
): Promise<boolean> {
  const normalized = normalizeAdminEmail(email);
  if (!normalized) return false;
  try {
    return (await lookup(normalized)) === true;
  } catch {
    return false;
  }
}

async function lookupPlatformAdmin(email: string): Promise<boolean> {
  // platform_admins is created by 20261202000000_platform_admins.sql and is
  // not yet in the generated Database types; use the untyped client view,
  // the same pattern as lib/academic/data.ts.
  const db = createJoinSupabaseClient() as unknown as SupabaseClient;
  const { data, error } = await db
    .from("platform_admins")
    .select("email")
    .eq("email", email)
    .maybeSingle();
  if (error) throw error;
  return data !== null;
}

export type PlatformAdminIdentity = { email: string; userId: string };

/**
 * Call at the top of every /admin page/layout. Redirects to /dashboard for
 * anyone who is not a platform admin (including signed-out visitors, who
 * never get a hint that /admin exists as a separate surface).
 */
export async function requirePlatformAdmin(): Promise<PlatformAdminIdentity> {
  const user = await currentUser().catch(() => null);
  const email = user?.primaryEmailAddress?.emailAddress ?? null;
  const allowed = await resolveAdminAccess(email, lookupPlatformAdmin);
  if (!allowed || !user) redirect("/dashboard");
  return { email: normalizeAdminEmail(email)!, userId: user.id };
}
