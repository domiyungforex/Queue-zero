// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ prepare: vi.fn(), attempt: vi.fn(), createEmail: vi.fn(), update: vi.fn() }));
vi.mock("@clerk/nextjs", () => ({
  ClerkProvider: ({ children }: { children: React.ReactNode }) => children,
  ClerkLoaded: ({ children }: { children: React.ReactNode }) => children,
  ClerkLoading: () => null,
  ClerkFailed: () => null,
  useUser: () => ({
    user: {
      firstName: "Adaeze",
      lastName: "Okafor",
      primaryEmailAddress: { id: "addr_1", emailAddress: "old@school.test", destroy: vi.fn(async () => undefined) },
      emailAddresses: [{ emailAddress: "old@school.test" }],
      update: mocks.update,
      createEmailAddress: mocks.createEmail,
    },
  }),
}));
import { AccountForm } from "@/components/dashboard/account-form";
beforeEach(() => {
  mocks.prepare.mockResolvedValue(undefined);
  mocks.attempt.mockResolvedValue({ verification: { status: "verified" }, id: "addr_2" });
  mocks.update.mockResolvedValue({});
  mocks.createEmail.mockResolvedValue({ emailAddress: "new@school.test", prepareVerification: mocks.prepare, attemptVerification: mocks.attempt });
});
afterEach(() => cleanup());
describe("account email change code", () => {
  it("enters the confirmation code in the same six digit boxes as the auth form", async () => {
    render(<AccountForm pendingInvitation={false} />);
    fireEvent.change(screen.getByLabelText("New email address"), { target: { value: "new@school.test" } });
    fireEvent.click(screen.getByRole("button", { name: "Send verification code" }));
    const group = await screen.findByRole("group", { name: "6 digit verification code" });
    const inputs = Array.from(group.querySelectorAll("input")) as HTMLInputElement[];
    expect(inputs).toHaveLength(6);
    expect(screen.getByText(/The code was sent to new@school.test/)).not.toBeNull();
    "123456".split("").forEach((digit, i) => fireEvent.change(inputs[i], { target: { value: digit } }));
    expect(inputs.map((input) => input.value).join("")).toBe("123456");
    fireEvent.click(screen.getByRole("button", { name: "Confirm new email" }));
    await waitFor(() => expect(mocks.attempt).toHaveBeenCalledWith({ code: "123456" }));
    expect(await screen.findByText(/Your email address has been changed/)).not.toBeNull();
  });
});
