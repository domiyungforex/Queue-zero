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

  it("names a taken username instead of falling through to the generic sign-up failure", () => {
    // The current Clerk SDK reports a taken username with its own code;
    // it used to reach the generic "couldn't create your account" copy
    // even though the username was the only problem.
    expect(authErrorMessage({ errors: [{ code: "username_exists_code" }] }, "sign-up")).toBe(
      "That username is already taken. Choose a different username.",
    );
    // The generic identifier-exists code blames the username through its
    // suffix, and must not be answered with the email message.
    expect(authErrorMessage({ errors: [{ code: "form_identifier_exists__username" }] }, "sign-up")).toBe(
      "That username is already taken. Choose a different username.",
    );
    expect(authErrorMessage({ errors: [{ code: "form_identifier_exists__email_address" }] }, "sign-up")).toBe(
      "An account with that email already exists. Sign in instead.",
    );
  });

  it("names password problems on sign-up with the fix each one needs", () => {
    expect(authErrorMessage({ errors: [{ code: "form_password_not_strong_enough" }] }, "sign-up")).toBe(
      "That password is not strong enough. Make it longer, or mix letters, numbers and symbols.",
    );
    // Clerk attaches zxcvbn suggestions to the strength error; the first
    // one is end-user copy and is appended.
    expect(
      authErrorMessage(
        {
          errors: [
            {
              code: "form_password_not_strong_enough",
              meta: { zxcvbn: { suggestions: [{ code: "another_word", message: "Add another word or two." }] } },
            },
          ],
        },
        "sign-up",
      ),
    ).toBe("That password is not strong enough. Make it longer, or mix letters, numbers and symbols. Add another word or two.");
    expect(authErrorMessage({ errors: [{ code: "form_password_compromised" }] }, "sign-up")).toBe(
      "That password appeared in a data breach and can't be used. Choose a different password.",
    );
    expect(authErrorMessage({ errors: [{ code: "form_password_pwned" }] }, "sign-up")).toBe(
      "That password appeared in a data breach and can't be used. Choose a different password.",
    );
    expect(authErrorMessage({ errors: [{ code: "form_password_pwned__sign_in" }] }, "sign-in")).toBe(
      "That password appeared in a data breach and can't be used. Reset it, or use an email code instead.",
    );
    expect(authErrorMessage({ errors: [{ code: "form_password_validation_failed" }] }, "sign-up")).toBe(
      "That password does not meet the password requirements. Make it longer, or mix letters, numbers and symbols.",
    );
    expect(authErrorMessage({ errors: [{ code: "form_password_matches_identifier" }] }, "sign-up")).toBe(
      "Your password can't be your email address or username. Choose a different password.",
    );
    expect(authErrorMessage({ errors: [{ code: "form_new_password_matches_current" }] }, "sign-in")).toBe(
      "Your new password must be different from your current password.",
    );
    expect(authErrorMessage({ errors: [{ code: "form_password_size_in_bytes_exceeded" }] }, "sign-up")).toBe(
      "That password is too long. Choose a shorter one.",
    );
  });

  it("names username format problems and blocked email addresses", () => {
    expect(authErrorMessage({ errors: [{ code: "form_username_invalid_character" }] }, "sign-up")).toBe(
      "That username uses characters that are not allowed. Use letters, numbers, dots, dashes or underscores.",
    );
    expect(authErrorMessage({ errors: [{ code: "form_username_invalid_length" }] }, "sign-up")).toBe(
      "That username is too short or too long.",
    );
    expect(authErrorMessage({ errors: [{ code: "form_username_needs_non_number_char" }] }, "sign-up")).toBe(
      "Your username needs at least one letter, not only numbers.",
    );
    expect(authErrorMessage({ errors: [{ code: "form_email_address_blocked" }] }, "sign-up")).toBe(
      "That email address can't be used to create an account.",
    );
  });

  it("blames the field Clerk blamed for format errors", () => {
    expect(
      authErrorMessage(
        { errors: [{ code: "form_param_format_invalid__username", message: "The string did not match the expected pattern." }] },
        "sign-up",
      ),
    ).toBe("Enter a valid username.");
    expect(
      authErrorMessage({ errors: [{ code: "form_param_format_invalid", meta: { paramName: "username" } }] }, "sign-up"),
    ).toBe("Enter a valid username.");
    expect(authErrorMessage({ errors: [{ code: "form_param_nil", meta: { paramName: "email_address" } }] }, "sign-up")).toBe(
      "Enter your email address.",
    );
  });

  it("explains a failed security check instead of a generic failure", () => {
    for (const code of ["captcha_missing_token", "captcha_invalid", "captcha_not_enabled"]) {
      expect(authErrorMessage({ errors: [{ code }] }, "sign-up")).toBe(
        "The security check could not be completed. Check your connection and try again. If it keeps happening, try a different browser.",
      );
    }
  });

  it("gives resend its own rate limit wording", () => {
    expect(authErrorMessage({ errors: [{ code: "too_many_requests" }] }, "resend")).toBe(
      "A code was sent very recently. Wait a minute, then tap Resend code.",
    );
    expect(authErrorMessage({ errors: [{ code: "rate_limit_exceeded" }] }, "resend")).toBe(
      "A code was sent very recently. Wait a minute, then tap Resend code.",
    );
    expect(authErrorMessage(new Error("Too many requests"), "resend")).toBe(
      "A code was sent very recently. Wait a minute, then tap Resend code.",
    );
  });

  it("maps combined and locked sign-in failures", () => {
    expect(authErrorMessage({ errors: [{ code: "form_password_or_identifier_incorrect" }] }, "sign-in")).toBe(
      "That email or password is incorrect. Check both and try again.",
    );
    expect(authErrorMessage({ errors: [{ code: "user_locked" }] }, "sign-in")).toBe(
      "This account is temporarily locked after too many failed attempts. Wait a while, then try again.",
    );
  });

  it("surfaces Clerk's own sentence for a code the mapper does not know", () => {
    expect(
      authErrorMessage(
        {
          errors: [
            {
              code: "some_future_code",
              message: "Request failed",
              longMessage: "Your account needs a verified phone number before you can continue.",
            },
          ],
        },
        "sign-up",
      ),
    ).toBe("Your account needs a verified phone number before you can continue.");
    // A long message that is not end-user copy (a URL, JSON) is not
    // trusted, and neither is a code with no long message at all.
    expect(
      authErrorMessage(
        { errors: [{ code: "some_future_code", longMessage: "See https://example.com/docs for details" }] },
        "sign-up",
      ),
    ).toBe("We couldn't create your account right now. Try again.");
    expect(authErrorMessage({ errors: [{ code: "some_future_code" }] }, "sign-up")).toBe(
      "We couldn't create your account right now. Try again.",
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
