import Link from "next/link";
import {
  ADMIN_PAGE_SIZE,
  ASSIGNMENT_STATUSES,
  listAssignments,
  listOrganisationOptions,
  type Row,
} from "@/lib/admin/queries";
import { formatAdminDate, formatAdminNumber, pageHref, parsePageParam } from "@/lib/admin/format";
import { AdminTable, FilterChips, PageHead, Pager, StatusBadge } from "../ui";
import styles from "../admin.module.css";

export const dynamic = "force-dynamic";

function str(row: Row, key: string): string | null {
  const value = row[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

export default async function AdminAssignmentsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; org?: string; page?: string }>;
}) {
  const params = await searchParams;
  const status = typeof params.status === "string" ? params.status : "";
  const orgId = typeof params.org === "string" ? params.org : "";
  const page = parsePageParam(params.page);
  const [result, orgOptions] = await Promise.all([
    listAssignments({ status, orgId, page }),
    listOrganisationOptions(),
  ]);

  return (
    <>
      <PageHead
        eyebrow="Platform Admin"
        title="Assignments"
        subtitle={
          result === null
            ? "Assignments across every school."
            : `${result.total} assignment${result.total === 1 ? "" : "s"}, newest first.`
        }
      />
      <p style={{ margin: "0 0 16px" }}>
        <Link href="/admin/assignments/submissions">View all submissions →</Link>
      </p>

      <form className={styles.searchRow} method="get" action="/admin/assignments">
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
        label="Filter assignments by status"
        heading="Status"
        items={[
          {
            label: "Any status",
            href: pageHref("/admin/assignments", { org: orgId }, 1),
            active: status === "",
          },
          ...ASSIGNMENT_STATUSES.map((value) => ({
            label: value.replaceAll("_", " "),
            href: pageHref("/admin/assignments", { org: orgId, status: value }, 1),
            active: status === value,
          })),
        ]}
      />

      <section className={styles.panel}>
        <AdminTable
          rows={result ? result.rows : null}
          emptyText="No assignments match these filters."
          errorText="Assignments could not be loaded right now."
          columns={[
            { key: "title", label: "Assignment", render: (row) => str(row, "title") ?? "Assignment" },
            { key: "courseLabel", label: "Course", render: (row) => row.courseLabel ?? "—" },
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
            { key: "category", label: "Category", render: (row) => str(row, "category") ?? "—" },
            { key: "status", label: "Status", render: (row) => <StatusBadge value={str(row, "status")} /> },
            { key: "due_at", label: "Due", render: (row) => formatAdminDate(str(row, "due_at")) },
            { key: "submissions", label: "Submissions", render: (row) => formatAdminNumber(row.submissions) },
            { key: "created_at", label: "Created", render: (row) => formatAdminDate(str(row, "created_at")) },
          ]}
        />
        {result ? (
          <Pager
            basePath="/admin/assignments"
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
