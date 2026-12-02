import Link from "next/link";
import { ADMIN_SECTIONS, ADMIN_TABLES } from "@/lib/admin/tables";
import { getTableCount } from "@/lib/admin/data";
import { formatAdminNumber } from "@/lib/admin/format";
import styles from "../admin.module.css";

export const dynamic = "force-dynamic";

export default async function AdminDataExplorerPage() {
  const counts = new Map(
    await Promise.all(ADMIN_TABLES.map(async (table) => [table, await getTableCount(table)] as const)),
  );
  const sectionTables = new Set(ADMIN_SECTIONS.flatMap((section) => section.tables));
  const otherTables = ADMIN_TABLES.filter((table) => !sectionTables.has(table) && table !== "businesses");

  const renderList = (tables: readonly string[]) => (
    <ul className={styles.tableIndex}>
      {tables.map((table) => (
        <li key={table}>
          <Link href={`/admin/data/${table}`}>{table}</Link>
          <span>{formatAdminNumber(counts.get(table as (typeof ADMIN_TABLES)[number]) ?? null)} rows</span>
        </li>
      ))}
    </ul>
  );

  return (
    <>
      <p className={styles.eyebrow}>Platform Admin</p>
      <h1 className={styles.title}>Data Explorer</h1>
      <p className={styles.subtitle}>
        Every table in the Turnmark database, read-only. If it is stored, it is here.
      </p>

      <section className={styles.panel} aria-label="Organisations table">
        <h2 className={styles.panelTitle}>Organisations</h2>
        <p className={styles.panelSub}>The tenant root table; richer views live under Organisations.</p>
        {renderList(["businesses"])}
      </section>

      {ADMIN_SECTIONS.map((section) => (
        <section key={section.label} className={styles.panel} aria-label={section.label}>
          <h2 className={styles.panelTitle}>{section.label}</h2>
          {renderList(section.tables)}
        </section>
      ))}

      <section className={styles.panel} aria-label="All other tables">
        <h2 className={styles.panelTitle}>All other tables</h2>
        {renderList(otherTables)}
      </section>
    </>
  );
}
