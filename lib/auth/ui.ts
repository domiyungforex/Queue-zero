export type AuthAction = "sign-in" | "sign-up" | "verify" | "resend" | "account";

export function normalizeAuthEmail(input: string) {
  return input.trim().toLowerCase();
}

export function isValidAuthEmail(email: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export type MissingRequirementsRoute = "verify-email" | "complete-profile" | "stuck";

// A sign-up in Clerk's "missing_requirements" status can be blocked three
// different ways, and only one of them is fixed by collecting profile
// fields. When no fields are missing but the email still needs verifying,
// the next step is the code step. When nothing is missing and nothing is
// unverified (for example a sign-up left behind by a failed social
// attempt), the attempt cannot be finished at all: routing it to the
// profile form produced a page with no fields and a submit button that
// could only fail.
export function missingRequirementsRoute(
  missingFields: readonly string[] | null | undefined,
  unverifiedFields: readonly string[] | null | undefined,
): MissingRequirementsRoute {
  if ((missingFields ?? []).length > 0) return "complete-profile";
  if ((unverifiedFields ?? []).includes("email_address")) return "verify-email";
  return "stuck";
}

// One Clerk API error, normalized from either the JS SDK shape
// (longMessage, meta.paramName) or the raw API JSON shape
// (long_message, meta.param_name). Clerk codes can carry the parameter
// they blame as a suffix, for example form_identifier_exists__username,
// so the base code and the blamed parameter are kept separate.
type ClerkErrorEntry = {
  code: string;
  baseCode: string;
  param: string | null;
  message: string;
  longMessage: string;
  zxcvbnSuggestion: string | null;
};

function readString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function toEntry(raw: unknown): ClerkErrorEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  const code = readString(value.code);
  if (!code) return null;
  const meta = (value.meta && typeof value.meta === "object" ? value.meta : {}) as Record<string, unknown>;
  const separator = code.indexOf("__");
  const suffixParam = separator >= 0 ? code.slice(separator + 2) : "";
  const zxcvbn = (meta.zxcvbn && typeof meta.zxcvbn === "object" ? meta.zxcvbn : null) as Record<string, unknown> | null;
  const suggestions = zxcvbn && Array.isArray(zxcvbn.suggestions) ? zxcvbn.suggestions : [];
  const firstSuggestion = suggestions.length > 0 && suggestions[0] && typeof suggestions[0] === "object"
    ? readString((suggestions[0] as Record<string, unknown>).message)
    : "";
  return {
    code,
    baseCode: separator >= 0 ? code.slice(0, separator) : code,
    param: readString(meta.paramName) || readString(meta.param_name) || suffixParam || null,
    message: readString(value.message),
    longMessage: readString(value.longMessage) || readString(value.long_message),
    zxcvbnSuggestion: firstSuggestion || null,
  };
}

function clerkEntries(cause: unknown): ClerkErrorEntry[] {
  if (!cause || typeof cause !== "object") return [];
  const value = cause as Record<string, unknown>;
  const entries: ClerkErrorEntry[] = [];
  if (Array.isArray(value.errors)) {
    for (const item of value.errors) {
      const entry = toEntry(item);
      if (entry) entries.push(entry);
    }
  }
  if (entries.length === 0) {
    const entry = toEntry(value);
    if (entry) entries.push(entry);
  }
  return entries;
}

function errorText(cause: unknown): string {
  if (typeof cause === "string") return cause.toLowerCase();
  if (cause instanceof Error) return cause.message.toLowerCase();
  if (!cause || typeof cause !== "object") return "";

  const value = cause as Record<string, unknown>;
  const parts: string[] = [];
  for (const key of ["code", "message", "longMessage", "long_message"]) {
    if (typeof value[key] === "string") parts.push(value[key]);
  }
  if (Array.isArray(value.errors)) {
    for (const item of value.errors) parts.push(errorText(item));
  }
  return parts.join(" ").toLowerCase();
}

// Clerk writes longMessage for end users, so when a code arrives that this
// mapper does not know, Clerk's own sentence is still a truthful reason
// and beats a generic failure. Only a plain, single, sentence-like value
// is trusted: anything that looks like a URL, JSON or a stack fragment
// falls through to the generic copy, and a bare Error (a network failure,
// for example) has no Clerk entry at all, so it never reaches this point.
function clerkLongMessage(entries: ClerkErrorEntry[]): string {
  for (const entry of entries) {
    const candidate = entry.longMessage.trim();
    if (candidate.length < 8 || candidate.length > 240) continue;
    if (/https?:|[{}\[\]<>]|\n/.test(candidate)) continue;
    return candidate;
  }
  return "";
}

