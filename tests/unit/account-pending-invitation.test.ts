import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db/join-server", () => ({ createJoinSupabaseClient: vi.fn() }));

import { isPendingInvitation, resolvePendingInvitation, type InvitationState } from "@/lib/account/pending-invitation";

const NOW = new Date("2026-12-03T12:00:00.000Z");
const FUTURE = "2026-12-10T12:00:00.000Z";
const PAST = "2026-12-01T12:00:00.000Z";

function row(overrides: Partial<InvitationState> = {}): InvitationState {
  return { accepted_at: null, revoked_at: null, expires_at: FUTURE, ...overrides };
}

describe("isPendingInvitation", () => {
  it("treats an unaccepted, unrevoked, unexpired invitation as pending", () => {
    expect(isPendingInvitation(row(), NOW)).toBe(true);
  });

  it("treats an accepted invitation as settled", () => {
    expect(isPendingInvitation(row({ accepted_at: "2026-12-02T09:00:00.000Z" }), NOW)).toBe(false);
  });

  it("treats a revoked invitation as settled", () => {
    expect(isPendingInvitation(row({ revoked_at: "2026-12-02T09:00:00.000Z" }), NOW)).toBe(false);
  });

  it("treats an expired invitation as settled", () => {
    expect(isPendingInvitation(row({ expires_at: PAST }), NOW)).toBe(false);
  });
});

describe("resolvePendingInvitation", () => {
  it("normalizes the email before looking it up", async () => {
    const lookup = vi.fn(async () => [row()]);
    await expect(resolvePendingInvitation("  Lecturer@Example.COM ", lookup, NOW)).resolves.toBe(true);
    expect(lookup).toHaveBeenCalledWith("lecturer@example.com");
  });

  it("is false when every stored invitation is settled", async () => {
    const lookup = vi.fn(async () => [
      row({ accepted_at: "2026-12-02T09:00:00.000Z" }),
      row({ expires_at: PAST }),
    ]);
    await expect(resolvePendingInvitation("lecturer@example.com", lookup, NOW)).resolves.toBe(false);
  });

  it("is false when no invitation exists for the email", async () => {
    const lookup = vi.fn(async () => []);
    await expect(resolvePendingInvitation("lecturer@example.com", lookup, NOW)).resolves.toBe(false);
  });

  it.each([[null], [undefined], [""], ["   "], ["not-an-email"]])(
    "never calls the lookup for an unusable email (%s)",
    async (value) => {
      const lookup = vi.fn(async () => [row()]);
      await expect(resolvePendingInvitation(value as string | null | undefined, lookup, NOW)).resolves.toBe(false);
      expect(lookup).not.toHaveBeenCalled();
    },
  );

  it("resolves false instead of throwing when the lookup fails", async () => {
    const lookup = vi.fn(async () => {
      throw new Error("permission denied for table institution_invitations");
    });
    await expect(resolvePendingInvitation("lecturer@example.com", lookup, NOW)).resolves.toBe(false);
  });
});
