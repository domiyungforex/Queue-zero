import Link from "next/link";
import { getAdminOverview } from "@/lib/admin/data";
import { formatAdminDate, formatAdminNumber } from "@/lib/admin/format";
import { OrganisationsTable } from "./organisations-table";
import styles from "./admin.module.css";

export const dynamic = "force-dynamic";

export default async function AdminOverviewPage() {
  const overview = await getAdminOverview();
  const stats = [
    { label: "Organisations", value: overview.counts.organisations },
    { label: "People", value: overview.counts.people },
    { label: "Tickets today", value: overview.counts.ticketsToday },
    { label: "Bookings today", value: overview.counts.bookingsToday },
    { label: "Active subscriptions", value: overview.counts.activeSubscriptions },
  ];
  const anyCountFailed = stats.some((stat) => stat.value === null);

  return (
    <>
      <p className={styles.eyebrow}>Platform Admin</p>
      <h1 className={styles.title}>Everything on Turnmark, in one place.</h1>
      <div className={styles.accentBar} />
      {anyCountFailed ? (
        <p className={styles.noticeError} role="alert">
          Some totals could not be loaded. Figures shown as — failed to load; the rest are live.
        </p>
      ) : null}

      <section className={styles.cards} aria-label="Platform totals">
        {stats.map((stat) => (
          <div key={stat.label} className={styles.card}>
            <p className={styles.cardLabel}>{stat.label}</p>
            <p className={styles.cardValue}>{formatAdminNumber(stat.value)}</p>
          </div>
        ))}
      </section>

      <div className={styles.grid2}>
        <section className={styles.panel} aria-label="Latest organisations">
          <h2 className={styles.panelTitle}>Organisations</h2>
          <p className={styles.panelSub}>
            The newest organisations on the platform. <Link href="/admin/organisations">See all</Link>
          </p>
          {overview.organisations === null ? (
            <p className={styles.empty}>Organisations could not be loaded right now.</p>
          ) : (
            <OrganisationsTable organisations={overview.organisations} />
          )}
        </section>

        <section className={styles.panel} aria-label="Recent activity">
          <h2 className={styles.panelTitle}>Recent activity</h2>
          <p className={styles.panelSub}>The latest events recorded across every organisation.</p>
          {overview.activity === null ? (
            <p className={styles.empty}>Activity could not be loaded right now.</p>
          ) : overview.activity.length === 0 ? (
            <p className={styles.empty}>No activity recorded yet.</p>
          ) : (
            <ul className={styles.feed}>
              {overview.activity.map((item) => (
                <li key={item.key} className={styles.feedItem}>
                  <span className={styles.feedDot} aria-hidden="true" />
                  <div>
                    <p className={styles.feedLabel}>{item.label}</p>
                    <p className={styles.feedDetail}>
                      {[item.detail, formatAdminDate(item.at)].filter((part) => part && part !== "—").join(" · ")}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </>
  );
}
