import { FilterChips } from "../ui";

export function BillingNav({
  active,
}: {
  active: "overview" | "ledger" | "credits" | "payments" | "payouts";
}) {
  return (
    <FilterChips
      label="Billing sections"
      items={[
        { label: "Subscriptions and plans", href: "/admin/billing", active: active === "overview" },
        { label: "Ledger", href: "/admin/billing/ledger", active: active === "ledger" },
        { label: "Credit transactions", href: "/admin/billing/credits", active: active === "credits" },
        { label: "Assignment payments", href: "/admin/billing/payments", active: active === "payments" },
        { label: "Payouts and withdrawals", href: "/admin/billing/payouts", active: active === "payouts" },
      ]}
    />
  );
}
