// Maps a school_attend_accountless RPC failure to a student-facing result.
//
// The RPC reports every expected outcome (closed session, duplicate,
// submission limit, not registered, name mismatch) as a structured
// { ok: false, status, message } result, so an RPC-level error here means
// something the function itself did not handle: a raised exception or a
// database error. Those used to collapse into one generic sentence that
// blamed the student's connection, and the real error was only logged
// outside production, so genuine failures in live classes were impossible
// to diagnose. This mapper follows the same code-first approach as the
// auth error mapper in lib/auth/ui.ts: name what can be named truthfully,
// and keep a fallback that does not guess at a cause for the rest.

export type AttendanceRpcError = {
  code?: string | null;
  message?: string | null;
};

export type AttendanceRpcErrorResult = {
  status: string;
  message: string;
};

// A raised exception message is only shown to the student when it reads
// like a plain sentence the database function wrote for them: single line,
// bounded length, no URLs or structured payloads.
function safeServerMessage(message: string | null | undefined): string {
  if (!message) return "";
  const single = message.replace(/\s+/g, " ").trim();
  if (single.length < 8 || single.length > 240) return "";
  if (/https?:\/\//i.test(single) || /[{}<>]/.test(single)) return "";
  return single;
}

export function attendanceRpcErrorResult(
  error: AttendanceRpcError,
  context: { sentLocation: boolean },
): AttendanceRpcErrorResult {
  const code = error.code ?? "";
  const rawMessage = error.message ?? "";

  // PostgREST could not find the function signature the client called. When
  // a location was sent, the database predates the location parameters, so
  // the reading the student captured cannot be stored at all.
  if (code === "PGRST202" || rawMessage.includes("schema cache")) {
    return context.sentLocation
      ? { status: "UNAVAILABLE", message: "Your location was read, but attendance could not store it. Attendance was not recorded." }
      : { status: "UNAVAILABLE", message: "Attendance could not be stored. Attendance was not recorded. Please tell your lecturer." };
  }

  switch (code) {
    case "42501":
      // The function raises this when the session in the QR token does not
      // exist for the organisation, for example after the session was
      // removed or the QR was printed for a different class.
      return { status: "CLOSED", message: "This attendance session could not be found. Scan the current classroom QR and try again." };
    case "22023": {
      // The function raises this code with its own student-safe wording
      // (for example "Invalid attendance request"); surface it when it is a
      // plain sentence, otherwise fall back to a truthful summary.
      const safe = safeServerMessage(rawMessage);
      return { status: "INVALID", message: safe || "Attendance is closed or the details submitted were not valid." };
    }
    case "23505":
      // A uniqueness constraint caught a second record the function's own
      // duplicate check did not see first, for example two submissions
      // racing on different devices.
      return { status: "DUPLICATE", message: "Attendance has already been recorded for this session. If the register says otherwise, tell your lecturer." };
    case "23503":
      return { status: "UNAVAILABLE", message: "Your attendance could not be matched to this class register. Please tell your lecturer so it can be checked." };
    case "23514":
      return { status: "INVALID", message: "The attendance details were not accepted. Check your name and matric number, then try again." };
    case "57014":
      return { status: "UNAVAILABLE", message: "The attendance server took too long to respond. Please try again." };
    default:
      return { status: "UNAVAILABLE", message: "Attendance could not be recorded. Please try again, and tell your lecturer if it keeps happening." };
  }
}
