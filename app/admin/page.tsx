import Link from "next/link";
import { getOverviewV2 } from "@/lib/admin/queries";
import { formatAdminDate, formatAdminDay, formatAdminNumber, formatMoneyMinor } from "@/lib/admin/format";
import { OrganisationsTable } from "./organisations-table";
import { LoadError, PageHead, Panel, StatCards } from "./ui";
import styles from "./admin.module.css";

export const dynamic = "force-dynamic";

export default async function AdminOverviewPage() {
  const overview = await getOverviewV2();
  const counts = overview.counts;
  const stats = [
    { label: "Organisations", value: formatAdminNumber(counts.organisations) },
    { label: "People", value: formatAdminNumber(counts.people) },
    { label: "Queues", value: formatAdminNumber(counts.queues) },
    { label: "Tickets today", value: formatAdminNumber(counts.ticketsToday) },
    { label: "Bookings today", value: formatAdminNumber(counts.bookingsToday) },
    { label: "Attendance records", value: formatAdminNumber(counts.attendanceRecords) },
    { label: "Active subscriptions", value: formatAdminNumber(counts.activeSubscriptions) },
    { label: "Revenue (confirmed student payments)", value: formatMoneyMinor(counts.revenueMinor, "NGN") },
  ];
  const anyCountFailed = Object.values(counts).some((value) => value === null);
  const maxBar = overview.days ? Math.max(1, ...overview.days.map((day) => Math.max(day.tickets, day.organisations))) : 1;

  return (
    <>
      <PageHead
        eyebrow="Platform Admin"
        title="Everything on Turnmark, in one place."
        subtitle="Live totals across every organisation, person and record on the platform."
      />
      {anyCountFailed ? (
        <LoadError>Some totals could not be loaded. Figures shown as — failed to load; the rest are live.</LoadError>
      ) : null}

      <StatCards items={stats} label="Platform totals" />

      <Panel title="Last 14 days" sub="Tickets served per day and new organisations per day." label="Last 14 days">
        {overview.days === null ? (
          <p className={styles.empty}>Daily activity could not be loaded right now.</p>
        ) : (
          <>
            <div className={styles.bars} role="img" aria-label="Bar chart of tickets and new organisations for the last 14 days">
              {overview.days.map((day) => (
                <div key={day.date} className={styles.barCol}>
                  <span className={styles.barValue}>{day.tickets > 0 ? day.tickets : ""}</span>
                  <div className={styles.barTrack}>
                    <span
                      className={styles.barTickets}
                      style={{ height: `${Math.max(3, (day.tickets / maxBar) * 100)}%` }}
                      title={`${day.tickets} tickets on ${day.date}`}
                    />
                    <span
                      className={styles.barOrgs}
                      style={{ height: `${Math.max(3, (day.organisations / maxBar) * 100)}%` }}
                      title={`${day.organisations} new organisations on ${day.date}`}
                    />
                  </div>
                  <span className={styles.barLabel}>{formatAdminDay(day.date).replace(/^[A-Za-z]+, /, "")}</span>
                </div>
              ))}
            </div>
            <div className={styles.legend}>
              <span className={styles.legendItem}>
                <span className={`${styles.legendSwatch} ${styles.legendTickets}`} /> Tickets
              </span>
              <span className={styles.legendItem}>
                <span className={`${styles.legendSwatch} ${styles.legendOrgs}`} /> New organisations
              </span>
            </div>
          </>
        )}
      </Panel>

      <Panel title="Needs attention" sub="Open items recorded in the platform data right now." label="Platform health">
        <ul className={styles.feed}>
          <li className={styles.feedItem}>
            <span className={styles.feedDot} aria-hidden="true" />
            <div>
              <p className={styles.feedLabel}>
                {formatAdminNumber(overview.health.unresolvedFlags)} unresolved attendance flags
              </p>
              <p className={styles.feedDetail}>
                Possible proxy attendance and duplicate scans awaiting review.{" "}
                <Link href="/admin/classes/flags">Open the flags queue</Link>
              </p>
            </div>
          </li>
          <li className={styles.feedItem}>
            <span className={styles.feedDot} aria-hidden="true" />
            <div>
              <p className={styles.feedLabel}>
                {formatAdminNumber(overview.health.pendingWithdrawals)} withdrawal requests pending
              </p>
              <p className={styles.feedDetail}>
                Lecturer and organisation payouts waiting on a decision. <Link href="/admin/billing/payouts">Open payouts</Link>
              </p>
            </div>
          </li>
        </ul>
      </Panel>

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

        <section className={styles.panel} aria-label="Live activity">
          <h2 className={styles.panelTitle}>Live activity</h2>
          <p className={styles.panelSub}>
            The latest events recorded across every organisation. <Link href="/admin/activity">Full feed</Link>
          </p>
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
                      {[item.detail, item.orgName, formatAdminDate(item.at)]
                        .filter((part) => part && part !== "—")
                        .join(" · ")}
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
