import Link from "next/link";
import { ADMIN_PAGE_SIZE, listSubmissions, SUBMISSION_STATUSES, type Row } from "@/lib/admin/queries";
import { formatAdminDate, parsePageParam } from "@/lib/admin/format";
import { AdminTable, PageHead, Pager, StatusBadge } from "../../ui";
import styles from "../../admin.module.css";

export const dynamic = "force-dynamic";

function str(row: Row, key: string): string | null {
  const value = row[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

export default async function AdminSubmissionsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; page?: string }>;
}) {
  const params = await searchParams;
  const status = typeof params.status === "string" ? params.status : "";
  const page = parsePageParam(params.page);
  const result = await listSubmissions({ status, assignmentId: "", page });

  return (
    <>
      <PageHead
        eyebrow={<Link href="/admin/assignments">Assignments</Link>}
        title="Submissions"
        subtitle={
          result === null
            ? "Assignment submissions across every school."
            : `${result.total} submission${result.total === 1 ? "" : "s"}, newest first.`
        }
      />

      <form className={styles.searchRow} method="get" action="/admin/assignments/submissions">
        <select className={styles.select} name="status" defaultValue={status} aria-label="Filter by status">
          <option value="">Any status</option>
          {SUBMISSION_STATUSES.map((value) => (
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
          emptyText="No submissions match this filter."
          errorText="Submissions could not be loaded right now."
          columns={[
            { key: "submission_reference", label: "Reference", render: (row) => str(row, "submission_reference") ?? "—" },
            { key: "assignmentTitle", label: "Assignment", render: (row) => row.assignmentTitle ?? "Assignment" },
            { key: "studentName", label: "Student", render: (row) => row.studentName ?? "Student" },
            {
              key: "attempt_number",
              label: "Attempt",
              render: (row) => (typeof row.attempt_number === "number" ? String(row.attempt_number) : "—"),
            },
            {
              key: "is_late",
              label: "Late",
              render: (row) => (row.is_late === true ? "Yes" : row.is_late === false ? "No" : "—"),
            },
            { key: "status", label: "Status", render: (row) => <StatusBadge value={str(row, "status")} /> },
            { key: "submitted_at", label: "Submitted", render: (row) => formatAdminDate(str(row, "submitted_at")) },
            {
              key: "final_score",
              label: "Score",
              render: (row) => (typeof row.final_score === "number" ? String(row.final_score) : "—"),
            },
          ]}
        />
        {result ? (
          <Pager
            basePath="/admin/assignments/submissions"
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
