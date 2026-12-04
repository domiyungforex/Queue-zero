import Link from "next/link";
import type { ReactNode } from "react";
import { formatAdminNumber, formatCellValue, pageHref, totalPagesFor } from "@/lib/admin/format";
import { CountUp, type CountUpSpec } from "./count-up";
import styles from "./admin.module.css";

/** Badge styling by status value, shared by every admin table. */
export function statusBadgeClass(status: string | null): string {
  if (status === "active" || status === "ACTIVE" || status === "PAID" || status === "CONFIRMED" || status === "COMPLETED")
    return `${styles.badge} ${styles.statusActive}`;
  if (
    status === "past_due" ||
    status === "pending" ||
    status === "PENDING" ||
    status === "waiting" ||
    status === "SCHEDULED"
  )
    return `${styles.badge} ${styles.statusWarn}`;
  if (status) return `${styles.badge} ${styles.statusMuted}`;
  return styles.badge;
}

export function StatusBadge({ value }: { value: string | null | undefined }) {
  if (!value) return <>—</>;
  return <span className={statusBadgeClass(value)}>{value.replaceAll("_", " ")}</span>;
}

export function PageHead({
  eyebrow,
  title,
  subtitle,
}: {
  eyebrow: ReactNode;
  title: string;
  subtitle?: ReactNode;
}) {
  return (
    <>
      <p className={styles.eyebrow}>{eyebrow}</p>
      <h1 className={styles.title}>{title}</h1>
      {subtitle ? <p className={styles.subtitle}>{subtitle}</p> : <div className={styles.accentBar} />}
    </>
  );
}

export type StatCardItem = {
  label: string;
  value: string;
  /** Optional icon shown in a tinted rounded square above the label. */
  icon?: ReactNode;
  /** When set, the value counts up to this figure on load. */
  countUp?: CountUpSpec;
};

export function StatCards({ items, label }: { items: Array<StatCardItem>; label: string }) {
  return (
    <section className={styles.cards} aria-label={label}>
      {items.map((item) => (
        <div key={item.label} className={styles.card}>
          <div className={styles.cardHead}>
            {item.icon ? (
              <span className={styles.cardIcon} aria-hidden="true">
                {item.icon}
              </span>
            ) : null}
            <p className={styles.cardLabel}>{item.label}</p>
          </div>
          <p className={styles.cardValue}>
            {item.countUp ? (
              <CountUp to={item.countUp.to} kind={item.countUp.kind} currency={item.countUp.currency} />
            ) : (
              item.value
            )}
          </p>
        </div>
      ))}
    </section>
  );
}

export function Panel({
  title,
  sub,
  children,
  label,
}: {
  title: string;
  sub?: ReactNode;
  children: ReactNode;
  label?: string;
}) {
  return (
    <section className={styles.panel} aria-label={label ?? title}>
      <h2 className={styles.panelTitle}>{title}</h2>
      {sub ? <p className={styles.panelSub}>{sub}</p> : null}
      {children}
    </section>
  );
}

export function FilterChips({
  items,
  label,
  heading,
}: {
  items: Array<{ label: string; href: string; active: boolean }>;
  label: string;
  /** Optional visible group label, for pages with one chip group per filter attribute. */
  heading?: string;
}) {
  return (
    <div className={styles.chips} aria-label={label}>
      {heading ? <span className={styles.chipGroupLabel}>{heading}</span> : null}
      {items.map((item) => (
        <Link key={item.label} href={item.href} className={`${styles.chip} ${item.active ? styles.chipActive : ""}`}>
          {item.label}
        </Link>
      ))}
    </div>
  );
}

export function Pager({
  basePath,
  params,
  page,
  total,
  pageSize,
}: {
  basePath: string;
  params: Record<string, string>;
  page: number;
  total: number;
  pageSize: number;
}) {
  const totalPages = totalPagesFor(total, pageSize);
  if (totalPages <= 1) return null;
  return (
    <nav className={styles.pager} aria-label="Pages">
      {page > 1 ? <Link href={pageHref(basePath, params, page - 1)}>← Previous</Link> : null}
      <span>
        Page {page} of {totalPages} · {formatAdminNumber(total)} total
      </span>
      {page < totalPages ? <Link href={pageHref(basePath, params, page + 1)}>Next →</Link> : null}
    </nav>
  );
}

export type AdminColumn<T> = {
  key: string;
  label: string;
  render?: (row: T) => ReactNode;
};

/**
 * One admin table with the three required states: null rows render the
 * error state, an empty list renders the empty state, otherwise the table.
 */
export function AdminTable<T extends object>({
  columns,
  rows,
  emptyText,
  errorText = "This section could not be loaded right now.",
}: {
  columns: Array<AdminColumn<T>>;
  rows: T[] | null;
  emptyText: string;
  errorText?: string;
}) {
  if (rows === null) return <p className={styles.empty}>{errorText}</p>;
  if (!rows.length) return <p className={styles.empty}>{emptyText}</p>;
  return (
    <div className={styles.tableWrap}>
      <table className={styles.table}>
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column.key}>{column.label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => {
            const record = row as Record<string, unknown>;
            return (
              <tr key={typeof record.id === "string" ? record.id : `${index}`}>
                {columns.map((column) => (
                  <td key={column.key}>{column.render ? column.render(row) : formatCellValue(record[column.key])}</td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** Definition list of a stored record's scalar fields (detail pages). */
export function RecordFields({ record, skip = [] }: { record: Record<string, unknown>; skip?: string[] }) {
  const entries = Object.entries(record).filter(
    ([key, value]) => !skip.includes(key) && (value === null || ["string", "number", "boolean"].includes(typeof value)),
  );
  if (!entries.length) return <p className={styles.empty}>No readable fields on this record.</p>;
  return (
    <dl className={styles.defList}>
      {entries.map(([key, value]) => (
        <div key={key}>
          <dt>{key.replaceAll("_", " ")}</dt>
          <dd>{formatCellValue(value)}</dd>
        </div>
      ))}
    </dl>
  );
}

export function LoadError({ children }: { children: ReactNode }) {
  return (
    <p className={styles.noticeError} role="alert">
      {children}
    </p>
  );
}
