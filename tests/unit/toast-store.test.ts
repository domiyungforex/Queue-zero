import { describe, expect, it } from "vitest";
import {
  TOAST_LIMIT,
  createToastRecord,
  dismissToast,
  enqueueToast,
  toastDuration,
  type ToastRecord,
} from "@/lib/ui/toast-store";

describe("toastDuration", () => {
  it("gives errors the longest dwell and success the shortest", () => {
    expect(toastDuration("success")).toBe(4000);
    expect(toastDuration("info")).toBe(5000);
    expect(toastDuration("error")).toBe(6000);
  });
});

describe("createToastRecord", () => {
  it("applies the per-kind default duration", () => {
    expect(createToastRecord(1, { kind: "success", message: "Saved." }).duration).toBe(4000);
    expect(createToastRecord(2, { kind: "error", message: "Failed." }).duration).toBe(6000);
  });

  it("keeps an explicit duration, description and action", () => {
    const action = { label: "View", onClick: () => undefined };
    const record = createToastRecord(3, {
      kind: "info",
      message: "Heads up.",
      description: "More detail.",
      duration: 9000,
      action,
    });
    expect(record).toMatchObject({ id: 3, kind: "info", duration: 9000, description: "More detail." });
    expect(record.action).toBe(action);
  });
});

describe("enqueueToast", () => {
  it("appends in order", () => {
    let toasts: ToastRecord[] = [];
    toasts = enqueueToast(toasts, createToastRecord(1, { kind: "success", message: "One" }));
    toasts = enqueueToast(toasts, createToastRecord(2, { kind: "info", message: "Two" }));
    expect(toasts.map((t) => t.id)).toEqual([1, 2]);
  });

  it("caps the stack at TOAST_LIMIT, dropping the oldest", () => {
    let toasts: ToastRecord[] = [];
    for (let id = 1; id <= TOAST_LIMIT + 2; id += 1) {
      toasts = enqueueToast(toasts, createToastRecord(id, { kind: "info", message: `Toast ${id}` }));
    }
    expect(toasts).toHaveLength(TOAST_LIMIT);
    expect(toasts.map((t) => t.id)).toEqual([3, 4, 5]);
  });
});

describe("dismissToast", () => {
  it("removes only the matching toast", () => {
    const toasts = [
      createToastRecord(1, { kind: "success", message: "One" }),
      createToastRecord(2, { kind: "error", message: "Two" }),
    ];
    expect(dismissToast(toasts, 1).map((t) => t.id)).toEqual([2]);
  });

  it("leaves the stack untouched for an unknown id", () => {
    const toasts = [createToastRecord(1, { kind: "success", message: "One" })];
    expect(dismissToast(toasts, 99)).toEqual(toasts);
  });
});
