import {
  ADMIN_PAGE_SIZE,
  ASSIGNMENT_PAYMENT_STATUSES,
  listAssignmentPayments,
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

export default async function AdminAssignmentPaymentsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; page?: string }>;
}) {
  const params = await searchParams;
  const status = typeof params.status === "string" ? params.status : "";
  const page = parsePageParam(params.page);
  const result = await listAssignmentPayments({ status, page });

  return (
    <>
      <PageHead
        eyebrow="Platform Admin"
        title="Assignment payments"
        subtitle={
          result === null
            ? "Payments students made for assignment access."
            : `${result.total} assignment payment${result.total === 1 ? "" : "s"}, newest first.`
        }
      />
      <BillingNav active="payments" />

      <form className={styles.searchRow} method="get" action="/admin/billing/payments">
        <select className={styles.select} name="status" defaultValue={status} aria-label="Filter by status">
          <option value="">Any status</option>
          {ASSIGNMENT_PAYMENT_STATUSES.map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
        </select>
        <button className={styles.searchButton} type="submit">
          Filter
        </button>
      </form>

      <section className={styles.panel}>
        <AdminTable
          rows={result ? result.rows : null}
          emptyText="No assignment payments match this filter."
          errorText="Assignment payments could not be loaded right now."
          columns={[
            { key: "reference", label: "Reference", render: (row) => str(row, "reference") ?? "—" },
            { key: "organisationName", label: "Organisation", render: (row) => row.organisationName ?? "—" },
            { key: "fee_category", label: "Fee category", render: (row) => str(row, "fee_category") ?? "—" },
            {
              key: "amount_minor",
              label: "Amount",
              render: (row) =>
                formatMoneyMinor(typeof row.amount_minor === "number" ? row.amount_minor : null, str(row, "currency")),
            },
            { key: "status", label: "Status", render: (row) => <StatusBadge value={str(row, "status")} /> },
            { key: "paid_at", label: "Paid", render: (row) => formatAdminDate(str(row, "paid_at")) },
            { key: "created_at", label: "Recorded", render: (row) => formatAdminDate(str(row, "created_at")) },
          ]}
        />
        {result ? (
          <Pager
            basePath="/admin/billing/payments"
            params={{ status }}
            page={page}
            total={result.total}
            pageSize={ADMIN_PAGE_SIZE}
          />
        ) : null}
      </section>
    </>
  );
}