function genericMessage(action: AuthAction) {
  if (action === "account") return "We couldn't update your account right now. Try again.";
  if (action === "sign-up") return "We couldn't create your account right now. Try again.";
  if (action === "verify") return "We couldn't verify that code right now. Try again.";
  if (action === "resend") return "We couldn't resend the code right now. Try again.";
  return "We couldn't sign you in right now. Try again.";
}

export function authErrorMessage(cause: unknown, action: AuthAction) {
  const entries = clerkEntries(cause);
  const entry = entries[0];
  const text = errorText(cause);

  if (entry) {
    const { baseCode, param } = entry;

    // Bot protection runs before any field is judged. When the security
    // check itself cannot complete, no field-level message is true.
    if (baseCode === "captcha_missing_token" || baseCode === "captcha_invalid" || baseCode === "captcha_not_enabled") {
      return "The security check could not be completed. Check your connection and try again. If it keeps happening, try a different browser.";
    }

    if (baseCode === "too_many_requests" || baseCode === "rate_limit_exceeded") {
      if (action === "resend") return "A code was sent very recently. Wait a minute, then tap Resend code.";
      return "Too many attempts. Please wait a moment and try again.";
    }

    // A taken username has its own code in this SDK, and the generic
    // identifier-exists code blames the username through its suffix.
    // Both used to fall through to the generic sign-up failure (or, for
    // the suffixed code, to the email message), so a user whose only
    // problem was a taken username was told nothing.
    if (baseCode === "username_exists_code" || (baseCode === "form_identifier_exists" && param === "username")) {
      return "That username is already taken. Choose a different username.";
    }

    if (
      baseCode === "form_identifier_exists" ||
      baseCode === "identifier_already_exists" ||
      baseCode === "email_address_already_exists" ||
      baseCode === "form_email_address_exists"
    ) {
      // On the My account page the signed-in member is adding an address
      // that belongs to a different account, so "sign in instead" would
      // be wrong advice there.
      if (action === "account") return "That email address is already used by another account.";
      return "An account with that email already exists. Sign in instead.";
    }

    if (baseCode === "form_identifier_not_found" || baseCode === "identifier_not_found") {
      return "We couldn't continue with that email. Check it or create an account.";
    }

    if (baseCode === "user_locked") {
      return "This account is temporarily locked after too many failed attempts. Wait a while, then try again.";
    }

    if (baseCode === "form_password_or_identifier_incorrect") {
      return "That email or password is incorrect. Check both and try again.";
    }

    // Clerk reports a wrong password as form_password_incorrect. Without
    // this mapping it fell through to the generic sign-in failure, so
    // users were told only "We couldn't sign you in right now" with no
    // reason.
    if (baseCode === "form_password_incorrect" || baseCode === "password_incorrect") {
      return "That password is incorrect. Try again, or use an email code instead.";
    }

    if (baseCode === "form_password_pwned" || baseCode === "form_password_compromised") {
      // While creating or updating an account the fix is a different
      // password; while signing in it is a reset or the email code.
      if (action === "sign-up" || action === "account") {
        return "That password appeared in a data breach and can't be used. Choose a different password.";
      }
      return "That password appeared in a data breach and can't be used. Reset it, or use an email code instead.";
    }

    if (
      baseCode === "form_password_length_too_short" ||
      baseCode === "password_length_too_short" ||
      baseCode === "password_too_short"
    ) {
      return "Use a longer password (at least 8 characters).";
    }

    if (baseCode === "form_password_not_strong_enough") {
      const base = "That password is not strong enough. Make it longer, or mix letters, numbers and symbols.";
      return entry.zxcvbnSuggestion ? `${base} ${entry.zxcvbnSuggestion}` : base;
    }

    if (baseCode === "form_password_validation_failed") {
      return "That password does not meet the password requirements. Make it longer, or mix letters, numbers and symbols.";
    }

    if (baseCode === "form_password_matches_identifier") {
      return "Your password can't be your email address or username. Choose a different password.";
    }

    if (baseCode === "form_new_password_matches_current") {
      return "Your new password must be different from your current password.";
    }

    if (baseCode === "form_password_size_in_bytes_exceeded") {
      return "That password is too long. Choose a shorter one.";
    }

    if (baseCode === "form_username_invalid_character") {
      return "That username uses characters that are not allowed. Use letters, numbers, dots, dashes or underscores.";
    }

    if (baseCode === "form_username_invalid_length") {
      return "That username is too short or too long.";
    }

    if (baseCode === "form_username_needs_non_number_char") {
      return "Your username needs at least one letter, not only numbers.";
    }

    if (baseCode === "form_email_address_blocked") {
      if (action === "account") return "That email address can't be added to your account.";
      return "That email address can't be used to create an account.";
    }

    if (baseCode === "form_code_incorrect" || baseCode === "verification_invalid" || baseCode === "code_incorrect") {
      return "That verification code is incorrect.";
    }

    if (
      baseCode === "form_param_format_invalid" ||
      baseCode === "form_param_type_invalid" ||
      baseCode === "form_param_value_invalid" ||
      baseCode === "form_param_nil"
    ) {
      // The blamed parameter decides which field the message names. The
      // format code used to be answered with the email message even when
      // Clerk blamed the username.
      if (param === "username") return baseCode === "form_param_nil" ? "Enter your username." : "Enter a valid username.";
      if (param === "password") return "Enter a valid password.";
      if (param === "first_name") return "Enter your first name.";
      if (param === "last_name") return "Enter your last name.";
      if (param === "email_address" || param === null) {
        return baseCode === "form_param_nil" ? "Enter your email address." : "Enter a valid email address.";
      }
    }

    if (baseCode === "form_param_max_length_exceeded") {
      if (param === "username") return "That username is too long.";
      if (param === "password") return "That password is too long. Choose a shorter one.";
    }
  }

  // Message-only failures (a bare Error, or an SDK message with no code)
  // are matched on their words, as before.
  if (
    text.includes("form_param_format_invalid") ||
    text.includes("identifier_invalid") ||
    text.includes("email_address_invalid") ||
    (text.includes("email") && text.includes("invalid"))
  ) {
    return "Enter a valid email address.";
  }

  if (
    text.includes("identifier_not_found") ||
    text.includes("account_not_found") ||
    text.includes("couldn't find your account") ||
    text.includes("couldn't find your account")
  ) {
    return "We couldn't continue with that email. Check it or create an account.";
  }

  if (text.includes("form_password_incorrect") || text.includes("password_incorrect")) {
    return "That password is incorrect. Try again, or use an email code instead.";
  }

  if (text.includes("password_pwned") || text.includes("form_password_pwned") || text.includes("form_password_compromised")) {
    if (action === "sign-up" || action === "account") {
      return "That password appeared in a data breach and can't be used. Choose a different password.";
    }
    return "That password appeared in a data breach and can't be used. Reset it, or use an email code instead.";
  }

  if (
    text.includes("form_identifier_exists") ||
    text.includes("identifier_already_exists") ||
    text.includes("email_address_already_exists")
  ) {
    if (action === "account") return "That email address is already used by another account.";
    return "An account with that email already exists. Sign in instead.";
  }

  if (
    text.includes("form_password_length_too_short") ||
    text.includes("password_length_too_short") ||
    text.includes("password_too_short")
  ) {
    return "Use a longer password (at least 8 characters).";
  }

  if (
    text.includes("form_code_incorrect") ||
    text.includes("verification_invalid") ||
    text.includes("code_incorrect") ||
    (text.includes("code") && (text.includes("incorrect") || text.includes("invalid")))
  ) {
    return "That verification code is incorrect.";
  }

  if (text.includes("expired")) {
    return "That code has expired. Request a new one.";
  }

  if (
    text.includes("too_many") ||
    text.includes("too many") ||
    text.includes("rate_limit") ||
    text.includes("rate limit") ||
    text.includes("thrott")
  ) {
    if (action === "resend") return "A code was sent very recently. Wait a minute, then tap Resend code.";
    return "Too many attempts. Please wait a moment and try again.";
  }

  const longMessage = clerkLongMessage(entries);
  if (longMessage) return longMessage;

  return genericMessage(action);
}
