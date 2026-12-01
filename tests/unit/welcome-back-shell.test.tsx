// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { WelcomeBackShell } from "@/components/auth/welcome-back-shell";

afterEach(cleanup);

describe("Welcome Back sign-in shell", () => {
  it("keeps the brand panel separate from the functional sign-in controls", () => {
    render(<WelcomeBackShell><form aria-label="Clerk sign-in"><input aria-label="Email address" /></form></WelcomeBackShell>);

    expect(screen.getByRole("form", { name: "Clerk sign-in" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2, name: /People flow better with/ })).toBeTruthy();
    expect(screen.getByText("Scan. Join. Leave the line.", { exact: false })).toBeTruthy();
    expect(screen.getByText("Now serving")).toBeTruthy();
    expect(screen.getByText("Trusted at the front desk, every day.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Accept cookies" })).toBeTruthy();
  });
});
