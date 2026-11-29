// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ startCheckout: vi.fn() }));

vi.mock("@/app/dashboard/billing/actions", () => ({ startCheckout: mocks.startCheckout }));
vi.mock("@/components/ui/toast", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }),
}));
vi.mock("@/lib/analytics/client", () => ({ captureAnalytics: vi.fn() }));

import { Checkout } from "@/components/billing/checkout";

const assign = vi.fn();

beforeEach(() => {
  mocks.startCheckout.mockReset();
  assign.mockReset();
  Object.defineProperty(window, "location", {
    configurable: true,
    value: { ...window.location, assign },
  });
});

afterEach(cleanup);

function renderCheckout(overrides: Partial<Parameters<typeof Checkout>[0]> = {}) {
  return render(
    <Checkout
      plan="STARTER"
      planName="Starter"
      workspaceName="OOU"
      email="owner@example.com"
      currency="NGN"
      monthlyAmount={7500}
      annualAmount={76500}
      included={["3 active queues", "2 locations", "5 team members", "QR joining & live tickets", "Bookings, attendance & analytics"]}
      isFeatured
      annualAvailable={false}
      initialInterval="monthly"
      publicKey={null}
      {...overrides}
    />,
  );
}

describe("branded Checkout", () => {
  it("renders the order summary from the plan data", () => {
    renderCheckout();
    expect(screen.getByRole("heading", { name: "Complete your upgrade" })).toBeTruthy();
    expect(screen.getByText("Starter")).toBeTruthy();
    expect(screen.getByText("RECOMMENDED")).toBeTruthy();
    expect(screen.getAllByText(/NGN\s7,500/).length).toBeGreaterThan(0);
    expect(screen.getByText("OOU")).toBeTruthy();
    expect(screen.getByText("3 active queues")).toBeTruthy();
    expect(screen.getByText("Bookings, attendance & analytics")).toBeTruthy();
    expect(screen.getByDisplayValue("owner@example.com")).toBeTruthy();
    expect(screen.getByText("Secured by Paystack")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Pay NGN\s7,500/ })).toBeTruthy();
  });

  it("keeps annual disabled with a Coming soon badge while no annual plan is configured", () => {
    renderCheckout();
    const annual = screen.getByRole("button", { name: /Annual/ });
    expect((annual as HTMLButtonElement).disabled).toBe(true);
    expect(annual.textContent).toContain("Coming soon");
  });

  it("enables annual with the 15% off badge when an annual plan is configured", () => {
    renderCheckout({ annualAvailable: true });
    const annual = screen.getByRole("button", { name: /Annual/ });
    expect((annual as HTMLButtonElement).disabled).toBe(false);
    expect(annual.textContent).toContain("15% off");
    fireEvent.click(annual);
    expect(screen.getByRole("button", { name: /Pay NGN\s76,500/ })).toBeTruthy();
  });

  it("initializes checkout with the chosen plan and interval, then redirects to the hosted URL when no public key is set", async () => {
    mocks.startCheckout.mockResolvedValue({
      url: "https://checkout.paystack.com/fixture",
      accessCode: "fixture-access-code",
      reference: "fixture-reference",
    });
    renderCheckout();
    fireEvent.click(screen.getByRole("button", { name: /Pay NGN\s7,500/ }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith("https://checkout.paystack.com/fixture"));
    expect(mocks.startCheckout).toHaveBeenCalledWith("STARTER", "monthly");
  });

  it("surfaces a checkout error without navigating away", async () => {
    mocks.startCheckout.mockResolvedValue({ error: "This plan is not available for checkout yet. Please contact support." });
    renderCheckout();
    fireEvent.click(screen.getByRole("button", { name: /Pay NGN\s7,500/ }));
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain("not available for checkout yet"),
    );
    expect(assign).not.toHaveBeenCalled();
  });
});
