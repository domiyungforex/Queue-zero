// @vitest-environment jsdom
import { afterEach, describe, it, expect, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
vi.mock("@/lib/school/actions", () => ({ manageSchool: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
import { ClassControls } from "@/components/school/forms";
import { schoolFixture } from "./school-fixture";

afterEach(cleanup);

describe("attendance control states", () => {
  it("never offers mutations for a completed official register", () => {
    render(<ClassControls session={schoolFixture().classes[0]} />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("ended");
  });

  it("offers accountless attendance controls and confirms destructive class completion", () => {
    const session = schoolFixture().classes[0];
    session.status = "DRAFT";
    const view = render(<ClassControls session={session} />);
    expect(screen.getByRole("button", { name: "Open attendance" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /checkout/i })).toBeNull();

    session.status = "OPEN";
    session.arrival_open = true;
    session.checkout_enabled = false;
    view.rerender(<ClassControls session={session} />);
    expect(screen.getByRole("button", { name: /Stop new check-ins|Close attendance/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Revoke class QR" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /checkout/i })).toBeNull();
    // No location pin on this session, so there is nothing to re-centre.
    expect(screen.queryByRole("button", { name: /Re-centre/ })).toBeNull();

    session.location_lat = 6.5244;
    session.location_lng = 3.3792;
    session.location_accuracy_meters = 250;
    view.rerender(<ClassControls session={session} />);
    expect(screen.getByRole("button", { name: /Re-centre class location/ })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Close class|End session/ }));
    expect(screen.getByRole("button", { name: /Close class|Confirm end session/ })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Keep class open" }));
    expect(screen.queryByRole("button", { name: /Confirm end session/ })).toBeNull();
  });
});
