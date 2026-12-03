import { describe, expect, it } from "vitest";
import {
  authErrorMessage,
  isValidAuthEmail,
  missingRequirementsRoute,
  normalizeAuthEmail,
} from "@/lib/auth/ui";

describe("authentication UI helpers", () => {
  it("normalizes email identifiers before Clerk submission", () => {
    expect(normalizeAuthEmail("  User@Example.COM  ")).toBe("user@example.com");
  });

  it.each([
    ["user@example.com", true],
    [" user@example.com ", false],
    ["userexample.com", false],
    ["user@", false],
    ["", false],
  ])("validates email input %s", (value, expected) => {
    expect(isValidAuthEmail(value)).toBe(expected);
  });

  it("maps invalid email errors without exposing raw SDK/browser text", () => {
    expect(
      authErrorMessage(
        {
          errors: [
            {
              code: "form_param_format_invalid",
              message: "The string did not match the expected pattern.",
            },
          ],
        },
        "sign-in",
      ),
    ).toBe("Enter a valid email address.");
  });

  it("maps verification failures", () => {
    expect(
      authErrorMessage({ code: "form_code_incorrect", message: "Code incorrect" }, "verify"),
    ).toBe("That verification code is incorrect.");
    expect(authErrorMessage(new Error("verification code expired"), "verify")).toBe(
      "That code has expired. Request a new one.",
    );
  });

  it("maps an unknown account without exposing Clerk internals", () => {
    expect(authErrorMessage({ code: "form_identifier_not_found" }, "sign-in")).toBe(
      "We couldn't continue with that email. Check it or create an account.",
    );
  });

  it("maps an incorrect password instead of falling through to the generic failure", () => {
    expect(
      authErrorMessage(
        { errors: [{ code: "form_password_incorrect", message: "Password is incorrect" }] },
        "sign-in",
      ),
    ).toBe("That password is incorrect. Try again, or use an email code instead.");
  });

  it("maps duplicate accounts and short passwords on sign-up", () => {
    expect(authErrorMessage({ code: "form_identifier_exists" }, "sign-up")).toBe(
      "An account with that email already exists. Sign in instead.",
    );
    expect(authErrorMessage({ code: "form_password_length_too_short" }, "sign-up")).toBe(
      "Use a longer password (at least 8 characters).",
    );
  });

  it("maps account update failures for the My account page", () => {
    // A signed-in member adding an address owned by another account must
    // not be told to sign in instead.
    expect(authErrorMessage({ code: "form_identifier_exists" }, "account")).toBe(
      "That email address is already used by another account.",
    );
    expect(authErrorMessage(new Error("network failed"), "account")).toBe(
      "We couldn't update your account right now. Try again.",
    );
  });

  it("maps rate limits and unknown failures", () => {
    expect(authErrorMessage({ code: "too_many_requests" }, "sign-in")).toBe(
      "Too many attempts. Please wait a moment and try again.",
    );
    expect(authErrorMessage(new Error("network failed"), "sign-in")).toBe(
      "We couldn't sign you in right now. Try again.",
    );
  });

  it("routes a missing-requirements sign-up by what is actually blocking it", () => {
    // Fields still owed: the profile form can fix it.
    expect(missingRequirementsRoute(["username"], [])).toBe("complete-profile");
    expect(missingRequirementsRoute(["first_name", "password"], ["email_address"])).toBe("complete-profile");
    // Nothing owed but the email is unverified: the code step is next.
    expect(missingRequirementsRoute([], ["email_address"])).toBe("verify-email");
    // Nothing owed and nothing unverified (a failed social attempt left
    // this behind): the profile form would render no fields at all.
    expect(missingRequirementsRoute([], [])).toBe("stuck");
    expect(missingRequirementsRoute(null, undefined)).toBe("stuck");
    expect(missingRequirementsRoute(undefined, ["phone_number"])).toBe("stuck");
  });
});
