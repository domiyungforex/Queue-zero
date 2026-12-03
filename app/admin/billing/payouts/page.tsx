import {
  ADMIN_PAGE_SIZE,
  listPayoutAccounts,
  listWithdrawals,
  WITHDRAWAL_STATUSES,
  type Row,
} from "@/lib/admin/queries";
import { formatAdminDate, formatMoneyMinor, parsePageParam } from "@/lib/admin/format";
import { AdminTable, PageHead, Pager, StatusBadge } from "../../ui";
import { BillingNav } from "../billing-nav";
import styles from "../../admin.module.css";

export const dynamic = "force-dynamic";

function str(row: Row, key: string): string | null {
  const value = row[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

export default async function AdminPayoutsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; page?: string }>;
}) {
  const params = await searchParams;
  const status = typeof params.status === "string" ? params.status : "";
  const page = parsePageParam(params.page);
  const [withdrawals, accounts] = await Promise.all([
    listWithdrawals({ status, page }),
    listPayoutAccounts(),
  ]);

  return (
    <>
      <PageHead
        eyebrow="Platform Admin"
        title="Payouts and withdrawals"
        subtitle="Bank accounts on file and every withdrawal request, with its status."
      />
      <BillingNav active="payouts" />

      <section className={styles.panel} aria-label="Withdrawal requests">
        <h2 className={styles.panelTitle}>Withdrawal requests</h2>
        <p className={styles.panelSub}>
          {withdrawals === null
            ? "Requests from lecturers and organisations."
            : `${withdrawals.total} request${withdrawals.total === 1 ? "" : "s"}, newest first.`}
        </p>
        <form className={styles.searchRow} method="get" action="/admin/billing/payouts">
          <select className={styles.select} name="status" defaultValue={status} aria-label="Filter withdrawals by status">
            <option value="">Any status</option>
            {WITHDRAWAL_STATUSES.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
          <button className={styles.searchButton} type="submit">
            Filter
          </button>
        </form>
        <AdminTable
          rows={withdrawals ? withdrawals.rows : null}
          emptyText="No withdrawal requests match this filter."
          errorText="Withdrawal requests could not be loaded right now."
          columns={[
            { key: "organisationName", label: "Organisation", render: (row) => row.organisationName ?? "—" },
            {
              key: "amount_minor",
              label: "Amount",
              render: (row) =>
                formatMoneyMinor(typeof row.amount_minor === "number" ? row.amount_minor : null, str(row, "currency")),
            },
            { key: "status", label: "Status", render: (row) => <StatusBadge value={str(row, "status")} /> },
            { key: "reviewed_at", label: "Reviewed", render: (row) => formatAdminDate(str(row, "reviewed_at")) },
            { key: "paid_at", label: "Paid", render: (row) => formatAdminDate(str(row, "paid_at")) },
            { key: "created_at", label: "Requested", render: (row) => formatAdminDate(str(row, "created_at")) },
          ]}
        />
        {withdrawals ? (
          <Pager
            basePath="/admin/billing/payouts"
            params={{ status }}
            page={page}
            total={withdrawals.total}
            pageSize={ADMIN_PAGE_SIZE}
          />
        ) : null}
      </section>

      <section className={styles.panel} aria-label="Payout bank accounts">
        <h2 className={styles.panelTitle}>Payout bank accounts</h2>
        <p className={styles.panelSub}>Account numbers are shown masked, as stored.</p>
        <AdminTable
          rows={accounts}
          emptyText="No payout bank accounts on file."
          errorText="Payout accounts could not be loaded right now."
          columns={[
            { key: "organisationName", label: "Organisation", render: (row) => row.organisationName ?? "—" },
            { key: "bank_name", label: "Bank", render: (row) => str(row, "bank_name") ?? "—" },
            { key: "account_name", label: "Account name", render: (row) => str(row, "account_name") ?? "—" },
            {
              key: "account_number_last4",
              label: "Account",
              render: (row) => (str(row, "account_number_last4") ? `•••• ${str(row, "account_number_last4")}` : "—"),
            },
            {
              key: "verified",
              label: "Verified",
              render: (row) => (row.verified === true ? "Yes" : row.verified === false ? "No" : "—"),
            },
            { key: "created_at", label: "Added", render: (row) => formatAdminDate(str(row, "created_at")) },
          ]}
        />
      </section>
    </>
  );
}
