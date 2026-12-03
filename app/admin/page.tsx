import Link from "next/link";
import {
  Banknote,
  Building2,
  CalendarCheck,
  CreditCard,
  GraduationCap,
  Layers,
  Ticket,
  Users,
} from "lucide-react";
import { getOverviewV2, getPrimaryMetrics } from "@/lib/admin/queries";
import {
  formatAdminDate,
  formatAdminDay,
  formatAdminNumber,
  formatAdminPercent,
  formatMoneyMinor,
} from "@/lib/admin/format";
import { OrganisationsTable } from "./organisations-table";
import { LoadError, PageHead, Panel, StatCards } from "./ui";
import styles from "./admin.module.css";

export const dynamic = "force-dynamic";

export default async function AdminOverviewPage() {
  const [overview, metrics] = await Promise.all([getOverviewV2(), getPrimaryMetrics()]);
  const counts = overview.counts;
  const numberCountUp = (value: number | null) =>
    typeof value === "number" ? { to: value, kind: "number" as const } : undefined;
  const stats = [
    {
      label: "Organisations",
      value: formatAdminNumber(counts.organisations),
      icon: <Building2 size={20} />,
      countUp: numberCountUp(counts.organisations),
    },
    {
      label: "People",
      value: formatAdminNumber(counts.people),
      icon: <Users size={20} />,
      countUp: numberCountUp(counts.people),
    },
    {
      label: "Queues",
      value: formatAdminNumber(counts.queues),
      icon: <Layers size={20} />,
      countUp: numberCountUp(counts.queues),
    },
    {
      label: "Tickets today",
      value: formatAdminNumber(counts.ticketsToday),
      icon: <Ticket size={20} />,
      countUp: numberCountUp(counts.ticketsToday),
    },
    {
      label: "Bookings today",
      value: formatAdminNumber(counts.bookingsToday),
      icon: <CalendarCheck size={20} />,
      countUp: numberCountUp(counts.bookingsToday),
    },
    {
      label: "Attendance records",
      value: formatAdminNumber(counts.attendanceRecords),
      icon: <GraduationCap size={20} />,
      countUp: numberCountUp(counts.attendanceRecords),
    },
    {
      label: "Active subscriptions",
      value: formatAdminNumber(counts.activeSubscriptions),
      icon: <CreditCard size={20} />,
      countUp: numberCountUp(counts.activeSubscriptions),
    },
    {
      label: "Revenue (confirmed student payments)",
      value: formatMoneyMinor(counts.revenueMinor, "NGN"),
      icon: <Banknote size={20} />,
      countUp:
        typeof counts.revenueMinor === "number"
          ? { to: counts.revenueMinor, kind: "money" as const, currency: "NGN" }
          : undefined,
    },
  ];
  const anyCountFailed = Object.values(counts).some((value) => value === null);
  const maxBar = overview.days ? Math.max(1, ...overview.days.map((day) => Math.max(day.tickets, day.organisations))) : 1;
  const peakTickets = overview.days ? Math.max(0, ...overview.days.map((day) => day.tickets)) : 0;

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

      <Panel
        title="Primary metrics"
        sub="The three governed metrics from the 30 day measurement plan, computed the same way every day. Raw counts first, percentages second."
        label="Primary metrics"
      >
        <div className={styles.cards}>
          <div className={styles.card}>
            <p className={styles.cardLabel}>Onboarding conversion, last 30 days</p>
            <p className={styles.cardValue}>
              {metrics.onboarding
                ? `${formatAdminNumber(metrics.onboarding.activated)} of ${formatAdminNumber(metrics.onboarding.created)}`
                : "—"}
            </p>
            <p className={styles.feedDetail}>
              {metrics.onboarding
                ? `Organisations created in the last 30 days that have a queue or have opened an attendance session (${formatAdminPercent(metrics.onboarding.activated, metrics.onboarding.created)} activated).`
                : "This metric could not be loaded right now."}
            </p>
          </div>
          <div className={styles.card}>
            <p className={styles.cardLabel}>Verified attendance usage, last 30 days</p>
            <p className={styles.cardValue}>{metrics.attendance ? formatAdminNumber(metrics.attendance.sessions) : "—"}</p>
            <p className={styles.feedDetail}>
              {metrics.attendance
                ? `Attendance sessions with at least one verified check-in, ${formatAdminNumber(metrics.attendance.verifiedCheckIns)} verified check-ins in total. A verified check-in is a check-in whose location was verified inside the session zone. Counts are check-in events, not individual students.`
                : "This metric could not be loaded right now."}
            </p>
          </div>
          <div className={styles.card}>
            <p className={styles.cardLabel}>Organisational retention, weekly</p>
            <p className={styles.cardValue}>
              {metrics.retention
                ? `${formatAdminNumber(metrics.retention.returned)} of ${formatAdminNumber(metrics.retention.activeEarlier)}`
                : "—"}
            </p>
            <p className={styles.feedDetail}>
              {metrics.retention
                ? `Organisations active in the 7 days before last that were active again in the last 7 days (${formatAdminPercent(metrics.retention.returned, metrics.retention.activeEarlier)} returned). Active means a ticket served or an attendance session opened.`
                : "This metric could not be loaded right now."}
            </p>
          </div>
        </div>
      </Panel>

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
                      className={`${styles.barTickets} ${
                        day.tickets > 0 && day.tickets === peakTickets ? styles.barTicketsHot : ""
                      }`}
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
                <span className={`${styles.legendSwatch} ${styles.legendHot}`} /> Peak day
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
