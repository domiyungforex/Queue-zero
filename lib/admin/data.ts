import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createJoinSupabaseClient } from "@/lib/db/join-server";
import { isAdminTable, type AdminTable } from "@/lib/admin/tables";

/**
 * Server-side data access for the platform admin panel. Every function uses
 * the service-role client (see lib/db/join-server) and fails soft: a failed
 * section resolves null so the page can show its error state instead of
 * crashing, and an empty table resolves a real empty result.
 */
export function createAdminDb(): SupabaseClient {
  // The generated Database types predate some admin reads (platform_admins,
  // cross-tenant selects); use the untyped client view, the same pattern as
  // lib/academic/data.ts. Callers must gate with requirePlatformAdmin first.
  return createJoinSupabaseClient() as unknown as SupabaseClient;
}

type Row = Record<string, unknown>;

export function asRow(value: unknown): Row {
  return value !== null && typeof value === "object" ? (value as Row) : {};
}

export function asString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

export async function exactCount(
  db: SupabaseClient,
  table: string,
  filter?: { column: string; value: string },
): Promise<number | null> {
  try {
    let query = db.from(table).select("*", { count: "exact", head: true });
    if (filter) query = query.eq(filter.column, filter.value);
    const { count, error } = await query;
    if (error) return null;
    return count ?? 0;
  } catch {
    return null;
  }
}

export type OrganisationSummary = {
  id: string;
  name: string;
  sector: string | null;
  plan: string;
  status: string | null;
  members: number | null;
  queues: number | null;
  mode: string | null;
  createdAt: string | null;
};

export async function enrichOrganisations(db: SupabaseClient, businesses: Row[]): Promise<OrganisationSummary[]> {
  const ids = businesses.map((b) => asString(b.id)).filter((id): id is string => id !== null);
  const [memberRows, queueRows, subscriptionRows] = await Promise.all([
    ids.length
      ? db.from("business_members").select("business_id").in("business_id", ids)
      : Promise.resolve({ data: [] as Row[], error: null }),
    ids.length
      ? db.from("queues").select("business_id").in("business_id", ids)
      : Promise.resolve({ data: [] as Row[], error: null }),
    ids.length
      ? db.from("subscriptions").select("business_id, plan, status").in("business_id", ids)
      : Promise.resolve({ data: [] as Row[], error: null }),
  ]);
  const countBy = (rows: Row[] | null) => {
    if (!rows) return null;
    const map = new Map<string, number>();
    for (const row of rows) {
      const id = asString(row.business_id);
      if (id) map.set(id, (map.get(id) ?? 0) + 1);
    }
    return map;
  };
  const memberCounts = memberRows.error ? null : countBy(memberRows.data as Row[] | null);
  const queueCounts = queueRows.error ? null : countBy(queueRows.data as Row[] | null);
  const subscriptions = new Map<string, Row>();
  if (!subscriptionRows.error && subscriptionRows.data) {
    for (const row of subscriptionRows.data as Row[]) {
      const id = asString(row.business_id);
      if (id) subscriptions.set(id, row);
    }
  }
  return businesses.map((business) => {
    const id = asString(business.id) ?? "";
    const subscription = subscriptions.get(id);
    return {
      id,
      name: asString(business.name) ?? "Unnamed organisation",
      sector: asString(business.institution_type) ?? asString(business.industry),
      plan: asString(subscription?.plan) ?? asString(business.subscription_tier) ?? "FREE",
      status: asString(subscription?.status),
      members: memberCounts ? (memberCounts.get(id) ?? 0) : null,
      queues: queueCounts ? (queueCounts.get(id) ?? 0) : null,
      mode: asString(business.organization_mode),
      createdAt: asString(business.created_at),
    };
  });
}

export type AdminOverview = {
  counts: {
    organisations: number | null;
    people: number | null;
    ticketsToday: number | null;
    bookingsToday: number | null;
    activeSubscriptions: number | null;
  };
  organisations: OrganisationSummary[] | null;
  activity: ActivityItem[] | null;
};

export type ActivityItem = {
  key: string;
  label: string;
  detail: string;
  at: string | null;
};

