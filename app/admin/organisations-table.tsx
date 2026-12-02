import Link from "next/link";
import type { OrganisationSummary } from "@/lib/admin/data";
import { formatAdminDate, formatAdminNumber } from "@/lib/admin/format";
import styles from "./admin.module.css";

export function statusBadgeClass(status: string | null): string {
  if (status === "active") return `${styles.badge} ${styles.statusActive}`;
  if (status === "past_due" || status === "pending") return `${styles.badge} ${styles.statusWarn}`;
  if (status) return `${styles.badge} ${styles.statusMuted}`;
  return styles.badge;
}

export function OrganisationsTable({ organisations }: { organisations: OrganisationSummary[] }) {
  if (!organisations.length) {
    return <p className={styles.empty}>No organisations yet. New sign-ups will appear here.</p>;
  }
  return (
    <div className={styles.tableWrap}>
      <table className={styles.table}>
        <thead>
          <tr>
            <th>Organisation</th>
            <th>Sector</th>
            <th>Plan</th>
            <th>Members</th>
            <th>Queues</th>
            <th>Joined</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {organisations.map((org) => (
            <tr key={org.id}>
              <td>
                <Link href={`/admin/organisations/${org.id}`}>{org.name}</Link>
              </td>
              <td>{org.sector ?? "—"}</td>
              <td>
                <span className={styles.badge}>{org.plan}</span>
              </td>
              <td>{formatAdminNumber(org.members)}</td>
              <td>{formatAdminNumber(org.queues)}</td>
              <td>{formatAdminDate(org.createdAt)}</td>
              <td>
                {org.status ? (
                  <span className={statusBadgeClass(org.status)}>{org.status.replace("_", " ")}</span>
                ) : (
                  "—"
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
