import Link from "next/link";
import { ADMIN_PAGE_SIZE, listOrganisationOptions, listQueues, QUEUE_STATUSES, type Row } from "@/lib/admin/queries";
import { formatAdminDate, formatAdminNumber, parsePageParam, pageHref } from "@/lib/admin/format";
import { AdminTable, FilterChips, PageHead, Pager } from "../ui";
import styles from "../admin.module.css";

export const dynamic = "force-dynamic";

function str(row: Row, key: string): string | null {
  const value = row[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

export default async function AdminQueuesPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; org?: string; page?: string }>;
}) {
  const params = await searchParams;
  const status = typeof params.status === "string" ? params.status : "";
  const orgId = typeof params.org === "string" ? params.org : "";
  const page = parsePageParam(params.page);
  const [result, orgOptions] = await Promise.all([
    listQueues({ status, orgId, page }),
    listOrganisationOptions(),
  ]);

  return (
    <>
      <PageHead
        eyebrow="Platform Admin"
        title="Queues"
        subtitle={
          result === null
            ? "Every queue on every organisation."
            : `${result.total} queue${result.total === 1 ? "" : "s"} across the platform. Ticket counts are for today.`
        }
      />

      <form className={styles.searchRow} method="get" action="/admin/queues">
        <select className={styles.select} name="org" defaultValue={orgId} aria-label="Filter by organisation">
          <option value="">All organisations</option>
          {(orgOptions ?? []).map((org) => (
            <option key={org.id} value={org.id}>
              {org.name}
            </option>
          ))}
        </select>
        {status ? <input type="hidden" name="status" value={status} /> : null}
        <button className={styles.searchButton} type="submit">
          Filter
        </button>
      </form>

      <FilterChips
        label="Filter queues by status"
        items={[
          { label: "All statuses", href: pageHref("/admin/queues", { org: orgId }, 1), active: status === "" },
          ...QUEUE_STATUSES.map((value) => ({
            label: value,
            href: pageHref("/admin/queues", { org: orgId, status: value }, 1),
            active: status === value,
          })),
        ]}
      />

      <section className={styles.panel}>
        <AdminTable
          rows={result ? result.rows : null}
          emptyText="No queues match these filters."
          errorText="Queues could not be loaded right now."
          columns={[
            { key: "name", label: "Queue", render: (row) => str(row, "name") ?? "Queue" },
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
            {
              key: "status",
              label: "Status",
              render: (row) => <span className={styles.badge}>{str(row, "status") ?? "—"}</span>,
            },
            { key: "slug", label: "Slug" },
            { key: "ticketsToday", label: "Tickets today", render: (row) => formatAdminNumber(row.ticketsToday) },
            { key: "waitingToday", label: "Waiting now", render: (row) => formatAdminNumber(row.waitingToday) },
            { key: "created_at", label: "Created", render: (row) => formatAdminDate(str(row, "created_at")) },
          ]}
        />
        {result ? (
          <Pager
            basePath="/admin/queues"
            params={{ status, org: orgId }}
            page={page}
            total={result.total}
            pageSize={ADMIN_PAGE_SIZE}
          />
        ) : null}
      </section>
    </>
  );
}
