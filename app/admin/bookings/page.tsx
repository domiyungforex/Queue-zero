import { ADMIN_PAGE_SIZE, listBookings } from "@/lib/admin/queries";
import { formatAdminDate, pageHref, parsePageParam } from "@/lib/admin/format";
import { AdminTable, FilterChips, PageHead, Pager, StatusBadge } from "../ui";
import styles from "../admin.module.css";

export const dynamic = "force-dynamic";

const BOOKING_STATUSES = [
  "PENDING",
  "CONFIRMED",
  "SCHEDULED",
  "CHECKED_IN",
  "ARRIVED",
  "WAITING",
  "CALLED",
  "IN_SERVICE",
  "COMPLETED",
  "CANCELLED",
  "RESCHEDULED",
  "EXPIRED",
  "NO_SHOW",
] as const;

export default async function AdminBookingsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; date?: string; page?: string }>;
}) {
  const params = await searchParams;
  const status = typeof params.status === "string" ? params.status : "";
  const date = typeof params.date === "string" ? params.date : "";
  const page = parsePageParam(params.page);
  const result = await listBookings({ status, date, page });

  return (
    <>
      <PageHead
        eyebrow="Platform Admin"
        title="Bookings"
        subtitle={
          result === null
            ? "Bookings and appointments across every organisation."
            : `${result.total} booking${result.total === 1 ? "" : "s"} and appointments, newest first.`
        }
      />

      <form className={styles.searchRow} method="get" action="/admin/bookings">
        {status ? <input type="hidden" name="status" value={status} /> : null}
        <input
          className={styles.select}
          type="date"
          name="date"
          defaultValue={date}
          aria-label="Filter by date"
        />
        <button className={styles.searchButton} type="submit">
          Filter
        </button>
      </form>

      <FilterChips
        label="Filter bookings by status"
        heading="Status"
        items={[
          { label: "Any status", href: pageHref("/admin/bookings", { date }, 1), active: status === "" },
          ...BOOKING_STATUSES.map((value) => ({
            label: value.replaceAll("_", " "),
            href: pageHref("/admin/bookings", { date, status: value }, 1),
            active: status === value,
          })),
        ]}
      />

      <section className={styles.panel}>
        <AdminTable
          rows={result ? result.rows : null}
          emptyText="No bookings or appointments match these filters."
          errorText="Bookings could not be loaded right now."
          columns={[
            { key: "customer", label: "Customer" },
            {
              key: "kind",
              label: "Kind",
              render: (row) => <span className={styles.badge}>{String(row.kind)}</span>,
            },
            { key: "organisationName", label: "Organisation", render: (row) => (row.organisationName as string) ?? "—" },
            { key: "context", label: "Queue / service", render: (row) => (row.context as string) ?? "—" },
            { key: "contact", label: "Contact", render: (row) => (row.contact as string) ?? "—" },
            {
              key: "when",
              label: "When",
              render: (row) => formatAdminDate(typeof row.when === "string" ? row.when : null),
            },
            { key: "status", label: "Status", render: (row) => <StatusBadge value={row.status as string} /> },
            { key: "reference", label: "Reference", render: (row) => (row.reference as string) ?? "—" },
          ]}
        />
        {result ? (
          <Pager
            basePath="/admin/bookings"
            params={{ status, date }}
            page={page}
            total={result.total}
            pageSize={ADMIN_PAGE_SIZE}
          />
        ) : null}
      </section>
    </>
  );
}
