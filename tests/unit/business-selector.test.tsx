// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/app/dashboard/actions", () => ({ switchBusiness: vi.fn() }));

import { switchBusiness } from "@/app/dashboard/actions";
import { BusinessSelector } from "@/components/dashboard/business-selector";
import { MobileWorkspaceSwitcher } from "@/components/dashboard/mobile-workspace-switcher";

const mockSwitchBusiness = vi.mocked(switchBusiness);

const personalId = "00000000-0000-4000-8000-000000000001";
const organizationId = "00000000-0000-4000-8000-000000000002";
const memberships = [
  { businessId: personalId, businessName: "My teaching", workspaceOwnership: "INDIVIDUAL" as const },
  { businessId: organizationId, businessName: "North University", workspaceOwnership: "ORGANIZATION" as const },
];

beforeEach(() => {
  mockSwitchBusiness.mockReset();
  mockSwitchBusiness.mockResolvedValue({ error: "" });
});

afterEach(cleanup);

function pickOption(name: RegExp) {
  // The role="option" element is the <li>; the click handler lives on the
  // button inside it, and clicks do not bubble down to children.
  const option = screen.getByRole("option", { name });
  const button = option.querySelector("button");
  if (!button) throw new Error("dropdown option button not found");
  fireEvent.click(button);
}

describe("BusinessSelector", () => {
  it("identifies personal and organization memberships without exposing IDs", () => {
    render(<BusinessSelector businessId={personalId} memberships={memberships} />);

    const trigger = screen.getByRole("button", { name: /Workspace/ });
    // The closed header selector must show the current workspace name itself,
    // not only its Personal or Organization meta label.
    expect(trigger.textContent).toContain("My teaching");
    expect(trigger.textContent).toContain("Personal");
    fireEvent.click(trigger);
    expect(screen.getByRole("option", { name: /My teaching/ })).toBeTruthy();
    expect(screen.getByRole("option", { name: /North University/ })).toBeTruthy();

    // Organisation IDs must not appear in readable content.
    expect(document.body.textContent).not.toContain(organizationId);
  });

  it("has no separate switch submit button", () => {
    render(<BusinessSelector businessId={personalId} memberships={memberships} />);
    // Switching is one step: picking a workspace is the whole interaction, so
    // the old black "Switch workspace" submit button must not exist.
    expect(screen.queryByRole("button", { name: "Switch workspace" })).toBeNull();
    expect(document.querySelector("[data-switch-submit]")).toBeNull();
  });

  it("switches immediately when a workspace is picked", async () => {
    render(<BusinessSelector businessId={personalId} memberships={memberships} />);
    fireEvent.click(screen.getByRole("button", { name: /Workspace/ }));
    pickOption(/North University/);

    await vi.waitFor(() => expect(mockSwitchBusiness).toHaveBeenCalledTimes(1));
    const formData = mockSwitchBusiness.mock.calls[0][1];
    expect(formData.get("businessId")).toBe(organizationId);
  });

  it("does not switch when the current workspace is picked again", async () => {
    render(<BusinessSelector businessId={personalId} memberships={memberships} />);
    fireEvent.click(screen.getByRole("button", { name: /Workspace/ }));
    pickOption(/My teaching/);

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
    expect(mockSwitchBusiness).not.toHaveBeenCalled();
  });

  it("shows the action error when a switch fails", async () => {
    mockSwitchBusiness.mockResolvedValue({ error: "This workspace is unavailable to your account." });
    render(<BusinessSelector businessId={personalId} memberships={memberships} />);
    fireEvent.click(screen.getByRole("button", { name: /Workspace/ }));
    pickOption(/North University/);

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("This workspace is unavailable to your account.");
  });

  it("offers workspace creation without rendering a redundant switcher", () => {
    render(<BusinessSelector businessId="only" memberships={[
      { businessId: "only", businessName: "Only workspace", workspaceOwnership: "INDIVIDUAL" },
    ]} />);
    // Single membership: no dropdown trigger, just an Add link.
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(screen.getByRole("link", { name: "Add workspace" }).getAttribute("href")).toBe("/onboarding?new=workspace");
  });

  it("renders the compact mobile selector with only authorized memberships", () => {
    render(<MobileWorkspaceSwitcher businessId="personal" contextLabel="Lecturer · School" education memberships={[
      { businessId: "personal", businessName: "My practice", workspaceOwnership: "INDIVIDUAL", role: "owner" },
      { businessId: "clinic", businessName: "General Clinic", workspaceOwnership: "ORGANIZATION", role: "staff" },
    ]} />);
    expect(screen.getAllByText("My practice")).toHaveLength(2);
    expect(screen.getByText("Lecturer · School")).toBeTruthy();
    expect(screen.getAllByText(/Personal Workspace/).length).toBeGreaterThan(0);
    expect(screen.getByText("General Clinic")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Add workspace" }).getAttribute("href")).toBe("/onboarding?new=workspace");
  });
});

describe("workspace shell switcher styles", () => {
  // Regression guard for the live defect where workspace names were present
  // in the DOM but invisible: legacy shell CSS set font-size: 0 on switcher
  // buttons (a leftover from the old native select design) and replaced
  // button text with a "Switch" pseudo label.
  // jsdom does not apply the CSS module, so pin the stylesheet itself.
  const css = readFileSync(join(process.cwd(), "components/dashboard/workspace-shell.module.css"), "utf8");

  it("never zeroes the text of header switcher buttons", () => {
    expect(css).not.toMatch(/\.headerSwitcher[^{}]*\{[^}]*font-size:\s*0/);
  });

  it("does not replace header switcher button text with a pseudo label", () => {
    expect(css).not.toMatch(/\.headerSwitcher[^{}]*button::?after/);
  });

  it("carries no styling for the removed switch submit button", () => {
    expect(css).not.toContain("data-switch-submit");
  });
});
