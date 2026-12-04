import { describe, expect, it } from "vitest";
import { attendanceRpcErrorResult } from "@/lib/school-student/attendance-errors";

describe("attendance RPC error mapping", () => {
  it("names the location storage problem when a location was sent to an outdated database", () => {
    const result = attendanceRpcErrorResult(
      { code: "PGRST202", message: "Could not find the function in the schema cache" },
      { sentLocation: true },
    );
    expect(result.status).toBe("UNAVAILABLE");
    expect(result.message).toMatch(/location was read, but attendance could not store it/i);
  });

  it("names the storage problem without blaming location when none was sent", () => {
    const result = attendanceRpcErrorResult({ code: "PGRST202" }, { sentLocation: false });
    expect(result.status).toBe("UNAVAILABLE");
    expect(result.message).toMatch(/could not be stored/i);
    expect(result.message).not.toMatch(/connection/i);
  });

  it("tells the student to rescan when the session cannot be found", () => {
    const result = attendanceRpcErrorResult({ code: "42501", message: "Class unavailable" }, { sentLocation: true });
    expect(result.status).toBe("CLOSED");
    expect(result.message).toMatch(/could not be found/i);
    expect(result.message).toMatch(/scan the current classroom QR/i);
  });

  it("surfaces the function's own wording for an invalid request", () => {
    const result = attendanceRpcErrorResult({ code: "22023", message: "Invalid attendance request" }, { sentLocation: false });
    expect(result.status).toBe("INVALID");
    expect(result.message).toBe("Invalid attendance request");
  });

  it("does not surface a structured or linked database message to the student", () => {
    const result = attendanceRpcErrorResult(
      { code: "22023", message: "see https://example.invalid/details {internal}" },
      { sentLocation: false },
    );
    expect(result.status).toBe("INVALID");
    expect(result.message).toMatch(/details submitted were not valid/i);
  });

  it("names a duplicate caught by a uniqueness constraint", () => {
    const result = attendanceRpcErrorResult(
      { code: "23505", message: "duplicate key value violates unique constraint" },
      { sentLocation: false },
    );
    expect(result.status).toBe("DUPLICATE");
    expect(result.message).toMatch(/already been recorded/i);
  });

  it("names a register matching problem for a foreign key failure", () => {
    const result = attendanceRpcErrorResult({ code: "23503" }, { sentLocation: false });
    expect(result.message).toMatch(/could not be matched to this class register/i);
  });

  it("names rejected details for a check constraint failure", () => {
    const result = attendanceRpcErrorResult({ code: "23514" }, { sentLocation: false });
    expect(result.status).toBe("INVALID");
    expect(result.message).toMatch(/check your name and matric number/i);
  });

  it("names a server timeout without blaming the student's connection", () => {
    const result = attendanceRpcErrorResult({ code: "57014", message: "canceling statement due to statement timeout" }, { sentLocation: true });
    expect(result.message).toMatch(/took too long/i);
    expect(result.message).not.toMatch(/your connection/i);
  });

  it("falls back without blaming the student's connection for unknown errors", () => {
    const result = attendanceRpcErrorResult({ code: "XX000", message: "internal error" }, { sentLocation: true });
    expect(result.status).toBe("UNAVAILABLE");
    expect(result.message).toMatch(/could not be recorded/i);
    expect(result.message).not.toMatch(/connection/i);
  });

  it("falls back for an error with no code at all", () => {
    const result = attendanceRpcErrorResult({}, { sentLocation: false });
    expect(result.status).toBe("UNAVAILABLE");
    expect(result.message).toMatch(/tell your lecturer/i);
  });
});
