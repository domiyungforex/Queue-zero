import Link from "next/link";
import {
  ADMIN_PAGE_SIZE,
  getBillingSummary,
  getPlansReference,
  listSubscriptions,
  SUBSCRIPTION_STATUSES,
  type Row,
} from "@/lib/admin/queries";
import { formatAdminDate, formatAdminNumber, formatMoneyMinor, parsePageParam } from "@/lib/admin/format";
import { AdminTable, PageHead, Pager, StatCards, StatusBadge } from "../ui";
import { BillingNav } from "./billing-nav";
import styles from "../admin.module.css";

export const dynamic = "force-dynamic";

function str(row: Row, key: string): string | null {
  const value = row[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

function minor(row: Row, key: string): number | null {
  const value = row[key];
  return typeof value === "number" ? value : null;
}

export default async function AdminBillingPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; page?: string }>;
}) {
  const params = await searchParams;
  const status = typeof params.status === "string" ? params.status : "";
  const page = parsePageParam(params.page);
  const [subscriptions, plans, summary] = await Promise.all([
    listSubscriptions({ status, page }),
    getPlansReference(),
    getBillingSummary(),
  ]);

  return (
    <>
      <PageHead
        eyebrow="Platform Admin"
        title="Billing"
        subtitle="Subscriptions, plans, money movement and payouts across the platform."
      />
      <BillingNav active="overview" />

      <StatCards
        label="Billing summary"
        items={[
          { label: "Active subscriptions", value: formatAdminNumber(summary.activeSubscriptions) },
          { label: "Revenue (confirmed student payments)", value: formatMoneyMinor(summary.revenueMinor, "NGN") },
          { label: "Assignment payments received", value: formatMoneyMinor(summary.paidPaymentsMinor, "NGN") },
          { label: "Pending withdrawals", value: formatAdminNumber(summary.pendingWithdrawals) },
        ]}
      />

      <section className={styles.panel} aria-label="Subscriptions">
        <h2 className={styles.panelTitle}>Subscriptions</h2>
        <p className={styles.panelSub}>
          {subscriptions === null
            ? "One subscription record per organisation."
            : `${subscriptions.total} subscription record${subscriptions.total === 1 ? "" : "s"}.`}
        </p>
        <form className={styles.searchRow} method="get" action="/admin/billing">
          <select className={styles.select} name="status" defaultValue={status} aria-label="Filter subscriptions by status">
            <option value="">Any status</option>
            {SUBSCRIPTION_STATUSES.map((value) => (
              <option key={value} value={value}>
                {value.replace("_", " ")}
              </option>
            ))}
          </select>
          <button className={styles.searchButton} type="submit">
            Filter
          </button>
        </form>
        <AdminTable
          rows={subscriptions ? subscriptions.rows : null}
          emptyText="No subscriptions match this filter."
          errorText="Subscriptions could not be loaded right now."
          columns={[
            {
              key: "organisationName",
              label: "Organisation",
              render: (row) =>
                str(row, "business_id") ? (
                  <Link href={`/admin/organisations/${str(row, "business_id")}`}>{row.organisationName ?? "Organisation"}</Link>
                ) : (
                  "—"
                ),
            },
            { key: "plan", label: "Plan", render: (row) => <span className={styles.badge}>{str(row, "plan") ?? "—"}</span> },
            { key: "status", label: "Status", render: (row) => <StatusBadge value={str(row, "status")} /> },
            { key: "provider", label: "Provider", render: (row) => str(row, "provider") ?? "—" },
            {
              key: "current_period_end",
              label: "Period ends",
              render: (row) => formatAdminDate(str(row, "current_period_end")),
            },
            { key: "updated_at", label: "Updated", render: (row) => formatAdminDate(str(row, "updated_at")) },
          ]}
        />
        {subscriptions ? (
          <Pager
            basePath="/admin/billing"
            params={{ status }}
            page={page}
            total={subscriptions.total}
            pageSize={ADMIN_PAGE_SIZE}
          />
        ) : null}
      </section>

      <section className={styles.panel} aria-label="Plans reference">
        <h2 className={styles.panelTitle}>Plans and prices</h2>
        <p className={styles.panelSub}>The plan catalogue and the prices attached to each plan.</p>
        {plans === null ? (
          <p className={styles.empty}>Plans could not be loaded right now.</p>
        ) : plans.length === 0 ? (
          <p className={styles.empty}>No plans defined yet.</p>
        ) : (
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>Plan</th>
                  <th>Code</th>
                  <th>Active</th>
                  <th>Prices</th>
                </tr>
              </thead>
              <tbody>
                {plans.map((plan) => (
                  <tr key={str(plan, "id") ?? str(plan, "code") ?? "plan"}>
                    <td>{str(plan, "name") ?? "Plan"}</td>
                    <td>{str(plan, "code") ?? "—"}</td>
                    <td>{plan.is_active === true ? "Yes" : plan.is_active === false ? "No" : "—"}</td>
                    <td>
                      {plan.prices.length === 0
                        ? "—"
                        : plan.prices
                            .map(
                              (price) =>
                                `${formatMoneyMinor(minor(price, "amount_minor"), str(price, "currency"))} / ${str(price, "interval") ?? ""}${price.is_active === false ? " (inactive)" : ""}`,
                            )
                            .join(", ")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
