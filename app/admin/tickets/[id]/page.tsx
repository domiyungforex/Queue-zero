import Link from "next/link";
import { notFound } from "next/navigation";
import { getTicketDetail, type Row } from "@/lib/admin/queries";
import { formatAdminDate, formatCellValue } from "@/lib/admin/format";
import { PageHead, Panel, RecordFields, StatusBadge } from "../../ui";
import styles from "../../admin.module.css";

export const dynamic = "force-dynamic";

function str(row: Row, key: string): string | null {
  const value = row[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

export default async function AdminTicketDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const detail = await getTicketDetail(id);
  if (!detail) notFound();
  const ticket = detail.ticket;

  return (
    <>
      <PageHead
        eyebrow={<Link href="/admin/tickets">Tickets</Link>}
        title={`Ticket ${str(ticket, "display_number") ?? ""}`}
        subtitle={[
          detail.queue ? str(detail.queue, "name") : null,
          detail.organisationName,
          str(ticket, "customer_name"),
        ]
          .filter(Boolean)
          .join(" · ")}
      />

      <Panel title="Ticket record">
        <RecordFields record={ticket} skip={["public_token"]} />
      </Panel>

      <Panel title="Queue">
        {detail.queue ? (
          <>
            <RecordFields record={detail.queue} />
            <p className={styles.panelSub} style={{ marginTop: 12 }}>
              Status: <StatusBadge value={str(detail.queue, "status")} /> ·{" "}
              <Link href="/admin/queues">Open queues</Link>
            </p>
          </>
        ) : (
          <p className={styles.empty}>The queue for this ticket could not be loaded.</p>
        )}
      </Panel>

      <Panel title="Timeline" sub="Every event recorded for this ticket, in order.">
        {detail.events === null ? (
          <p className={styles.empty}>The timeline could not be loaded right now.</p>
        ) : detail.events.length === 0 ? (
          <p className={styles.empty}>No events recorded for this ticket yet.</p>
        ) : (
          <ul className={styles.feed}>
            {detail.events.map((event, index) => (
              <li key={str(event, "id") ?? `${index}`} className={styles.feedItem}>
                <span className={styles.feedDot} aria-hidden="true" />
                <div>
                  <p className={styles.feedLabel}>{(str(event, "type") ?? "event").replaceAll("_", " ")}</p>
                  <p className={styles.timelineMeta}>
                    {[
                      str(event, "actor_type"),
                      formatAdminDate(str(event, "created_at")),
                      event.metadata ? formatCellValue(event.metadata) : null,
                    ]
                      .filter((part) => part && part !== "—" && part !== "{}")
                      .join(" · ")}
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
