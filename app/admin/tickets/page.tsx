import Link from "next/link";
import {
  ADMIN_PAGE_SIZE,
  listOrganisationOptions,
  listTickets,
  TICKET_STATUSES,
  type Row,
} from "@/lib/admin/queries";
import { formatAdminDate, formatAdminDay, pageHref, parsePageParam } from "@/lib/admin/format";
import { FilterChips, PageHead, Pager, StatusBadge } from "../ui";
import styles from "../admin.module.css";

export const dynamic = "force-dynamic";

function str(row: Row, key: string): string | null {
  const value = row[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

export default async function AdminTicketsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; status?: string; org?: string; page?: string }>;
}) {
  const params = await searchParams;
  const search = typeof params.q === "string" ? params.q : "";
  const status = typeof params.status === "string" ? params.status : "";
  const orgId = typeof params.org === "string" ? params.org : "";
  const page = parsePageParam(params.page);
  const [result, orgOptions] = await Promise.all([
    listTickets({ search, status, orgId, page }),
    listOrganisationOptions(),
  ]);

  return (
    <>
      <PageHead
        eyebrow="Platform Admin"
        title="Tickets"
        subtitle={
          result === null
            ? "Every ticket on every queue."
            : `${result.total} ticket${result.total === 1 ? "" : "s"}${search ? ` matching “${search}”` : ""}, newest first.`
        }
      />

      <form className={styles.searchRow} method="get" action="/admin/tickets">
        <input
          className={styles.searchInput}
          type="search"
          name="q"
          defaultValue={search}
          placeholder="Search by ticket number or customer name…"
          aria-label="Search tickets"
        />
        {status ? <input type="hidden" name="status" value={status} /> : null}
        <select className={styles.select} name="org" defaultValue={orgId} aria-label="Filter by organisation">
          <option value="">All organisations</option>
          {(orgOptions ?? []).map((org) => (
            <option key={org.id} value={org.id}>
              {org.name}
            </option>
          ))}
        </select>
        <button className={styles.searchButton} type="submit">
          Filter
        </button>
      </form>

      <FilterChips
        label="Filter tickets by status"
        heading="Status"
        items={[
          {
            label: "Any status",
            href: pageHref("/admin/tickets", { q: search, org: orgId }, 1),
            active: status === "",
          },
          ...TICKET_STATUSES.map((value) => ({
            label: value.replace("_", " "),
            href: pageHref("/admin/tickets", { q: search, org: orgId, status: value }, 1),
            active: status === value,
          })),
        ]}
      />

      <section className={styles.panel}>
        {result === null ? (
          <p className={styles.empty}>Tickets could not be loaded right now.</p>
        ) : result.rows.length === 0 ? (
          <p className={styles.empty}>No tickets match these filters.</p>
        ) : (
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>Ticket</th>
                  <th>Queue</th>
                  <th>Organisation</th>
                  <th>Customer</th>
                  <th>Status</th>
                  <th>Service day</th>
                  <th>Joined</th>
                </tr>
              </thead>
              <tbody>
                {result.rows.map((ticket) => (
                  <tr key={ticket.id as string}>
                    <td>
                      <Link href={`/admin/tickets/${str(ticket, "id") ?? ""}`}>{str(ticket, "display_number") ?? "Ticket"}</Link>
                    </td>
                    <td>{ticket.queueName ?? "—"}</td>
                    <td>{ticket.organisationName ?? "—"}</td>
                    <td>{str(ticket, "customer_name") ?? "—"}</td>
                    <td>
                      <StatusBadge value={str(ticket, "status")} />
                    </td>
                    <td>{formatAdminDay(str(ticket, "service_date"))}</td>
                    <td>{formatAdminDate(str(ticket, "joined_at"))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {result ? (
          <Pager
            basePath="/admin/tickets"
            params={{ q: search, status, org: orgId }}
            page={page}
            total={result.total}
            pageSize={ADMIN_PAGE_SIZE}
          />
        ) : null}
      </section>
    </>
  );
}
