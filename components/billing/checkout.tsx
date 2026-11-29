"use client";

import Link from "next/link";
import { useState } from "react";
import { ArrowLeft, Check, CreditCard, Landmark, LockKeyhole, Phone } from "lucide-react";
import { startCheckout } from "@/app/dashboard/billing/actions";
import { useToast } from "@/components/ui/toast";
import { captureAnalytics } from "@/lib/analytics/client";
import { ANALYTICS_EVENTS } from "@/lib/analytics/events";
import type { Plan } from "@/lib/paystack/plans";

// Paystack's inline script (https://js.paystack.co/v1/inline.js) ships no
// TypeScript types, so this is the minimal external surface we rely on.
// resumeTransaction continues a transaction our server already initialized,
// which keeps the amount, plan and reference server-controlled.
type PaystackPopInstance = {
  resumeTransaction: (
    accessCode: string,
    callbacks: {
      onSuccess?: (transaction: { reference: string }) => void;
      onCancel?: () => void;
      onError?: (error: { message?: string }) => void;
    },
  ) => void;
};

declare global {
  interface Window {
    PaystackPop?: new () => PaystackPopInstance;
  }
}

let paystackScript: Promise<void> | null = null;

function loadPaystackScript(): Promise<void> {
  if (typeof window !== "undefined" && window.PaystackPop) return Promise.resolve();
  paystackScript ??= new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://js.paystack.co/v1/inline.js";
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("Paystack script failed to load"));
    document.head.appendChild(script);
  });
  return paystackScript;
}

const GRADIENT = "linear-gradient(135deg,#ff6b2b 0%,#ff4765 100%)";

