// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/app/dashboard/actions", () => ({ switchBusiness: vi.fn() }));

import { BusinessSelector } from "@/components/dashboard/business-selector";
import { MobileWorkspaceSwitcher } from "@/components/dashboard/mobile-workspace-switcher";

afterEach(cleanup);

describe("BusinessSelector", () => {
  it("identifies personal and organization memberships without exposing IDs", () => {
    const personalId = "00000000-0000-4000-8000-000000000001";
    const organizationId = "00000000-0000-4000-8000-000000000002";
    render(<BusinessSelector businessId={personalId} memberships={[
      { businessId: personalId, businessName: "My teaching", workspaceOwnership: "INDIVIDUAL" },
      { businessId: organizationId, businessName: "North University", workspaceOwnership: "ORGANIZATION" },
    ]} />);

    // CustomDropdown renders a hidden <input id="businessId"> for the form value and a <button> trigger.
    const hiddenInput = document.getElementById("businessId") as HTMLInputElement;
    expect(hiddenInput).toBeTruthy();
    expect(hiddenInput.value).toBe(personalId);

    // Open the dropdown to inspect option labels.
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
    const submit = screen.getByRole("button", { name: "Switch workspace" });
    expect(submit).toBeTruthy();
    // The dashboard shell styles only this button as the dark submit control;
    // the attribute is what keeps the dropdown trigger and option rows out of
    // that rule so their workspace names stay visible.
    expect(submit.hasAttribute("data-switch-submit")).toBe(true);
    expect(trigger.hasAttribute("data-switch-submit")).toBe(false);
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
  // in the DOM but invisible: legacy shell CSS set font-size: 0 on every
  // button inside the header switcher form (a leftover from the old native
  // select design) and replaced button text with a "Switch" pseudo label.
  // jsdom does not apply the CSS module, so pin the stylesheet itself.
  const css = readFileSync(join(process.cwd(), "components/dashboard/workspace-shell.module.css"), "utf8");

  it("never zeroes the text of header switcher buttons", () => {
    expect(css).not.toMatch(/\.headerSwitcher\s+form\s+button\s*\{[^}]*font-size:\s*0/);
    expect(css).not.toMatch(/\.headerSwitcher\s+form\s+button[^{]*\{[^}]*font-size:\s*0/);
  });

  it("does not replace header switcher button text with a pseudo label", () => {
    expect(css).not.toContain(".headerSwitcher form button:after");
    expect(css).not.toContain(".headerSwitcher form button::after");
  });

  it("scopes the dark header submit styling to the switch submit button only", () => {
    expect(css).toMatch(/\.headerSwitcher\s+form\s+button\[data-switch-submit\]\s*\{[^}]*background:\s*var\(--dash-ink\)/);
  });
});
