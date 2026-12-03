import { ADMIN_PAGE_SIZE, listAttendanceFlags, type Row } from "@/lib/admin/queries";
import { formatAdminDate, pageHref, parsePageParam } from "@/lib/admin/format";
import { AdminTable, FilterChips, PageHead, Pager, StatusBadge } from "../../ui";
import { ClassesNav } from "../classes-nav";
import styles from "../../admin.module.css";

export const dynamic = "force-dynamic";

function str(row: Row, key: string): string | null {
  const value = row[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

export default async function AdminAttendanceFlagsPage({
  searchParams,
}: {
  searchParams: Promise<{ resolved?: string; page?: string }>;
}) {
  const params = await searchParams;
  const resolvedParam = typeof params.resolved === "string" ? params.resolved : "";
  const resolved: boolean | null =
    resolvedParam === "resolved" ? true : resolvedParam === "unresolved" ? false : null;
  const page = parsePageParam(params.page);
  const result = await listAttendanceFlags({ resolved, page });

  return (
    <>
      <PageHead
        eyebrow="Platform Admin"
        title="Attendance flags"
        subtitle={
          result === null
            ? "Flags raised by attendance verification."
            : `${result.total} flag${result.total === 1 ? "" : "s"}${resolvedParam ? ` (${resolvedParam})` : ""}, newest first.`
        }
      />
      <ClassesNav active="flags" />

      <FilterChips
        label="Filter flags by resolution"
        items={[
          { label: "All flags", href: pageHref("/admin/classes/flags", {}, 1), active: resolvedParam === "" },
          {
            label: "Unresolved",
            href: pageHref("/admin/classes/flags", { resolved: "unresolved" }, 1),
            active: resolvedParam === "unresolved",
          },
          {
            label: "Resolved",
            href: pageHref("/admin/classes/flags", { resolved: "resolved" }, 1),
            active: resolvedParam === "resolved",
          },
        ]}
      />

      <section className={styles.panel}>
        <AdminTable
          rows={result ? result.rows : null}
          emptyText="No attendance flags match this filter."
          errorText="Attendance flags could not be loaded right now."
          columns={[
            { key: "reason", label: "Reason", render: (row) => <StatusBadge value={str(row, "reason")} /> },
            { key: "studentName", label: "Student", render: (row) => row.studentName ?? "Student" },
            { key: "organisationName", label: "Organisation", render: (row) => row.organisationName ?? "—" },
            {
              key: "class_session_id",
              label: "Session",
              render: (row) => (str(row, "class_session_id") ?? "—").slice(0, 8),
            },
            { key: "created_at", label: "Raised", render: (row) => formatAdminDate(str(row, "created_at")) },
            {
              key: "resolved_at",
              label: "Resolution",
              render: (row) =>
                str(row, "resolved_at")
                  ? `${formatAdminDate(str(row, "resolved_at"))}${str(row, "resolution") ? ` — ${str(row, "resolution")}` : ""}`
                  : "Unresolved",
            },
          ]}
        />
        {result ? (
          <Pager
            basePath="/admin/classes/flags"
            params={{ resolved: resolvedParam }}
            page={page}
            total={result.total}
            pageSize={ADMIN_PAGE_SIZE}
          />
        ) : null}
      </section>
    </>
  );
}
