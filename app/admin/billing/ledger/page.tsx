import { ADMIN_PAGE_SIZE, LEDGER_TYPES, listLedger, type Row } from "@/lib/admin/queries";
import { formatAdminDate, formatMoneyMinor, parsePageParam } from "@/lib/admin/format";
import { AdminTable, PageHead, Pager, StatusBadge } from "../../ui";
import { BillingNav } from "../billing-nav";
import styles from "../../admin.module.css";

export const dynamic = "force-dynamic";

function str(row: Row, key: string): string | null {
  const value = row[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

export default async function AdminLedgerPage({
  searchParams,
}: {
  searchParams: Promise<{ type?: string; page?: string }>;
}) {
  const params = await searchParams;
  const type = typeof params.type === "string" ? params.type : "";
  const page = parsePageParam(params.page);
  const result = await listLedger({ type, page });

  return (
    <>
      <PageHead
        eyebrow="Platform Admin"
        title="Financial ledger"
        subtitle={
          result === null
            ? "Every recorded money movement."
            : `${result.total} ledger entr${result.total === 1 ? "y" : "ies"}, newest first.`
        }
      />
      <BillingNav active="ledger" />

      <form className={styles.searchRow} method="get" action="/admin/billing/ledger">
        <select className={styles.select} name="type" defaultValue={type} aria-label="Filter by transaction type">
          <option value="">All types</option>
          {LEDGER_TYPES.map((value) => (
            <option key={value} value={value}>
              {value.replaceAll("_", " ")}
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
          emptyText="No ledger entries match this filter."
          errorText="Ledger entries could not be loaded right now."
          columns={[
            { key: "payment_reference", label: "Reference", render: (row) => str(row, "payment_reference") ?? "—" },
            { key: "organisationName", label: "Organisation", render: (row) => row.organisationName ?? "—" },
            {
              key: "transaction_type",
              label: "Type",
              render: (row) => (str(row, "transaction_type") ?? "—").replaceAll("_", " "),
            },
            {
              key: "amount_minor",
              label: "Amount",
              render: (row) =>
                formatMoneyMinor(typeof row.amount_minor === "number" ? row.amount_minor : null, str(row, "currency")),
            },
            { key: "status", label: "Status", render: (row) => <StatusBadge value={str(row, "status")} /> },
            { key: "created_at", label: "Recorded", render: (row) => formatAdminDate(str(row, "created_at")) },
          ]}
        />
        {result ? (
          <Pager basePath="/admin/billing/ledger" params={{ type }} page={page} total={result.total} pageSize={ADMIN_PAGE_SIZE} />
        ) : null}
      </section>
    </>
  );
}
