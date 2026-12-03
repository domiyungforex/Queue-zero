import { ADMIN_PAGE_SIZE, listCreditTransactions, type Row } from "@/lib/admin/queries";
import { formatAdminDate, parsePageParam } from "@/lib/admin/format";
import { AdminTable, PageHead, Pager } from "../../ui";
import { BillingNav } from "../billing-nav";
import styles from "../../admin.module.css";

export const dynamic = "force-dynamic";

function str(row: Row, key: string): string | null {
  const value = row[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

function num(row: Row, key: string): string {
  const value = row[key];
  return typeof value === "number" ? String(value) : "—";
}

export default async function AdminCreditsPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string }>;
}) {
  const params = await searchParams;
  const page = parsePageParam(params.page);
  const result = await listCreditTransactions({ page });

  return (
    <>
      <PageHead
        eyebrow="Platform Admin"
        title="Credit transactions"
        subtitle={
          result === null
            ? "Student credit balance movements."
            : `${result.total} credit transaction${result.total === 1 ? "" : "s"}, newest first.`
        }
      />
      <BillingNav active="credits" />

      <section className={styles.panel}>
        <AdminTable
          rows={result ? result.rows : null}
          emptyText="No credit transactions recorded yet."
          errorText="Credit transactions could not be loaded right now."
          columns={[
            { key: "studentName", label: "Student", render: (row) => row.studentName ?? "Student" },
            { key: "reason", label: "Reason", render: (row) => str(row, "reason") ?? "—" },
            { key: "organisationName", label: "Organisation", render: (row) => row.organisationName ?? "—" },
            {
              key: "transaction_type",
              label: "Type",
              render: (row) => (str(row, "transaction_type") ?? "—").replaceAll("_", " "),
            },
            { key: "delta", label: "Change", render: (row) => num(row, "delta") },
            {
              key: "balance",
              label: "Balance",
              render: (row) => `${num(row, "previous_balance")} → ${num(row, "new_balance")}`,
            },
            { key: "created_at", label: "Recorded", render: (row) => formatAdminDate(str(row, "created_at")) },
          ]}
        />
        {result ? (
          <Pager basePath="/admin/billing/credits" params={{}} page={page} total={result.total} pageSize={ADMIN_PAGE_SIZE} />
        ) : null}
      </section>
    </>
  );
}
