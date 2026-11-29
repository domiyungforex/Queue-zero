"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, CheckCircle2, X } from "lucide-react";
import {
  createToastRecord,
  dismissToast,
  enqueueToast,
  type ToastAction,
  type ToastInput,
  type ToastRecord,
} from "@/lib/ui/toast-store";

export interface ToastOptions {
  description?: string;
  /** Milliseconds before auto-dismiss; defaults per kind (success 4s, info 5s, error 6s). */
  duration?: number;
  action?: ToastAction;
}

export interface ToastApi {
  success: (message: string, opts?: ToastOptions) => number;
  error: (message: string, opts?: ToastOptions) => number;
  info: (message: string, opts?: ToastOptions) => number;
  dismiss: (id: number) => void;
}

const ToastContext = createContext<ToastApi | null>(null);

/**
 * Components rendered outside the provider (unit tests, isolated embeds)
 * degrade to a no-op instead of throwing, so wiring a toast into a component
 * never becomes a hard dependency on tree position.
 */
const noopToastApi: ToastApi = {
  success: () => 0,
  error: () => 0,
  info: () => 0,
  dismiss: () => undefined,
};

export function useToast(): ToastApi {
  return useContext(ToastContext) ?? noopToastApi;
}

/** Inline Info icon — lucide-react's `Info` export breaks TSC in this project (see feedback-notice). */
function InfoIcon({ size = 18 }: { size?: number }) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="10" />
      <path d="M12 16v-4" />
      <path d="M12 8h.01" />
    </svg>
  );
}

function ToastCard({ toast, onDismiss }: { toast: ToastRecord; onDismiss: (id: number) => void }) {
  const [paused, setPaused] = useState(false);
  const remainingRef = useRef(toast.duration);
  const startedAtRef = useRef(0);

  useEffect(() => {
    if (paused) return;
    startedAtRef.current = Date.now();
    const timer = window.setTimeout(() => onDismiss(toast.id), remainingRef.current);
    return () => {
      window.clearTimeout(timer);
      remainingRef.current = Math.max(0, remainingRef.current - (Date.now() - startedAtRef.current));
    };
  }, [paused, toast.id, onDismiss]);

  return (
    <div
      className={`toast-card toast-${toast.kind}`}
      role={toast.kind === "error" ? "alert" : "status"}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <span className="toast-icon" aria-hidden="true">
        {toast.kind === "success" ? (
          <CheckCircle2 size={18} />
        ) : toast.kind === "error" ? (
          <AlertCircle size={18} />
        ) : (
          <InfoIcon size={18} />
        )}
      </span>
      <div className="toast-body">
        <p className="toast-message">{toast.message}</p>
        {toast.description ? <p className="toast-description">{toast.description}</p> : null}
        {toast.action ? (
          <button
            type="button"
            className="toast-action"
            onClick={() => {
              toast.action?.onClick();
              onDismiss(toast.id);
            }}
          >
            {toast.action.label}
          </button>
        ) : null}
      </div>
      <button
        type="button"
        className="toast-close"
        aria-label="Dismiss notification"
        onClick={() => onDismiss(toast.id)}
      >
        <X size={15} aria-hidden="true" />
      </button>
    </div>
  );
}

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<ToastRecord[]>([]);
  const nextIdRef = useRef(1);

  const dismiss = useCallback((id: number) => {
    setToasts((current) => dismissToast(current, id));
  }, []);

  const push = useCallback((input: ToastInput): number => {
    const id = nextIdRef.current;
    nextIdRef.current += 1;
    const record = createToastRecord(id, input);
    setToasts((current) => enqueueToast(current, record));
    return id;
  }, []);

  const api = useMemo<ToastApi>(
    () => ({
      success: (message, opts) => push({ kind: "success", message, ...opts }),
      error: (message, opts) => push({ kind: "error", message, ...opts }),
      info: (message, opts) => push({ kind: "info", message, ...opts }),
      dismiss,
    }),
    [push, dismiss],
  );

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div className="toast-viewport">
        {toasts.map((toast) => (
          <ToastCard key={toast.id} toast={toast} onDismiss={dismiss} />
        ))}
      </div>
    </ToastContext.Provider>
  );
}