async function activityFeed(db: SupabaseClient): Promise<ActivityItem[] | null> {
  const [operations, businessEvents, ticketEvents] = await Promise.all([
    db
      .from("operations_events")
      .select("id, organization_id, subject_type, event_type, actor_type, created_at")
      .order("created_at", { ascending: false })
      .limit(10),
    db
      .from("business_events")
      .select("id, business_id, type, created_at")
      .order("created_at", { ascending: false })
      .limit(10),
    db
      .from("ticket_events")
      .select("id, ticket_id, queue_id, type, actor_type, created_at")
      .order("created_at", { ascending: false })
      .limit(10),
  ]);

  const orgIds = new Set<string>();
  const queueIds = new Set<string>();
  if (!operations.error) for (const row of (operations.data ?? []) as Row[]) { const id = asString(row.organization_id); if (id) orgIds.add(id); }
  if (!businessEvents.error) for (const row of (businessEvents.data ?? []) as Row[]) { const id = asString(row.business_id); if (id) orgIds.add(id); }
  if (!ticketEvents.error) for (const row of (ticketEvents.data ?? []) as Row[]) { const id = asString(row.queue_id); if (id) queueIds.add(id); }

  const queueBusiness = new Map<string, string>();
  if (queueIds.size) {
    const { data } = await db.from("queues").select("id, business_id").in("id", [...queueIds]);
    for (const row of (data ?? []) as Row[]) {
      const queueId = asString(row.id);
      const businessId = asString(row.business_id);
      if (queueId && businessId) { queueBusiness.set(queueId, businessId); orgIds.add(businessId); }
    }
  }
  const orgNames = new Map<string, string>();
  if (orgIds.size) {
    const { data } = await db.from("businesses").select("id, name").in("id", [...orgIds]);
    for (const row of (data ?? []) as Row[]) {
      const id = asString(row.id);
      if (id) orgNames.set(id, asString(row.name) ?? "Organisation");
    }
  }

  const items: ActivityItem[] = [];
  if (!operations.error) {
    for (const row of (operations.data ?? []) as Row[]) {
      const orgId = asString(row.organization_id);
      items.push({
        key: `op-${asString(row.id) ?? items.length}`,
        label: asString(row.event_type) ?? "Operations event",
        detail: [asString(row.subject_type), orgId ? orgNames.get(orgId) : null].filter(Boolean).join(" · "),
        at: asString(row.created_at),
      });
    }
  }
  if (!businessEvents.error) {
    for (const row of (businessEvents.data ?? []) as Row[]) {
      const orgId = asString(row.business_id);
      items.push({
        key: `biz-${asString(row.id) ?? items.length}`,
        label: asString(row.type) ?? "Business event",
        detail: orgId ? (orgNames.get(orgId) ?? "") : "",
        at: asString(row.created_at),
      });
    }
  }
  if (!ticketEvents.error) {
    for (const row of (ticketEvents.data ?? []) as Row[]) {
      const queueId = asString(row.queue_id);
      const orgId = queueId ? queueBusiness.get(queueId) : undefined;
      items.push({
        key: `tkt-${asString(row.id) ?? items.length}`,
        label: `Ticket ${asString(row.type) ?? "event"}`,
        detail: [asString(row.actor_type), orgId ? orgNames.get(orgId) : null].filter(Boolean).join(" · "),
        at: asString(row.created_at),
      });
    }
  }
  if (operations.error && businessEvents.error && ticketEvents.error) return null;
  return items
    .sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""))
    .slice(0, 10);
}

export async function getAdminOverview(): Promise<AdminOverview> {
  let db: SupabaseClient;
  try {
    db = createAdminDb();
  } catch {
    return {
      counts: { organisations: null, people: null, ticketsToday: null, bookingsToday: null, activeSubscriptions: null },
      organisations: null,
      activity: null,
    };
  }
  const today = new Date().toISOString().slice(0, 10);
  const [organisations, members, students, ticketsToday, bookingsToday, activeSubscriptions, latest, activity] =
    await Promise.all([
      exactCount(db, "businesses"),
      exactCount(db, "business_members"),
      exactCount(db, "school_profiles"),
      exactCount(db, "tickets", { column: "service_date", value: today }),
      exactCount(db, "bookings", { column: "booking_date", value: today }),
      exactCount(db, "subscriptions", { column: "status", value: "active" }),
      db
        .from("businesses")
        .select("id, name, industry, institution_type, subscription_tier, organization_mode, created_at")
        .order("created_at", { ascending: false })
        .limit(10),
      activityFeed(db).catch(() => null),
    ]);
  return {
    counts: {
      organisations,
      people: members === null || students === null ? null : members + students,
      ticketsToday,
      bookingsToday,
      activeSubscriptions,
    },
    organisations: latest.error ? null : await enrichOrganisations(db, (latest.data ?? []) as Row[]),
    activity,
  };
}

