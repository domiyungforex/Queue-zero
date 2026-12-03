import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createJoinSupabaseClient } from "@/lib/db/join-server";
import { normalizeAuthEmail } from "@/lib/auth/ui";

/**
 * Pending institution invitation check for the My account page.
 *
 * Institution invitation acceptance is the one email-keyed flow in
 * TuRnMaRk: it matches the invitation row's email against the signed-in
 * user's verified Clerk email. A member who changes their account email
 * while an invitation is still pending under the old address can no
 * longer accept it, so the account page warns before the change is
 * finalised. The warning is advisory only: it never blocks the change,
 * and any failure to check resolves to "no warning" rather than an
 * error on the page.
 */

export type InvitationState = {
  accepted_at: string | null;
  revoked_at: string | null;
  expires_at: string;
};

/** An invitation is pending while it is unaccepted, unrevoked and unexpired. */
export function isPendingInvitation(invitation: InvitationState, now: Date = new Date()): boolean {
  if (invitation.accepted_at || invitation.revoked_at) return false;
  return new Date(invitation.expires_at).getTime() > now.getTime();
}

/**
 * The decision, isolated from the database so it can be unit tested.
 * `lookup` returns the invitation rows stored for the normalized email.
 * An unusable email or a failed lookup resolves false (no warning).
 */
export async function resolvePendingInvitation(
  email: string | null | undefined,
  lookup: (email: string) => Promise<InvitationState[]>,
  now: Date = new Date(),
): Promise<boolean> {
  if (!email) return false;
  const normalized = normalizeAuthEmail(email);
  if (!normalized || !normalized.includes("@") || normalized.length > 254) return false;
  try {
    const rows = await lookup(normalized);
    return rows.some((row) => isPendingInvitation(row, now));
  } catch {
    return false;
  }
}

async function lookupInvitations(email: string): Promise<InvitationState[]> {
  // institution_invitations has RLS enabled with no read grant for the
  // authenticated role (invitation state is otherwise exposed only
  // through security-definer functions), so this check uses the
  // service-role client, the same pattern as lib/admin/gate.ts. Only the
  // state columns are read; the token hash and invite content never
  // leave the server, and the caller receives only a boolean.
  const db = createJoinSupabaseClient() as unknown as SupabaseClient;
  const { data, error } = await db
    .from("institution_invitations")
    .select("accepted_at,revoked_at,expires_at")
    .eq("email", email)
    .is("accepted_at", null)
    .is("revoked_at", null)
    .gt("expires_at", new Date().toISOString())
    .limit(10);
  if (error) throw error;
  return (data ?? []) as InvitationState[];
}

/** True when a pending institution invitation is addressed to this email. */
export async function hasPendingInstitutionInvitation(email: string | null | undefined): Promise<boolean> {
  return resolvePendingInvitation(email, lookupInvitations);
}
