import Link from "next/link";
import { notFound } from "next/navigation";
import { getOrganisationDetail } from "@/lib/admin/data";
import { formatAdminDate, formatCellValue } from "@/lib/admin/format";
import { statusBadgeClass } from "../../organisations-table";
import styles from "../../admin.module.css";

export const dynamic = "force-dynamic";

type Row = Record<string, unknown>;

function text(row: Row, key: string): string {
  const value = row[key];
  return typeof value === "string" && value.length > 0 ? value : "—";
}

function SectionTable({
  rows,
  columns,
  emptyText,
}: {
  rows: Row[] | null;
  columns: ReadonlyArray<{ key: string; label: string; render?: (row: Row) => string }>;
  emptyText: string;
}) {
  if (rows === null) return <p className={styles.empty}>This section could not be loaded.</p>;
  if (!rows.length) return <p className={styles.empty}>{emptyText}</p>;
  return (
    <div className={styles.tableWrap}>
      <table className={styles.table}>
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column.key}>{column.label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={`${String(row.id ?? index)}`}>
              {columns.map((column) => (
                <td key={column.key}>{column.render ? column.render(row) : formatCellValue(row[column.key])}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default async function AdminOrganisationDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const detail = await getOrganisationDetail(id);
  if (!detail) notFound();
  const business = detail.business;
  const recordEntries = Object.entries(business).filter(
    ([, value]) => value === null || ["string", "number", "boolean"].includes(typeof value),
  );

  return (
    <>
      <p className={styles.eyebrow}>
        <Link href="/admin/organisations">Organisations</Link>
      </p>
      <h1 className={styles.title}>{text(business, "name")}</h1>
      <p className={styles.subtitle}>
        {text(business, "industry")}
        {business.institution_type ? ` · ${text(business, "institution_type")}` : ""} · Joined{" "}
        {formatAdminDate(typeof business.created_at === "string" ? business.created_at : null)}
      </p>

      <section className={styles.panel} aria-label="Organisation record">
        <h2 className={styles.panelTitle}>Record</h2>
        <p className={styles.panelSub}>The full organisation record as stored.</p>
        <dl className={styles.defList}>
          {recordEntries.map(([key, value]) => (
            <div key={key}>
              <dt>{key.replaceAll("_", " ")}</dt>
              <dd>{formatCellValue(value)}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className={styles.panel} aria-label="Subscription">
        <h2 className={styles.panelTitle}>Subscription</h2>
        {detail.subscription === null ? (
          <p className={styles.empty}>No subscription record. The organisation is on its stored tier.</p>
        ) : (
          <dl className={styles.defList}>
            <div>
              <dt>Plan</dt>
              <dd>{text(detail.subscription, "plan")}</dd>
            </div>
            <div>
              <dt>Status</dt>
              <dd>
                <span className={statusBadgeClass(text(detail.subscription, "status"))}>
                  {text(detail.subscription, "status").replace("_", " ")}
                </span>
              </dd>
            </div>
            <div>
              <dt>Provider</dt>
              <dd>{text(detail.subscription, "provider")}</dd>
            </div>
            <div>
              <dt>Current period ends</dt>
              <dd>
                {formatAdminDate(
                  typeof detail.subscription.current_period_end === "string"
                    ? detail.subscription.current_period_end
                    : null,
                )}
              </dd>
            </div>
          </dl>
        )}
      </section>

      <section className={styles.panel} aria-label="Members">
        <h2 className={styles.panelTitle}>Members</h2>
        <p className={styles.panelSub}>
          {detail.members ? `${detail.members.length} member${detail.members.length === 1 ? "" : "s"}` : ""}
        </p>
        <SectionTable
          rows={detail.members}
          emptyText="No members yet."
          columns={[
            { key: "clerk_user_id", label: "User" },
            { key: "role", label: "Role" },
            { key: "created_at", label: "Joined", render: (row) => formatAdminDate(typeof row.created_at === "string" ? row.created_at : null) },
          ]}
        />
      </section>

      <section className={styles.panel} aria-label="Units">
        <h2 className={styles.panelTitle}>Units</h2>
        <SectionTable
          rows={detail.units}
          emptyText="No units yet."
          columns={[
            { key: "name", label: "Unit" },
            { key: "type", label: "Type" },
            { key: "status", label: "Status" },
          ]}
        />
      </section>

      <section className={styles.panel} aria-label="Queues">
        <h2 className={styles.panelTitle}>Queues</h2>
        <SectionTable
          rows={detail.queues}
          emptyText="No queues yet."
          columns={[
            { key: "name", label: "Queue" },
            { key: "status", label: "Status" },
            { key: "created_at", label: "Created", render: (row) => formatAdminDate(typeof row.created_at === "string" ? row.created_at : null) },
          ]}
        />
      </section>

      <section className={styles.panel} aria-label="Recent tickets">
        <h2 className={styles.panelTitle}>Recent tickets</h2>
        <SectionTable
          rows={detail.recentTickets}
          emptyText="No tickets yet."
          columns={[
            { key: "display_number", label: "Ticket" },
            { key: "status", label: "Status" },
            { key: "customer_name", label: "Customer" },
            { key: "joined_at", label: "Joined", render: (row) => formatAdminDate(typeof row.joined_at === "string" ? row.joined_at : null) },
          ]}
        />
      </section>
    </>
  );
}
