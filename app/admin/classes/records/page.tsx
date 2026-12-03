import {
  ADMIN_PAGE_SIZE,
  ATTENDANCE_STATUSES,
  listAttendanceRecords,
  type Row,
} from "@/lib/admin/queries";
import { formatAdminDate, pageHref, parsePageParam } from "@/lib/admin/format";
import { AdminTable, FilterChips, PageHead, Pager, StatusBadge } from "../../ui";
import { ClassesNav } from "../classes-nav";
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

export default async function AdminAttendanceRecordsPage({
  searchParams,
}: {
  searchParams: Promise<{ session?: string; student?: string; status?: string; page?: string }>;
}) {
  const params = await searchParams;
  const sessionId = typeof params.session === "string" ? params.session : "";
  const studentSearch = typeof params.student === "string" ? params.student : "";
  const status = typeof params.status === "string" ? params.status : "";
  const page = parsePageParam(params.page);
  const result = await listAttendanceRecords({ sessionId, studentSearch, status, page });

  return (
    <>
      <PageHead
        eyebrow="Platform Admin"
        title="Attendance records"
        subtitle={
          result === null
            ? "Every attendance record on every session."
            : `${result.total} record${result.total === 1 ? "" : "s"}, newest first.`
        }
      />
      <ClassesNav active="records" />

      <form className={styles.searchRow} method="get" action="/admin/classes/records">
        <input
          className={styles.searchInput}
          type="search"
          name="student"
          defaultValue={studentSearch}
          placeholder="Search by student name or matric number…"
          aria-label="Search by student"
        />
        <input
          className={styles.searchInput}
          type="search"
          name="session"
          defaultValue={sessionId}
          placeholder="Session id (optional)…"
          aria-label="Filter by session id"
        />
        {status ? <input type="hidden" name="status" value={status} /> : null}
        <button className={styles.searchButton} type="submit">
          Filter
        </button>
      </form>

      <FilterChips
        label="Filter attendance records by status"
        heading="Status"
        items={[
          {
            label: "Any status",
            href: pageHref("/admin/classes/records", { session: sessionId, student: studentSearch }, 1),
            active: status === "",
          },
          ...ATTENDANCE_STATUSES.map((value) => ({
            label: value.replaceAll("_", " "),
            href: pageHref("/admin/classes/records", { session: sessionId, student: studentSearch, status: value }, 1),
            active: status === value,
          })),
        ]}
      />

      <section className={styles.panel}>
        <AdminTable
          rows={result ? result.rows : null}
          emptyText="No attendance records match these filters."
          errorText="Attendance records could not be loaded right now."
          columns={[
            { key: "studentName", label: "Student", render: (row) => row.studentName ?? "Student" },
            { key: "studentMeta", label: "Matric", render: (row) => row.studentMeta ?? "—" },
            {
              key: "class_session_id",
              label: "Session",
              render: (row) => (str(row, "class_session_id") ?? "—").slice(0, 8),
            },
            { key: "status", label: "Status", render: (row) => <StatusBadge value={str(row, "status")} /> },
            { key: "check_in_at", label: "Check in", render: (row) => formatAdminDate(str(row, "check_in_at")) },
            { key: "check_out_at", label: "Check out", render: (row) => formatAdminDate(str(row, "check_out_at")) },
            { key: "verification_score", label: "Score", render: (row) => num(row, "verification_score") },
            { key: "flag_reason", label: "Flag reason", render: (row) => str(row, "flag_reason") ?? "—" },
          ]}
        />
        {result ? (
          <Pager
            basePath="/admin/classes/records"
            params={{ session: sessionId, student: studentSearch, status }}
            page={page}
            total={result.total}
            pageSize={ADMIN_PAGE_SIZE}
          />
        ) : null}
      </section>
    </>
  );
}