export function Checkout({
  plan,
  planName,
  workspaceName,
  email,
  currency,
  monthlyAmount,
  annualAmount,
  included,
  isFeatured,
  annualAvailable,
  initialInterval,
  publicKey,
}: {
  plan: Plan;
  planName: string;
  workspaceName: string;
  email: string;
  currency: string;
  /** Major units (e.g. 7500 for NGN 7,500), read back from Paystack's plan. */
  monthlyAmount: number;
  /** Major units, display only until annual Paystack plans are configured. */
  annualAmount: number;
  included: string[];
  isFeatured: boolean;
  annualAvailable: boolean;
  initialInterval: "monthly" | "annual";
  /** NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY; inline modal is skipped when unset. */
  publicKey: string | null;
}) {
  const toast = useToast();
  const [interval, setInterval] = useState<"monthly" | "annual">(initialInterval);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const amount = interval === "annual" ? annualAmount : monthlyAmount;
  const formatted = new Intl.NumberFormat("en", {
    style: "currency",
    currency,
    maximumFractionDigits: 0,
  }).format(amount);

  async function pay() {
    setBusy(true);
    setError(null);
    try {
      const r = await startCheckout(plan, interval);
      if (!r.url) {
        setBusy(false);
        setError(r.error ?? "Checkout unavailable.");
        return;
      }
      captureAnalytics(ANALYTICS_EVENTS.checkoutStarted, { plan_tier: plan });

      if (publicKey && r.accessCode) {
        try {
          await loadPaystackScript();
          if (!window.PaystackPop) throw new Error("Paystack inline unavailable");
          const popup = new window.PaystackPop();
          popup.resumeTransaction(r.accessCode, {
            onSuccess: (transaction) => {
              // The browser callback is never trusted on its own: the
              // server re-verifies this reference with Paystack before
              // the subscription changes (the webhook does the same).
              // Full-page navigation is required: /api/billing/verify is
              // a route handler that verifies, then redirects to billing.
              // eslint-disable-next-line @next/next/no-location-assign-relative-destination
              location.assign(
                `/api/billing/verify?reference=${encodeURIComponent(transaction.reference)}`,
              );
            },
            onCancel: () => {
              setBusy(false);
              toast.info("Checkout closed. Your current plan has not changed.");
            },
            onError: () => {
              location.assign(r.url!);
            },
          });
          return;
        } catch {
          // Inline could not start (script blocked, popup unavailable):
          // fall through to the hosted checkout URL for the same
          // server-initialized transaction.
          location.assign(r.url);
          return;
        }
      }

      location.assign(r.url);
    } catch {
      setBusy(false);
      setError("Connection interrupted. Please try again.");
    }
  }

  return (
    <div>
      <Link
        href="/dashboard/billing"
        className="mb-5 inline-flex min-h-10 items-center gap-2 text-sm font-semibold text-neutral-600 hover:text-[#111318]"
      >
        <ArrowLeft size={16} aria-hidden="true" />
        Back to plans
      </Link>

      <section className="rounded-[28px] border border-[#f3e0d3] bg-[#fffaf7] p-5 sm:p-8" aria-label="Checkout">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <span className="text-2xl font-extrabold tracking-tight text-[#111318]">TuRnMaRk</span>
          <ol className="flex items-center gap-2 text-xs font-semibold" aria-label="Checkout progress">
            <li className="flex items-center gap-1.5 text-[#111318]">
              <span
                className="grid size-5 place-items-center rounded-full text-white"
                style={{ background: GRADIENT }}
              >
                <Check size={12} aria-hidden="true" />
              </span>
              Plan
            </li>
            <li aria-hidden="true" className="h-px w-6 bg-[#e8d5c8]" />
            <li className="flex items-center gap-1.5 text-[#111318]" aria-current="step">
              <span className="grid size-5 place-items-center rounded-full border-2 border-[#ff6b2b] bg-white">
                <span className="size-2 rounded-full" style={{ background: GRADIENT }} />
              </span>
              Payment
            </li>
            <li aria-hidden="true" className="h-px w-6 bg-[#e8d5c8]" />
            <li className="flex items-center gap-1.5 text-neutral-400">
              <span className="grid size-5 place-items-center rounded-full border-2 border-[#e8d5c8] bg-white" />
              Done
            </li>
          </ol>
        </div>

        <h1 className="mt-7 text-3xl font-bold tracking-tight text-[#111318]">Complete your upgrade</h1>

        <div className="mt-8 grid items-start gap-6 lg:grid-cols-2">
          <article
            className={`rounded-3xl bg-white p-6 shadow-[0_10px_32px_rgba(24,29,73,0.06)] ${
              isFeatured ? "border-2 border-[#ff6b2b]" : "border border-[#f0e4da]"
            }`}
            aria-label="Order summary"
          >
            <h2 className="text-xs font-bold uppercase tracking-wider text-neutral-500">Order summary</h2>
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <span
                className="rounded-full px-3 py-1 text-xs font-bold text-white"
                style={{ background: GRADIENT }}
              >
                {planName}
              </span>
              {isFeatured ? (
                <span className="rounded-full bg-[#ffe0d3] px-3 py-1 text-xs font-bold text-[#a63507]">
                  RECOMMENDED
                </span>
              ) : null}
            </div>

            <p className="mt-4 text-4xl font-extrabold tracking-tight text-[#111318]">
              {formatted}
              <span className="ml-1 text-base font-medium text-neutral-500">
                / {interval === "annual" ? "year" : "month"}
              </span>
            </p>

            <div
              role="group"
              aria-label="Billing interval"
              className="mt-5 inline-flex rounded-xl border border-black/10 bg-white p-1"
            >
              <button
                type="button"
                aria-pressed={interval === "monthly"}
                onClick={() => setInterval("monthly")}
                className={`min-h-10 rounded-lg px-4 text-sm font-semibold transition ${
                  interval === "monthly"
                    ? "bg-[#ff6b2b] text-white shadow-[0_8px_20px_rgba(255,107,43,0.35)]"
                    : "text-neutral-700 hover:bg-neutral-100"
                }`}
              >
                Monthly
              </button>
              <button
                type="button"
                aria-pressed={interval === "annual"}
                disabled={!annualAvailable}
                onClick={() => setInterval("annual")}
                className={`min-h-10 rounded-lg px-4 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-60 ${
                  interval === "annual"
                    ? "bg-[#ff6b2b] text-white shadow-[0_8px_20px_rgba(255,107,43,0.35)]"
                    : "text-neutral-700 hover:bg-neutral-100"
                }`}
              >
                Annual
                <span
                  className={`ml-2 rounded-full px-2 py-0.5 text-[11px] font-bold ${
                    interval === "annual" ? "bg-white/25 text-white" : "bg-[#ffe0d3] text-[#a63507]"
                  }`}
                >
                  {annualAvailable ? "15% off" : "Coming soon"}
                </span>
              </button>
            </div>
            {interval === "annual" ? (
              <p className="mt-3 text-sm text-neutral-500">Billed annually. Your plan renews once a year.</p>
            ) : null}

            <div className="mt-6 flex items-center justify-between border-t border-[#f0e4da] pt-4 text-sm">
              <span className="text-neutral-500">Workspace</span>
              <strong className="text-[#111318]">{workspaceName}</strong>
            </div>

            <h3 className="mt-6 text-sm font-bold text-[#111318]">What&rsquo;s included</h3>
            <ul className="mt-3 grid gap-2.5">
              {included.map((item) => (
                <li key={item} className="flex items-center gap-2.5 text-sm text-neutral-700">
                  <span
                    className="grid size-5 shrink-0 place-items-center rounded-full text-white"
                    style={{ background: GRADIENT }}
                  >
                    <Check size={12} aria-hidden="true" />
                  </span>
                  {item}
                </li>
              ))}
            </ul>
          </article>

          <article
            className="rounded-3xl border border-[#f0e4da] bg-white p-6 shadow-[0_10px_32px_rgba(24,29,73,0.06)]"
            aria-label="Payment method"
          >
            <h2 className="text-lg font-bold text-[#111318]">Payment method</h2>

            <label className="mt-5 block text-sm font-semibold text-[#111318]" htmlFor="checkout-email">
              Email
            </label>
            <input
              id="checkout-email"
              type="email"
              value={email}
              readOnly
              className="mt-2 min-h-12 w-full rounded-xl border border-black/10 bg-[#fffaf7] px-4 text-sm text-neutral-700"
            />
            <p className="mt-2 text-xs text-neutral-500">
              Receipts and subscription notices go to your account email.
            </p>

            <div className="mt-6 flex flex-wrap gap-2" aria-label="Ways to pay">
              <span className="inline-flex items-center gap-2 rounded-xl border border-[#ff6b2b] bg-[#fff3ed] px-3.5 py-2.5 text-sm font-semibold text-[#111318]">
                <CreditCard size={16} aria-hidden="true" />
                Card
              </span>
              <span className="inline-flex items-center gap-2 rounded-xl border border-black/10 px-3.5 py-2.5 text-sm font-semibold text-neutral-600">
                <Landmark size={16} aria-hidden="true" />
                Bank transfer
              </span>
              <span className="inline-flex items-center gap-2 rounded-xl border border-black/10 px-3.5 py-2.5 text-sm font-semibold text-neutral-600">
                <Phone size={16} aria-hidden="true" />
                USSD
              </span>
            </div>
            <p className="mt-2 text-xs text-neutral-500">
              Choose card, transfer or USSD inside the secure Paystack window.
            </p>

            {error ? (
              <p role="alert" className="mt-5 rounded-xl border border-[#ffd2bf] bg-[#fff0e8] px-4 py-3 text-sm font-medium text-[#a63507]">
                {error}
              </p>
            ) : null}

            <button
              type="button"
              disabled={busy}
              onClick={() => void pay()}
              className="mt-6 min-h-14 w-full rounded-2xl text-base font-bold text-white shadow-[0_13px_28px_rgba(255,71,101,0.25)] transition hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-60"
              style={{ background: GRADIENT }}
            >
              {busy ? "Opening secure payment…" : `Pay ${formatted}`}
            </button>

            <p className="mt-4 flex items-center justify-center gap-1.5 text-xs font-medium text-neutral-500">
              <LockKeyhole size={14} aria-hidden="true" />
              Secured by Paystack
            </p>
            <p className="mt-2 text-center text-xs text-neutral-500">
              You can cancel anytime. Your plan renews {interval === "annual" ? "annually" : "monthly"}.
            </p>
          </article>
        </div>
      </section>
    </div>
  );
}