export async function listOrganisations(search: string): Promise<{ rows: OrganisationSummary[]; total: number } | null> {
  try {
    const db = createAdminDb();
    let query = db
      .from("businesses")
      .select("id, name, industry, institution_type, subscription_tier, created_at", { count: "exact" })
      .order("created_at", { ascending: false })
      .limit(100);
    const term = search.trim().replace(/[%_\\]/g, "");
    if (term) query = query.ilike("name", `%${term}%`);
    const { data, count, error } = await query;
    if (error) return null;
    return { rows: await enrichOrganisations(db, (data ?? []) as Row[]), total: count ?? (data ?? []).length };
  } catch {
    return null;
  }
}

export type OrganisationDetail = {
  business: Row;
  members: Row[] | null;
  units: Row[] | null;
  queues: Row[] | null;
  subscription: Row | null;
  recentTickets: Row[] | null;
};

export async function getOrganisationDetail(id: string): Promise<OrganisationDetail | null> {
  try {
    const db = createAdminDb();
    const { data: business, error } = await db.from("businesses").select("*").eq("id", id).maybeSingle();
    if (error || !business) return null;
    const [members, units, queues, subscription] = await Promise.all([
      db.from("business_members").select("*").eq("business_id", id).order("created_at", { ascending: true }),
      db.from("organization_units").select("*").eq("organization_id", id).order("created_at", { ascending: true }),
      db.from("queues").select("*").eq("business_id", id).order("created_at", { ascending: false }),
      db.from("subscriptions").select("*").eq("business_id", id).maybeSingle(),
    ]);
    const queueRows = queues.error ? null : ((queues.data ?? []) as Row[]);
    let recentTickets: Row[] | null = [];
    if (queueRows && queueRows.length) {
      const queueIds = queueRows.map((q) => asString(q.id)).filter((v): v is string => v !== null);
      const tickets = await db
        .from("tickets")
        .select("id, queue_id, display_number, status, customer_name, joined_at, created_at")
        .in("queue_id", queueIds)
        .order("created_at", { ascending: false })
        .limit(10);
      recentTickets = tickets.error ? null : ((tickets.data ?? []) as Row[]);
    }
    return {
      business: asRow(business),
      members: members.error ? null : ((members.data ?? []) as Row[]),
      units: units.error ? null : ((units.data ?? []) as Row[]),
      queues: queueRows,
      subscription: subscription.error ? null : subscription.data ? asRow(subscription.data) : null,
      recentTickets,
    };
  } catch {
    return null;
  }
}

export const EXPLORER_PAGE_SIZE = 50;

export type TablePage = {
  rows: Row[];
  columns: string[];
  total: number;
  orderedByCreatedAt: boolean;
};

/** One read-only page of an allowlisted table, newest first when possible. */
export async function getTablePage(table: AdminTable, page: number): Promise<TablePage | null> {
  if (!isAdminTable(table)) return null;
  try {
    const db = createAdminDb();
    const from = page * EXPLORER_PAGE_SIZE;
    const to = from + EXPLORER_PAGE_SIZE - 1;
    const ordered = await db
      .from(table)
      .select("*", { count: "exact" })
      .order("created_at", { ascending: false })
      .range(from, to);
    if (!ordered.error) {
      const rows = (ordered.data ?? []) as Row[];
      return {
        rows,
        columns: rows.length ? Object.keys(rows[0]) : [],
        total: ordered.count ?? rows.length,
        orderedByCreatedAt: true,
      };
    }
    // The table has no created_at column (or ordering failed): read unordered.
    const plain = await db.from(table).select("*", { count: "exact" }).range(from, to);
    if (plain.error) return null;
    const rows = (plain.data ?? []) as Row[];
    return {
      rows,
      columns: rows.length ? Object.keys(rows[0]) : [],
      total: plain.count ?? rows.length,
      orderedByCreatedAt: false,
    };
  } catch {
    return null;
  }
}

export async function getTableCount(table: AdminTable): Promise<number | null> {
  try {
    return await exactCount(createAdminDb(), table);
  } catch {
    return null;
  }
}
