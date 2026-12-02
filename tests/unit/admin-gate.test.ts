import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@clerk/nextjs/server", () => ({ currentUser: vi.fn(async () => null) }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/db/join-server", () => ({ createJoinSupabaseClient: vi.fn() }));

import { normalizeAdminEmail, resolveAdminAccess } from "@/lib/admin/gate";
import { ADMIN_SECTIONS, ADMIN_TABLES, isAdminTable } from "@/lib/admin/tables";

describe("platform admin email matching", () => {
  it("normalizes case and surrounding whitespace", () => {
    expect(normalizeAdminEmail("  DominionAkinyele@Gmail.COM ")).toBe("dominionakinyele@gmail.com");
  });

  it.each([[null], [undefined], [""], ["   "], ["not-an-email"], ["a".repeat(250) + "@x.co"]])(
    "rejects unusable email %s",
    (value) => {
      expect(normalizeAdminEmail(value as string | null | undefined)).toBeNull();
    },
  );

  it("grants access only when the lookup confirms membership", async () => {
    const lookup = vi.fn(async (email: string) => email === "turnmarkhq@gmail.com");
    await expect(resolveAdminAccess("TurnmarkHQ@gmail.com", lookup)).resolves.toBe(true);
    expect(lookup).toHaveBeenCalledWith("turnmarkhq@gmail.com");
    await expect(resolveAdminAccess("someoneelse@example.com", lookup)).resolves.toBe(false);
  });

  it("never calls the lookup without a usable email", async () => {
    const lookup = vi.fn(async () => true);
    await expect(resolveAdminAccess(null, lookup)).resolves.toBe(false);
    await expect(resolveAdminAccess("nope", lookup)).resolves.toBe(false);
    expect(lookup).not.toHaveBeenCalled();
  });

  it("fails closed when the lookup throws (missing table, network error)", async () => {
    const lookup = vi.fn(async () => {
      throw new Error("relation \"public.platform_admins\" does not exist");
    });
    await expect(resolveAdminAccess("dominionakinyele@gmail.com", lookup)).resolves.toBe(false);
  });

  it("fails closed when the lookup resolves anything other than true", async () => {
    const lookup = vi.fn(async () => undefined as unknown as boolean);
    await expect(resolveAdminAccess("domiyungforex@gmail.com", lookup)).resolves.toBe(false);
  });
});

describe("data explorer table allowlist", () => {
  it("accepts real public tables", () => {
    for (const table of ["businesses", "business_members", "tickets", "subscriptions", "platform_admins"]) {
      expect(isAdminTable(table)).toBe(true);
    }
  });

  it.each([
    "",
    "BUSINESSES",
    " businesses",
    "businesses ",
    "businesses; drop table businesses",
    "businesses--",
    "../businesses",
    "pg_catalog.pg_authid",
    "information_schema.tables",
    "platform_admin",
  ])("rejects %j", (value) => {
    expect(isAdminTable(value)).toBe(false);
  });

  it("has no duplicates and every sidebar section table is allowlisted", () => {
    expect(new Set(ADMIN_TABLES).size).toBe(ADMIN_TABLES.length);
    for (const section of ADMIN_SECTIONS) {
      for (const table of section.tables) {
        expect(isAdminTable(table)).toBe(true);
      }
    }
  });
});
