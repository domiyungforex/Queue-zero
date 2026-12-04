import { isValidElement, type ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

const stubs = vi.hoisted(() => ({
  ClerkProvider: ({ children }: { children: React.ReactNode }) => children,
  WorkspaceDashboardShell: ({ children }: { children: React.ReactNode }) => children,
}));

vi.mock("@/lib/env", () => ({ publicEnv: { NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_fixture" } }));
vi.mock("@clerk/nextjs", () => ({ ClerkProvider: stubs.ClerkProvider }));
vi.mock("@clerk/nextjs/server", () => ({
  currentUser: vi.fn().mockResolvedValue({
    fullName: "Ada Lovelace",
    primaryEmailAddress: { emailAddress: "ada@example.com" },
    imageUrl: null,
  }),
}));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`);
  },
  unstable_rethrow: (error: unknown) => {
    throw error;
  },
}));
vi.mock("@/lib/business/membership", () => ({
  getMemberships: vi.fn().mockResolvedValue([{ businessId: "workspace-a", role: "owner" }]),
  requireBusinessMembership: vi.fn().mockResolvedValue({ businessId: "workspace-a", role: "owner" }),
}));
vi.mock("@/lib/institution/data", () => ({ getInstitutionSnapshot: vi.fn().mockResolvedValue(null) }));
vi.mock("@/lib/notifications/workspace", () => ({
  getWorkspaceNotificationSnapshot: vi.fn().mockResolvedValue({ unread: 0, items: [] }),
}));
vi.mock("@/lib/auth/server", () => ({ requireUserId: vi.fn().mockResolvedValue("user_1") }));
vi.mock("@/components/dashboard/workspace-dashboard-shell", () => ({
  WorkspaceDashboardShell: stubs.WorkspaceDashboardShell,
}));

import DashboardLayout from "@/app/dashboard/layout";

describe("dashboard layout Clerk provider", () => {
  it("wraps the dashboard shell in a single root ClerkProvider", async () => {
    const layout = (await DashboardLayout({ children: <p>Page</p> })) as ReactElement<{
      publishableKey: string;
      signInUrl: string;
      signUpUrl: string;
      afterSignOutUrl: string;
      children: ReactElement<{ userName: string | null; children: React.ReactNode }>;
    }>;

    // Regression: the header account navigation mounted its own provider per
    // instance and never settled on its loading state. The layout must own
    // the one provider every dashboard account widget reads from.
    expect(isValidElement(layout)).toBe(true);
    expect(layout.type).toBe(stubs.ClerkProvider);
    expect(layout.props.publishableKey).toBe("pk_test_fixture");
    expect(layout.props.signInUrl).toBe("/sign-in");
    expect(layout.props.signUpUrl).toBe("/sign-up");
    expect(layout.props.afterSignOutUrl).toBe("/");

    const shell = layout.props.children;
    expect(isValidElement(shell)).toBe(true);
    expect(shell.type).toBe(stubs.WorkspaceDashboardShell);
    expect(shell.props.userName).toBe("Ada Lovelace");
    expect(shell.props.children).toEqual(<p>Page</p>);
  });
});
