import Link from "next/link";
import { redirect } from "next/navigation";
import { currentUser } from "@clerk/nextjs/server";
import { Checkout } from "@/components/billing/checkout";
import { PageHeading } from "@/components/ui/workspace";
import { requireBusinessMembership } from "@/lib/business/membership";
import { getBusinessDetails } from "@/lib/dashboard/data";
import { billingConfigured, getPaidPlan, paystackPlanConfigured, type PaystackPlanCode } from "@/lib/paystack/server";
import { PLAN_LIMITS, annualPrice, type Plan } from "@/lib/paystack/plans";
import { getCatalogPlans } from "@/lib/pricing/plans";

// Plans the billing page offers self-serve checkout for. ENTERPRISE and
// EDUCATION are contact-sales; FREE needs no checkout. PROFESSIONAL was
// retired on 2026-12-01 (renamed Enterprise, contact sales only).
const CHECKOUT_PLANS = ["STARTER", "EVENTS", "GROWTH", "BUSINESS"] as const;

export default async function CheckoutPage({
  searchParams,
}: {
  searchParams: Promise<{ plan?: string; interval?: string }>;
}) {
  await requireBusinessMembership();
  const params = await searchParams;
  const requested = params.plan?.toUpperCase() ?? "";

  if (requested === "ENTERPRISE" || requested === "EDUCATION") redirect("/contact");
  if (!(CHECKOUT_PLANS as readonly string[]).includes(requested)) redirect("/dashboard/billing");
  const plan = requested as (typeof CHECKOUT_PLANS)[number];

  const [business, catalog, user] = await Promise.all([getBusinessDetails(), getCatalogPlans(), currentUser()]);
  const catalogEntry = catalog.find((c) => c.code === plan);
  const planName = catalogEntry?.name ?? plan[0] + plan.slice(1).toLowerCase();

  const configured = billingConfigured();
  let monthlyAvailable = configured && paystackPlanConfigured(plan as PaystackPlanCode, "monthly");
  const annualAvailable = configured && paystackPlanConfigured(plan as PaystackPlanCode, "annual");

  // The amount charged is Paystack's own plan record (the checkout action
  // re-reads it at initialize time); the catalog is only a display fallback.
  let monthlyAmount: number | null = null;
  let currency = process.env.PAYSTACK_CURRENCY ?? "NGN";
  if (monthlyAvailable) {
    try {
      const paid = await getPaidPlan(plan as PaystackPlanCode, "monthly");
      monthlyAmount = paid.amount / 100;
      currency = paid.currency;
    } catch {
      monthlyAvailable = false;
    }
  }
  if (monthlyAmount === null) {
    const priceRow =
      catalogEntry?.prices.find((p) => p.provider === "paystack" && p.interval === "monthly") ??
      catalogEntry?.prices.find((p) => p.provider === "paystack") ??
      catalogEntry?.prices[0];
    if (priceRow && priceRow.amountMinor > 0) {
      monthlyAmount = Math.round(priceRow.amountMinor / 100);
      currency = priceRow.currency;
    }
  }

  if (business.subscription_tier === plan) {
    return (
      <>
        <PageHeading
          eyebrow="BILLING & PLANS"
          title="Complete your upgrade"
          description="Review your plan and pay securely without leaving Turnmark."
        />
        <section className="panel p-6" role="status">
          <h2 className="text-lg font-bold">You are already on the {planName} plan</h2>
          <p className="mt-2 text-sm text-neutral-500">
            This workspace already has an active {planName} plan, so there is nothing to check out.
          </p>
          <Link href="/dashboard/billing" className="button-secondary mt-5">
            Back to billing
          </Link>
        </section>
      </>
    );
  }

  if (!monthlyAvailable || monthlyAmount === null) {
    return (
      <>
        <PageHeading
          eyebrow="BILLING & PLANS"
          title="Complete your upgrade"
          description="Review your plan and pay securely without leaving Turnmark."
        />
        <section className="panel p-6" role="status">
          <h2 className="text-lg font-bold">{planName} is not yet available</h2>
          <p className="mt-2 text-sm text-neutral-500">
            Checkout for this plan has not been switched on yet. Your current plan has not changed.
          </p>
          <Link href="/dashboard/billing" className="button-secondary mt-5">
            Back to billing
          </Link>
        </section>
      </>
    );
  }

  const limits = PLAN_LIMITS[plan as Plan];
  const included = [
    limits.queues === null ? "Unlimited queues" : `${limits.queues} active ${limits.queues === 1 ? "queue" : "queues"}`,
    limits.locations === null
      ? "Unlimited locations"
      : `${limits.locations} ${limits.locations === 1 ? "location" : "locations"}`,
    limits.staff === null ? "Unlimited team members" : `${limits.staff} team members`,
    "QR joining & live tickets",
    "Bookings, attendance & analytics",
  ];

  return (
    <Checkout
      plan={plan as Plan}
      planName={planName}
      workspaceName={business.name}
      email={user?.primaryEmailAddress?.emailAddress ?? ""}
      currency={currency}
      monthlyAmount={monthlyAmount}
      annualAmount={annualPrice(monthlyAmount)}
      included={included}
      isFeatured={catalogEntry?.isFeatured ?? plan === "STARTER"}
      annualAvailable={annualAvailable}
      initialInterval={params.interval === "annual" && annualAvailable ? "annual" : "monthly"}
      publicKey={process.env.NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY || null}
    />
  );
}
