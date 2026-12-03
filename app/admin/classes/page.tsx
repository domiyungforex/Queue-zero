import Link from "next/link";
import { ADMIN_PAGE_SIZE, listClassSessions, listOrganisationOptions, type Row } from "@/lib/admin/queries";
import { formatAdminDate, formatAdminNumber, parsePageParam } from "@/lib/admin/format";
import { AdminTable, PageHead, Pager } from "../ui";
import { ClassesNav } from "./classes-nav";
import styles from "../admin.module.css";

export const dynamic = "force-dynamic";

function str(row: Row, key: string): string | null {
  const value = row[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

export default async function AdminClassSessionsPage({
  searchParams,
}: {
  searchParams: Promise<{ org?: string; page?: string }>;
}) {
  const params = await searchParams;
  const orgId = typeof params.org === "string" ? params.org : "";
  const page = parsePageParam(params.page);
  const [result, orgOptions] = await Promise.all([
    listClassSessions({ orgId, page }),
    listOrganisationOptions(),
  ]);

  return (
    <>
      <PageHead
        eyebrow="Platform Admin"
        title="Classes and Attendance"
        subtitle={
          result === null
            ? "Class sessions across every school."
            : `${result.total} class session${result.total === 1 ? "" : "s"}, newest first.`
        }
      />
      <ClassesNav active="sessions" />

      <form className={styles.searchRow} method="get" action="/admin/classes">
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

      <section className={styles.panel}>
        <AdminTable
          rows={result ? result.rows : null}
          emptyText="No class sessions match these filters."
          errorText="Class sessions could not be loaded right now."
          columns={[
            { key: "courseLabel", label: "Course", render: (row) => row.courseLabel ?? "Class session" },
            {
              key: "organisationName",
              label: "Organisation",
              render: (row) =>
                str(row, "organization_id") ? (
                  <Link href={`/admin/organisations/${str(row, "organization_id")}`}>{row.organisationName ?? "Organisation"}</Link>
                ) : (
                  "—"
                ),
            },
            {
              key: "derivedStatus",
              label: "Status",
              render: (row) => <span className={styles.badge}>{row.derivedStatus}</span>,
            },
            { key: "opened_at", label: "Opened", render: (row) => formatAdminDate(str(row, "opened_at")) },
            { key: "records", label: "Records", render: (row) => formatAdminNumber(row.records) },
            { key: "roster", label: "On roster", render: (row) => formatAdminNumber(row.roster) },
            { key: "created_at", label: "Created", render: (row) => formatAdminDate(str(row, "created_at")) },
          ]}
        />
        {result ? (
          <Pager basePath="/admin/classes" params={{ org: orgId }} page={page} total={result.total} pageSize={ADMIN_PAGE_SIZE} />
        ) : null}
      </section>
    </>
  );
}
