import Link from "next/link";
import { notFound } from "next/navigation";
import { EXPLORER_PAGE_SIZE, getTablePage } from "@/lib/admin/data";
import { adminSectionForTable, isAdminTable } from "@/lib/admin/tables";
import { formatAdminNumber, formatCellValue } from "@/lib/admin/format";
import styles from "../../admin.module.css";

export const dynamic = "force-dynamic";

export default async function AdminTablePage({
  params,
  searchParams,
}: {
  params: Promise<{ table: string }>;
  searchParams: Promise<{ page?: string }>;
}) {
  const { table } = await params;
  // The allowlist check happens before any query is built: an unknown name
  // is a 404, never a database identifier.
  if (!isAdminTable(table)) notFound();

  const { page: pageParam } = await searchParams;
  const parsed = Number.parseInt(typeof pageParam === "string" ? pageParam : "1", 10);
  const page = Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
  const result = await getTablePage(table, page - 1);
  const section = adminSectionForTable(table);
  const totalPages = result ? Math.max(1, Math.ceil(result.total / EXPLORER_PAGE_SIZE)) : 1;

  return (
    <>
      <p className={styles.eyebrow}>
        <Link href="/admin/data">Data Explorer</Link>
        {section ? ` · ${section.label}` : ""}
      </p>
      <h1 className={styles.title}>{table}</h1>
      <p className={styles.subtitle}>
        {result
          ? `${formatAdminNumber(result.total)} rows · read-only · ${
              result.orderedByCreatedAt ? "newest first" : "no created_at column, storage order"
            }`
          : "Read-only table view."}
      </p>

      {section ? (
        <div className={styles.chips} aria-label={`${section.label} tables`}>
          {section.tables.map((sibling) => (
            <Link
              key={sibling}
              href={`/admin/data/${sibling}`}
              className={`${styles.chip} ${sibling === table ? styles.chipActive : ""}`}
            >
              {sibling}
            </Link>
          ))}
        </div>
      ) : null}

      <section className={styles.panel}>
        {result === null ? (
          <p className={styles.empty}>This table could not be loaded right now.</p>
        ) : result.rows.length === 0 ? (
          <p className={styles.empty}>
            {result.total === 0 ? "This table is empty." : "No rows on this page."}
          </p>
        ) : (
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  {result.columns.map((column) => (
                    <th key={column}>{column}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {result.rows.map((row, index) => (
                  <tr key={`${page}-${index}`}>
                    {result.columns.map((column) => (
                      <td key={column}>{formatCellValue(row[column])}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {result && result.total > EXPLORER_PAGE_SIZE ? (
          <nav className={styles.pager} aria-label="Table pages">
            {page > 1 ? <Link href={`/admin/data/${table}?page=${page - 1}`}>← Newer</Link> : null}
            <span>
              Page {page} of {totalPages}
            </span>
            {page < totalPages ? <Link href={`/admin/data/${table}?page=${page + 1}`}>Older →</Link> : null}
          </nav>
        ) : null}
      </section>
    </>
  );
}
