import Link from "next/link";
import { notFound } from "next/navigation";
import { getOrganisationDetailV2, type Row } from "@/lib/admin/queries";
import { formatAdminDate, formatAdminNumber } from "@/lib/admin/format";
import { AdminTable, PageHead, Panel, RecordFields, StatCards, StatusBadge } from "../../ui";
import { AdminActions } from "./admin-actions";
import styles from "../../admin.module.css";

export const dynamic = "force-dynamic";

function str(row: Row, key: string): string | null {
  const value = row[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

function dateCell(row: Row, key: string) {
  return formatAdminDate(str(row, key));
}

export default async function AdminOrganisationDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const detail = await getOrganisationDetailV2(id);
  if (!detail) notFound();
  const business = detail.business;
  const name = str(business, "name") ?? "Organisation";

  return (
    <>
      <PageHead
        eyebrow={<Link href="/admin/organisations">Organisations</Link>}
        title={name}
        subtitle={[
          str(business, "industry"),
          str(business, "institution_type")?.replaceAll("_", " "),
          str(business, "organization_mode"),
          `Joined ${formatAdminDate(str(business, "created_at"))}`,
        ]
          .filter(Boolean)
          .join(" · ")}
      />

      <Panel title="Record" sub="The full organisation record as stored.">
        <RecordFields record={business} />
      </Panel>

      <Panel title="Subscription" sub={detail.planName ? `Plan: ${detail.planName}` : undefined}>
        {detail.subscription === null ? (
          <p className={styles.empty}>
            No subscription record. The organisation is on its stored tier ({str(business, "subscription_tier") ?? "FREE"}).
          </p>
        ) : (
          <RecordFields record={detail.subscription} />
        )}
      </Panel>

      <Panel title="Admin actions" sub="Platform controls for this organisation. Changes apply immediately.">
        <AdminActions
          businessId={id}
          hasWorkspaceProfile={detail.workspaceProfile !== null}
          verificationStatus={detail.workspaceProfile ? str(detail.workspaceProfile, "verification_status") : null}
          legalName={detail.workspaceProfile ? str(detail.workspaceProfile, "legal_name") : null}
          subscription={
            detail.subscription
              ? {
                  plan: str(detail.subscription, "plan"),
                  status: str(detail.subscription, "status"),
                  periodEnd: str(detail.subscription, "current_period_end")
                    ? formatAdminDate(str(detail.subscription, "current_period_end"))
                    : null,
                }
              : null
          }
          storedTier={str(business, "subscription_tier")}
        />
      </Panel>

      <Panel
        title="Members"
        sub={detail.members ? `${detail.members.length} member${detail.members.length === 1 ? "" : "s"}` : undefined}
      >
        <AdminTable
          rows={detail.members}
          emptyText="No members yet."
          columns={[
            {
              key: "personName",
              label: "Member",
              render: (row) => row.personName ?? str(row, "clerk_user_id") ?? "Member",
            },
            { key: "personEmail", label: "Email", render: (row) => row.personEmail ?? "—" },
            { key: "role", label: "Role", render: (row) => <StatusBadge value={str(row, "role")} /> },
            { key: "created_at", label: "Joined", render: (row) => dateCell(row, "created_at") },
          ]}
        />
      </Panel>

      <Panel title="Units">
        <AdminTable
          rows={detail.units}
          emptyText="No units yet."
          columns={[
            { key: "name", label: "Unit" },
            { key: "type", label: "Type", render: (row) => (str(row, "type") ?? "—").replaceAll("_", " ") },
            { key: "status", label: "Status", render: (row) => <StatusBadge value={str(row, "status")} /> },
          ]}
        />
      </Panel>

      <Panel title="Queues" sub="Ticket counts are for today.">
        <AdminTable
          rows={detail.queues}
          emptyText="No queues yet."
          columns={[
            {
              key: "name",
              label: "Queue",
              render: (row) => <Link href="/admin/queues">{str(row, "name") ?? "Queue"}</Link>,
            },
            { key: "status", label: "Status", render: (row) => <StatusBadge value={str(row, "status")} /> },
            { key: "ticketsToday", label: "Tickets today", render: (row) => formatAdminNumber(row.ticketsToday) },
            { key: "waitingToday", label: "Waiting now", render: (row) => formatAdminNumber(row.waitingToday) },
            { key: "created_at", label: "Created", render: (row) => dateCell(row, "created_at") },
          ]}
        />
      </Panel>

      <StatCards
        label="Organisation bookings and classes"
        items={[
          { label: "Bookings (all time)", value: formatAdminNumber(detail.bookings.total) },
          { label: "Class sessions", value: formatAdminNumber(detail.classes.sessions) },
          { label: "Attendance records", value: formatAdminNumber(detail.classes.records) },
          { label: "Unresolved flags", value: formatAdminNumber(detail.classes.unresolvedFlags) },
        ]}
      />

      <Panel title="Bookings by status">
        {detail.bookings.total === null ? (
          <p className={styles.empty}>Bookings could not be loaded.</p>
        ) : detail.bookings.byStatus.length === 0 ? (
          <p className={styles.empty}>No bookings yet.</p>
        ) : (
          <div className={styles.chips}>
            {detail.bookings.byStatus.map((entry) => (
              <span key={entry.status} className={styles.chip}>
                {entry.status.replaceAll("_", " ")} · {entry.count}
              </span>
            ))}
          </div>
        )}
        <AdminTable
          rows={detail.bookings.recent}
          emptyText="No recent bookings."
          errorText="Recent bookings could not be loaded."
          columns={[
            { key: "customer_name", label: "Customer" },
            { key: "booking_reference", label: "Reference" },
            {
              key: "when",
              label: "When",
              render: (row) => `${str(row, "booking_date") ?? ""} ${str(row, "start_time") ?? ""}`.trim() || "—",
            },
            { key: "status", label: "Status", render: (row) => <StatusBadge value={str(row, "status")} /> },
          ]}
        />
      </Panel>

      <Panel title="Recent tickets">
        <AdminTable
          rows={detail.recentTickets}
          emptyText="No tickets yet."
          columns={[
            {
              key: "display_number",
              label: "Ticket",
              render: (row) => <Link href={`/admin/tickets/${str(row, "id") ?? ""}`}>{str(row, "display_number") ?? "Ticket"}</Link>,
            },
            { key: "status", label: "Status", render: (row) => <StatusBadge value={str(row, "status")} /> },
            { key: "customer_name", label: "Customer" },
            { key: "joined_at", label: "Joined", render: (row) => dateCell(row, "joined_at") },
          ]}
        />
      </Panel>

      <Panel title="Recent activity" sub="Events recorded for this organisation.">
        {detail.activity === null ? (
          <p className={styles.empty}>Activity could not be loaded right now.</p>
        ) : detail.activity.length === 0 ? (
          <p className={styles.empty}>No activity recorded for this organisation yet.</p>
        ) : (
          <ul className={styles.feed}>
            {detail.activity.map((item) => (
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
      </Panel>
    </>
  );
}
