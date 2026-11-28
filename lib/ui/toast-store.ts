/**
 * Pure queue logic for the unified toast system (components/ui/toast.tsx).
 * Kept free of React so the cap, dismissal and auto-dismiss durations can be
 * unit-tested directly. The provider owns timers and rendering; this module
 * owns the bookkeeping: ids, per-kind default durations and the stack cap.
 */

export type ToastKind = "success" | "error" | "info";

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastInput {
  kind: ToastKind;
  message: string;
  description?: string;
  /** Milliseconds before auto-dismiss. Defaults per kind (see toastDuration). */
  duration?: number;
  action?: ToastAction;
}

export interface ToastRecord {
  id: number;
  kind: ToastKind;
  message: string;
  description?: string;
  duration: number;
  action?: ToastAction;
}

/** Maximum number of toasts visible at once; older ones are dropped. */
export const TOAST_LIMIT = 3;

/** Auto-dismiss defaults: success 4s, info 5s, error 6s (errors linger). */
export function toastDuration(kind: ToastKind): number {
  switch (kind) {
    case "error":
      return 6000;
    case "success":
      return 4000;
    default:
      return 5000;
  }
}

export function createToastRecord(id: number, input: ToastInput): ToastRecord {
  return {
    id,
    kind: input.kind,
    message: input.message,
    description: input.description,
    duration: input.duration ?? toastDuration(input.kind),
    action: input.action,
  };
}

/** Append a toast, dropping the oldest entries beyond TOAST_LIMIT. */
export function enqueueToast(toasts: ToastRecord[], record: ToastRecord): ToastRecord[] {
  return [...toasts, record].slice(-TOAST_LIMIT);
}

export function dismissToast(toasts: ToastRecord[], id: number): ToastRecord[] {
  return toasts.filter((toast) => toast.id !== id);
}
