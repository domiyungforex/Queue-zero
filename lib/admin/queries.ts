import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  asRow,
  asString,
  createAdminDb,
  enrichOrganisations,
  exactCount,
  type OrganisationSummary,
} from "@/lib/admin/data";
import { sanitizeSearchTerm } from "@/lib/admin/format";

/**
 * Purpose-built queries for the v2 platform admin pages. Same rules as
 * lib/admin/data.ts: service-role client only, every function fails soft
 * (null on error) so pages render their error state, and empty tables
 * resolve real empty results. Callers must gate with requirePlatformAdmin.
 */

export const ADMIN_PAGE_SIZE = 25;

export type Row = Record<string, unknown>;
export type Paged<T> = { rows: T[]; total: number };

function dbOrNull(): SupabaseClient | null {
  try {
    return createAdminDb();
  } catch {
    return null;
  }
}

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

function rangeFor(page: number, pageSize: number): { from: number; to: number } {
  const from = (page - 1) * pageSize;
  return { from, to: from + pageSize - 1 };
}

/** Organisation id → name for the given ids; missing ids stay absent. */
export async function resolveOrgNames(db: SupabaseClient, ids: Iterable<string>): Promise<Map<string, string>> {
  const unique = [...new Set(ids)].filter(Boolean);
  const names = new Map<string, string>();
  if (!unique.length) return names;
  const { data, error } = await db.from("businesses").select("id, name").in("id", unique);
  if (error) return names;
  for (const row of (data ?? []) as Row[]) {
    const id = asString(row.id);
    if (id) names.set(id, asString(row.name) ?? "Organisation");
  }
  return names;
}

/** People records (id → row) for student/staff name and email resolution. */
async function resolvePeople(db: SupabaseClient, personIds: Iterable<string>): Promise<Map<string, Row>> {
  const unique = [...new Set(personIds)].filter(Boolean);
  const people = new Map<string, Row>();
  if (!unique.length) return people;
  const { data, error } = await db.from("people").select("id, full_name, email, clerk_user_id, organization_id").in("id", unique);
  if (error) return people;
  for (const row of (data ?? []) as Row[]) {
    const id = asString(row.id);
    if (id) people.set(id, row);
  }
  return people;
}

/** Ids of people whose name matches the term (for cross-table search). */
async function peopleIdsMatching(db: SupabaseClient, term: string): Promise<string[]> {
  if (!term) return [];
  const { data, error } = await db.from("people").select("id").ilike("full_name", `%${term}%`).limit(500);
  if (error) return [];
  return ((data ?? []) as Row[]).map((row) => asString(row.id)).filter((v): v is string => v !== null);
}

/** Make a term safe inside a PostgREST .or() filter string. */
function orTerm(term: string): string {
  return term.replace(/[,()]/g, " ").trim();
}

// ---------------------------------------------------------------------------
// Activity feed (shared by Overview, organisation detail and Activity page)
// ---------------------------------------------------------------------------

export type ActivitySource = "operations" | "business" | "ticket";

export type AdminActivityItem = {
  key: string;
  source: ActivitySource;
  label: string;
  detail: string;
  orgId: string | null;
  orgName: string | null;
  at: string | null;
};

function operationItem(row: Row, orgName: string | null): AdminActivityItem {
  const orgId = asString(row.organization_id);
  return {
    key: `op-${asString(row.id) ?? Math.random()}`,
    source: "operations",
    label: asString(row.event_type) ?? "Operations event",
    detail: [asString(row.subject_type), asString(row.actor_type)].filter(Boolean).join(" · "),
    orgId,
    orgName,
    at: asString(row.created_at),
  };
}

function businessItem(row: Row, orgName: string | null): AdminActivityItem {
  const orgId = asString(row.business_id);
  return {
    key: `biz-${asString(row.id) ?? Math.random()}`,
    source: "business",
    label: asString(row.type) ?? "Business event",
    detail: "",
    orgId,
    orgName,
    at: asString(row.created_at),
  };
}

function ticketItem(row: Row, orgName: string | null, orgId: string | null): AdminActivityItem {
  return {
    key: `tkt-${asString(row.id) ?? Math.random()}`,
    source: "ticket",
    label: `Ticket ${asString(row.type) ?? "event"}`,
    detail: asString(row.actor_type) ?? "",
    orgId,
    orgName,
    at: asString(row.created_at),
  };
}

export async function listActivity(opts: {
  source?: ActivitySource | null;
  orgId?: string | null;
  page?: number;
  pageSize?: number;
}): Promise<Paged<AdminActivityItem> | null> {
  const db = dbOrNull();
  if (!db) return null;
  const page = opts.page ?? 1;
  const pageSize = opts.pageSize ?? ADMIN_PAGE_SIZE;
  const window = page * pageSize;
  const sources: ActivitySource[] = opts.source ? [opts.source] : ["operations", "business", "ticket"];

  try {
    const collected: AdminActivityItem[] = [];
    let total = 0;
    let anyOk = false;

    // Ticket events resolve their organisation through their queue.
    let orgQueueIds: string[] | null = null;
    if (opts.orgId && sources.includes("ticket")) {
      const { data } = await db.from("queues").select("id").eq("business_id", opts.orgId).limit(2000);
      orgQueueIds = ((data ?? []) as Row[]).map((row) => asString(row.id)).filter((v): v is string => v !== null);
    }

    if (sources.includes("operations")) {
      let query = db
        .from("operations_events")
        .select("id, organization_id, subject_type, event_type, actor_type, created_at", { count: "exact" })
        .order("created_at", { ascending: false })
        .limit(window);
      if (opts.orgId) query = query.eq("organization_id", opts.orgId);
      const { data, count, error } = await query;
      if (!error) {
        anyOk = true;
        total += count ?? 0;
        const rows = (data ?? []) as Row[];
        const names = await resolveOrgNames(db, rows.map((r) => asString(r.organization_id) ?? ""));
        for (const row of rows) {
          const orgId = asString(row.organization_id);
          collected.push(operationItem(row, orgId ? (names.get(orgId) ?? null) : null));
        }
      }
    }

    if (sources.includes("business")) {
      let query = db
        .from("business_events")
        .select("id, business_id, type, created_at", { count: "exact" })
        .order("created_at", { ascending: false })
        .limit(window);
      if (opts.orgId) query = query.eq("business_id", opts.orgId);
      const { data, count, error } = await query;
      if (!error) {
        anyOk = true;
        total += count ?? 0;
        const rows = (data ?? []) as Row[];
        const names = await resolveOrgNames(db, rows.map((r) => asString(r.business_id) ?? ""));
        for (const row of rows) {
          const orgId = asString(row.business_id);
          collected.push(businessItem(row, orgId ? (names.get(orgId) ?? null) : null));
        }
      }
    }

    if (sources.includes("ticket")) {
      if (orgQueueIds !== null && orgQueueIds.length === 0) {
        anyOk = true; // organisation has no queues, so no ticket events
      } else {
        let query = db
          .from("ticket_events")
          .select("id, ticket_id, queue_id, type, actor_type, created_at", { count: "exact" })
          .order("created_at", { ascending: false })
          .limit(window);
        if (orgQueueIds) query = query.in("queue_id", orgQueueIds);
        const { data, count, error } = await query;
        if (!error) {
          anyOk = true;
          total += count ?? 0;
          const rows = (data ?? []) as Row[];
          const queueBusiness = new Map<string, string>();
          const queueIds = [...new Set(rows.map((r) => asString(r.queue_id)).filter((v): v is string => v !== null))];
          if (queueIds.length) {
            const { data: queues } = await db.from("queues").select("id, business_id").in("id", queueIds);
            for (const queue of (queues ?? []) as Row[]) {
              const qid = asString(queue.id);
              const bid = asString(queue.business_id);
              if (qid && bid) queueBusiness.set(qid, bid);
            }
          }
          const names = await resolveOrgNames(db, queueBusiness.values());
          for (const row of rows) {
            const orgId = queueBusiness.get(asString(row.queue_id) ?? "") ?? null;
            collected.push(ticketItem(row, orgId ? (names.get(orgId) ?? null) : null, orgId));
          }
        }
      }
    }

    if (!anyOk) return null;
    collected.sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""));
    const { from } = rangeFor(page, pageSize);
    return { rows: collected.slice(from, from + pageSize), total };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------------

export type OverviewDay = { date: string; tickets: number; organisations: number };

export type OverviewV2 = {
  counts: {
    organisations: number | null;
    people: number | null;
    queues: number | null;
    ticketsToday: number | null;
    bookingsToday: number | null;
    attendanceRecords: number | null;
    activeSubscriptions: number | null;
    revenueMinor: number | null;
  };
  days: OverviewDay[] | null;
  organisations: OrganisationSummary[] | null;
  activity: AdminActivityItem[] | null;
  health: { unresolvedFlags: number | null; pendingWithdrawals: number | null };
};

/** Confirmed student payments in NGN, summed from the ledger (minor units). */
export async function sumLedgerRevenue(db: SupabaseClient): Promise<number | null> {
  try {
    const { data, error } = await db
      .from("financial_ledger")
      .select("amount_minor")
      .eq("status", "CONFIRMED")
      .eq("transaction_type", "STUDENT_PAYMENT")
      .eq("currency", "NGN")
      .limit(10000);
    if (error) return null;
    let total = 0;
    for (const row of (data ?? []) as Row[]) {
      const amount = row.amount_minor;
      if (typeof amount === "number") total += amount;
      else if (typeof amount === "string" && amount.trim() !== "" && !Number.isNaN(Number(amount))) total += Number(amount);
    }
    return total;
  } catch {
    return null;
  }
}

async function last14Days(db: SupabaseClient): Promise<OverviewDay[] | null> {
  const dates: string[] = [];
  const now = new Date();
  for (let i = 13; i >= 0; i--) {
    const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - i));
    dates.push(day.toISOString().slice(0, 10));
  }
  const start = dates[0];
  try {
    const [tickets, businesses] = await Promise.all([
      db.from("tickets").select("service_date").gte("service_date", start).limit(20000),
      db.from("businesses").select("created_at").gte("created_at", `${start}T00:00:00Z`).limit(5000),
    ]);
    if (tickets.error || businesses.error) return null;
    const ticketCounts = new Map<string, number>();
    for (const row of (tickets.data ?? []) as Row[]) {
      const day = asString(row.service_date);
      if (day) ticketCounts.set(day, (ticketCounts.get(day) ?? 0) + 1);
    }
    const orgCounts = new Map<string, number>();
    for (const row of (businesses.data ?? []) as Row[]) {
      const created = asString(row.created_at);
      if (created) {
        const day = created.slice(0, 10);
        orgCounts.set(day, (orgCounts.get(day) ?? 0) + 1);
      }
    }
    return dates.map((date) => ({
      date,
      tickets: ticketCounts.get(date) ?? 0,
      organisations: orgCounts.get(date) ?? 0,
    }));
  } catch {
    return null;
  }
}

export async function getOverviewV2(): Promise<OverviewV2> {
  const empty: OverviewV2 = {
    counts: {
      organisations: null,
      people: null,
      queues: null,
      ticketsToday: null,
      bookingsToday: null,
      attendanceRecords: null,
      activeSubscriptions: null,
      revenueMinor: null,
    },
    days: null,
    organisations: null,
    activity: null,
    health: { unresolvedFlags: null, pendingWithdrawals: null },
  };
  const db = dbOrNull();
  if (!db) return empty;
  const today = todayUtc();
  try {
    const [
      organisations,
      members,
      students,
      team,
      queues,
      ticketsToday,
      bookingsToday,
      attendanceRecords,
      activeSubscriptions,
      revenueMinor,
      days,
      latest,
      activity,
      unresolvedFlags,
      pendingWithdrawals,
    ] = await Promise.all([
      exactCount(db, "businesses"),
      exactCount(db, "business_members"),
      exactCount(db, "school_profiles"),
      exactCount(db, "team_profiles"),
      exactCount(db, "queues"),
      exactCount(db, "tickets", { column: "service_date", value: today }),
      exactCount(db, "bookings", { column: "booking_date", value: today }),
      exactCount(db, "attendance_records"),
      exactCount(db, "subscriptions", { column: "status", value: "active" }),
      sumLedgerRevenue(db),
      last14Days(db),
      db
        .from("businesses")
        .select("id, name, industry, institution_type, subscription_tier, organization_mode, created_at")
        .order("created_at", { ascending: false })
        .limit(10),
      listActivity({ page: 1, pageSize: 15 }),
      (async () => {
        const { count, error } = await db
          .from("attendance_flags")
          .select("*", { count: "exact", head: true })
          .is("resolved_at", null);
        return error ? null : (count ?? 0);
      })(),
      exactCount(db, "withdrawal_requests", { column: "status", value: "PENDING" }),
    ]);
    return {
      counts: {
        organisations,
        people: members === null || students === null || team === null ? null : members + students + team,
        queues,
        ticketsToday,
        bookingsToday,
        attendanceRecords,
        activeSubscriptions,
        revenueMinor,
      },
      days,
      organisations: latest.error ? null : await enrichOrganisations(db, (latest.data ?? []) as Row[]),
      activity: activity ? activity.rows : null,
      health: { unresolvedFlags, pendingWithdrawals },
    };
  } catch {
    return empty;
  }
}

// ---------------------------------------------------------------------------
// Primary metrics (governed definitions: the 30 day measurement plan adopted
// 2026-12-03). Same definitions every day, computed the same way, raw counts
// always beside any percentage. Each metric fails soft to null on its own so
// one broken read never blanks the others.
// ---------------------------------------------------------------------------

export type PrimaryMetrics = {
  /** Organisations created in the last 30 days, and how many of them are activated. */
  onboarding: { created: number; activated: number } | null;
  /** Attendance sessions in the last 30 days with a verified check-in, and total verified check-ins. */
  attendance: { sessions: number; verifiedCheckIns: number } | null;
  /** Organisations active in the 7 days before last that were active again in the last 7 days. */
  retention: { activeEarlier: number; returned: number } | null;
};

const METRIC_PAGE_SIZE = 1000;

type ColumnFilter = { column: string; gte?: string; lt?: string; eq?: string | boolean; in?: string[]; notNull?: boolean };

/**
 * Every value of one column across all pages of a filtered read, or null when
 * any page fails. Used to collect ids for distinct counting in memory.
 */
async function fetchColumnValues(
  db: SupabaseClient,
  table: string,
  column: string,
  filters: ColumnFilter[],
): Promise<string[] | null> {
  const values: string[] = [];
  for (let page = 0; page < 100; page++) {
    let query = db.from(table).select(column);
    for (const filter of filters) {
      if (filter.gte !== undefined) query = query.gte(filter.column, filter.gte);
      if (filter.lt !== undefined) query = query.lt(filter.column, filter.lt);
      if (filter.eq !== undefined) query = query.eq(filter.column, filter.eq);
      if (filter.in !== undefined) query = query.in(filter.column, filter.in);
      if (filter.notNull) query = query.not(filter.column, "is", null);
    }
    const { data, error } = await query.range(page * METRIC_PAGE_SIZE, page * METRIC_PAGE_SIZE + METRIC_PAGE_SIZE - 1);
    if (error) return null;
    const rows = (data ?? []) as unknown as Row[];
    for (const row of rows) {
      const value = asString(row[column]);
      if (value) values.push(value);
    }
    if (rows.length < METRIC_PAGE_SIZE) break;
  }
  return values;
}

async function onboardingMetric(db: SupabaseClient, sinceIso: string): Promise<PrimaryMetrics["onboarding"]> {
  const ids = await fetchColumnValues(db, "businesses", "id", [{ column: "created_at", gte: sinceIso }]);
  if (ids === null) return null;
  if (!ids.length) return { created: 0, activated: 0 };
  // Activated: the organisation has a queue (queues are created in the open
  // status) or has opened an attendance session (class_sessions.opened_at set).
  const [queueOwners, sessionOwners] = await Promise.all([
    fetchColumnValues(db, "queues", "business_id", [{ column: "business_id", in: ids }]),
    fetchColumnValues(db, "class_sessions", "organization_id", [
      { column: "organization_id", in: ids },
      { column: "opened_at", notNull: true },
    ]),
  ]);
  if (queueOwners === null || sessionOwners === null) return null;
  const created = new Set(ids);
  const activated = new Set([...queueOwners, ...sessionOwners].filter((id) => created.has(id)));
  return { created: created.size, activated: activated.size };
}

async function attendanceMetric(db: SupabaseClient, sinceIso: string): Promise<PrimaryMetrics["attendance"]> {
  // A verified check-in is an attendance record with a check-in time whose
  // location was verified inside the session zone (location_verified).
  const verifiedFilter: ColumnFilter[] = [
    { column: "check_in_at", gte: sinceIso },
    { column: "location_verified", eq: true },
  ];
  const [sessionIds, countResult] = await Promise.all([
    fetchColumnValues(db, "attendance_records", "class_session_id", verifiedFilter),
    db
      .from("attendance_records")
      .select("*", { count: "exact", head: true })
      .gte("check_in_at", sinceIso)
      .eq("location_verified", true),
  ]);
  if (sessionIds === null || countResult.error) return null;
  return { sessions: new Set(sessionIds).size, verifiedCheckIns: countResult.count ?? 0 };
}

/** Organisations with real activity in a window: a ticket served or an attendance session opened. */
async function activeOrganisations(db: SupabaseClient, startIso: string, endIso: string): Promise<Set<string> | null> {
  const [queueIds, sessionOwners] = await Promise.all([
    fetchColumnValues(db, "tickets", "queue_id", [
      { column: "status", eq: "completed" },
      { column: "completed_at", gte: startIso },
      { column: "completed_at", lt: endIso },
    ]),
    fetchColumnValues(db, "class_sessions", "organization_id", [
      { column: "opened_at", gte: startIso },
      { column: "opened_at", lt: endIso },
    ]),
  ]);
  if (queueIds === null || sessionOwners === null) return null;
  const active = new Set(sessionOwners);
  const uniqueQueueIds = [...new Set(queueIds)];
  if (uniqueQueueIds.length) {
    const queueOwners = await fetchColumnValues(db, "queues", "business_id", [{ column: "id", in: uniqueQueueIds }]);
    if (queueOwners === null) return null;
    for (const id of queueOwners) active.add(id);
  }
  return active;
}

async function retentionMetric(db: SupabaseClient, nowMs: number): Promise<PrimaryMetrics["retention"]> {
  const dayMs = 24 * 60 * 60 * 1000;
  const iso = (ms: number) => new Date(ms).toISOString();
  const [earlier, recent] = await Promise.all([
    activeOrganisations(db, iso(nowMs - 14 * dayMs), iso(nowMs - 7 * dayMs)),
    activeOrganisations(db, iso(nowMs - 7 * dayMs), iso(nowMs)),
  ]);
  if (earlier === null || recent === null) return null;
  let returned = 0;
  for (const id of earlier) if (recent.has(id)) returned++;
  return { activeEarlier: earlier.size, returned };
}

export async function getPrimaryMetrics(): Promise<PrimaryMetrics> {
  const empty: PrimaryMetrics = { onboarding: null, attendance: null, retention: null };
  const db = dbOrNull();
  if (!db) return empty;
  const nowMs = Date.now();
  const sinceIso = new Date(nowMs - 30 * 24 * 60 * 60 * 1000).toISOString();
  try {
    const [onboarding, attendance, retention] = await Promise.all([
      onboardingMetric(db, sinceIso),
      attendanceMetric(db, sinceIso),
      retentionMetric(db, nowMs),
    ]);
    return { onboarding, attendance, retention };
  } catch {
    return empty;
  }
}

/** Organisation options for filter dropdowns (id + name, alphabetical). */
export async function listOrganisationOptions(): Promise<Array<{ id: string; name: string }> | null> {
  const db = dbOrNull();
  if (!db) return null;
  try {
    const { data, error } = await db.from("businesses").select("id, name").order("name", { ascending: true }).limit(500);
    if (error) return null;
    return ((data ?? []) as Row[])
      .map((row) => ({ id: asString(row.id) ?? "", name: asString(row.name) ?? "Organisation" }))
      .filter((org) => org.id !== "");
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Organisations
// ---------------------------------------------------------------------------

export const SUBSCRIPTION_PLANS = ["FREE", "STARTER", "BUSINESS"] as const;
export const SUBSCRIPTION_STATUSES = ["pending", "active", "past_due", "cancelled", "expired"] as const;

export async function listOrganisationsV2(opts: {
  search: string;
  plan: string;
  status: string;
  page: number;
}): Promise<Paged<OrganisationSummary> | null> {
  const db = dbOrNull();
  if (!db) return null;
  const search = sanitizeSearchTerm(opts.search);
  const plan = SUBSCRIPTION_PLANS.includes(opts.plan as (typeof SUBSCRIPTION_PLANS)[number]) ? opts.plan : "";
  const status = SUBSCRIPTION_STATUSES.includes(opts.status as (typeof SUBSCRIPTION_STATUSES)[number])
    ? opts.status
    : "";
  try {
    let ids: string[] | null = null;
    if (plan || status) {
      let subQuery = db.from("subscriptions").select("business_id").limit(5000);
      if (plan) subQuery = subQuery.eq("plan", plan);
      if (status) subQuery = subQuery.eq("status", status);
      const { data, error } = await subQuery;
      if (error) return null;
      ids = ((data ?? []) as Row[]).map((row) => asString(row.business_id)).filter((v): v is string => v !== null);
      if (!ids.length) return { rows: [], total: 0 };
    }
    const { from, to } = rangeFor(opts.page, ADMIN_PAGE_SIZE);
    let query = db
      .from("businesses")
      .select("id, name, industry, institution_type, subscription_tier, organization_mode, created_at", {
        count: "exact",
      })
      .order("created_at", { ascending: false })
      .range(from, to);
    if (search) query = query.ilike("name", `%${search}%`);
    if (ids) query = query.in("id", ids);
    const { data, count, error } = await query;
    if (error) return null;
    const rows = await enrichOrganisations(db, (data ?? []) as Row[]);
    return { rows, total: count ?? rows.length };
  } catch {
    return null;
  }
}

export type OrganisationDetailV2 = {
  business: Row;
  subscription: Row | null;
  workspaceProfile: Row | null;
  planName: string | null;
  members: Array<Row & { personName: string | null; personEmail: string | null }> | null;
  units: Row[] | null;
  queues: Array<Row & { ticketsToday: number | null; waitingToday: number | null }> | null;
  recentTickets: Row[] | null;
  bookings: { total: number | null; byStatus: Array<{ status: string; count: number }>; recent: Row[] | null };
  classes: { sessions: number | null; records: number | null; unresolvedFlags: number | null };
  activity: AdminActivityItem[] | null;
};

export async function getOrganisationDetailV2(id: string): Promise<OrganisationDetailV2 | null> {
  const db = dbOrNull();
  if (!db) return null;
  try {
    const { data: business, error } = await db.from("businesses").select("*").eq("id", id).maybeSingle();
    if (error || !business) return null;
    const today = todayUtc();
    const [membersRes, unitsRes, queuesRes, subscriptionRes, bookingsRes, recentBookingsRes, sessions, records, flags, profileRes] =
      await Promise.all([
        db.from("business_members").select("*").eq("business_id", id).order("created_at", { ascending: true }),
        db.from("organization_units").select("*").eq("organization_id", id).order("created_at", { ascending: true }),
        db.from("queues").select("*").eq("business_id", id).order("created_at", { ascending: false }),
        db.from("subscriptions").select("*").eq("business_id", id).maybeSingle(),
        db.from("bookings").select("status").eq("organization_id", id).limit(5000),
        db
          .from("bookings")
          .select("id, customer_name, booking_reference, booking_date, start_time, status, created_at")
          .eq("organization_id", id)
          .order("starts_at", { ascending: false })
          .limit(5),
        exactCount(db, "class_sessions", { column: "organization_id", value: id }),
        exactCount(db, "attendance_records", { column: "organization_id", value: id }),
        (async () => {
          const { count, error: flagError } = await db
            .from("attendance_flags")
            .select("*", { count: "exact", head: true })
            .eq("organization_id", id)
            .is("resolved_at", null);
          return flagError ? null : (count ?? 0);
        })(),
        db.from("organization_workspace_profiles").select("*").eq("business_id", id).maybeSingle(),
      ]);

    // Plan display name from the plans reference table, when present.
    let planName: string | null = null;
    const subscription = subscriptionRes.error ? null : subscriptionRes.data ? asRow(subscriptionRes.data) : null;
    const planCode = asString(subscription?.plan) ?? asString(asRow(business).subscription_tier);
    if (planCode) {
      const { data: planRow } = await db.from("plans").select("name").eq("code", planCode).maybeSingle();
      planName = planRow ? asString(asRow(planRow).name) : null;
    }

    // Members with resolved people names/emails.
    let members: OrganisationDetailV2["members"] = null;
    if (!membersRes.error) {
      const memberRows = (membersRes.data ?? []) as Row[];
      const { data: peopleRows } = await db
        .from("people")
        .select("full_name, email, clerk_user_id")
        .eq("organization_id", id)
        .limit(2000);
      const byClerk = new Map<string, Row>();
      for (const person of (peopleRows ?? []) as Row[]) {
        const clerkId = asString(person.clerk_user_id);
        if (clerkId && !byClerk.has(clerkId)) byClerk.set(clerkId, person);
      }
      members = memberRows.map((member) => {
        const person = byClerk.get(asString(member.clerk_user_id) ?? "");
        return {
          ...member,
          personName: person ? asString(person.full_name) : null,
          personEmail: person ? asString(person.email) : null,
        };
      });
    }

    // Queues with today's ticket counts.
    let queues: OrganisationDetailV2["queues"] = null;
    let recentTickets: Row[] | null = [];
    if (!queuesRes.error) {
      const queueRows = (queuesRes.data ?? []) as Row[];
      const queueIds = queueRows.map((q) => asString(q.id)).filter((v): v is string => v !== null);
      const todayCounts = new Map<string, { total: number; waiting: number }>();
      if (queueIds.length) {
        const { data: ticketRows } = await db
          .from("tickets")
          .select("queue_id, status")
          .in("queue_id", queueIds)
          .eq("service_date", today)
          .limit(10000);
        for (const ticket of (ticketRows ?? []) as Row[]) {
          const qid = asString(ticket.queue_id);
          if (!qid) continue;
          const entry = todayCounts.get(qid) ?? { total: 0, waiting: 0 };
          entry.total += 1;
          if (asString(ticket.status) === "waiting") entry.waiting += 1;
          todayCounts.set(qid, entry);
        }
        const tickets = await db
          .from("tickets")
          .select("id, queue_id, display_number, status, customer_name, joined_at, created_at")
          .in("queue_id", queueIds)
          .order("created_at", { ascending: false })
          .limit(10);
        recentTickets = tickets.error ? null : ((tickets.data ?? []) as Row[]);
      }
      queues = queueRows.map((queue) => {
        const counts = todayCounts.get(asString(queue.id) ?? "");
        return { ...queue, ticketsToday: counts ? counts.total : 0, waitingToday: counts ? counts.waiting : 0 };
      });
    }

    // Bookings summary.
    let bookingsTotal: number | null = null;
    const byStatus = new Map<string, number>();
    if (!bookingsRes.error) {
      const rows = (bookingsRes.data ?? []) as Row[];
      bookingsTotal = rows.length;
      for (const row of rows) {
        const status = asString(row.status) ?? "UNKNOWN";
        byStatus.set(status, (byStatus.get(status) ?? 0) + 1);
      }
    }

    const activity = await listActivity({ orgId: id, page: 1, pageSize: 10 });

    return {
      business: asRow(business),
      subscription,
      workspaceProfile: profileRes.error ? null : profileRes.data ? asRow(profileRes.data) : null,
      planName,
      members,
      units: unitsRes.error ? null : ((unitsRes.data ?? []) as Row[]),
      queues,
      recentTickets,
      bookings: {
        total: bookingsTotal,
        byStatus: [...byStatus.entries()].map(([status, count]) => ({ status, count })),
        recent: recentBookingsRes.error ? null : ((recentBookingsRes.data ?? []) as Row[]),
      },
      classes: { sessions, records, unresolvedFlags: flags },
      activity: activity ? activity.rows : null,
    };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// People
// ---------------------------------------------------------------------------

export type PersonSource = "staff" | "student" | "team";

export type PersonRow = {
  key: string;
  source: PersonSource;
  id: string;
  name: string;
  organisationId: string | null;
  organisationName: string | null;
  role: string | null;
  contact: string | null;
  meta: string | null;
  joinedAt: string | null;
};

export type PeopleResult = Paged<PersonRow> & {
  counts: Record<PersonSource, number | null>;
};

async function staffPeople(db: SupabaseClient, search: string, window: number): Promise<Paged<PersonRow> | null> {
  try {
    let query = db
      .from("business_members")
      .select("id, business_id, clerk_user_id, role, created_at", { count: "exact" })
      .order("created_at", { ascending: false })
      .limit(window);
    if (search) {
      const matched = await peopleIdsMatching(db, search);
      let clerkIds: string[] = [];
      if (matched.length) {
        const { data } = await db.from("people").select("clerk_user_id").in("id", matched).limit(500);
        clerkIds = ((data ?? []) as Row[]).map((row) => asString(row.clerk_user_id)).filter((v): v is string => v !== null);
      }
      const term = orTerm(search);
      query = clerkIds.length
        ? query.or(`clerk_user_id.ilike.%${term}%,clerk_user_id.in.(${clerkIds.join(",")})`)
        : query.ilike("clerk_user_id", `%${search}%`);
    }
    const { data, count, error } = await query;
    if (error) return null;
    const rows = (data ?? []) as Row[];
    const orgNames = await resolveOrgNames(db, rows.map((r) => asString(r.business_id) ?? ""));
    // Resolve display names through people records in the same organisations.
    const peopleByKey = new Map<string, Row>();
    const orgIds = [...new Set(rows.map((r) => asString(r.business_id)).filter((v): v is string => v !== null))];
    if (orgIds.length) {
      const { data: peopleRows } = await db
        .from("people")
        .select("full_name, email, clerk_user_id, organization_id")
        .in("organization_id", orgIds)
        .limit(5000);
      for (const person of (peopleRows ?? []) as Row[]) {
        const key = `${asString(person.organization_id)}:${asString(person.clerk_user_id)}`;
        if (!peopleByKey.has(key)) peopleByKey.set(key, person);
      }
    }
    return {
      total: count ?? rows.length,
      rows: rows.map((row) => {
        const orgId = asString(row.business_id);
        const person = peopleByKey.get(`${orgId}:${asString(row.clerk_user_id)}`);
        return {
          key: `staff-${asString(row.id)}`,
          source: "staff" as const,
          id: asString(row.id) ?? "",
          name: (person && asString(person.full_name)) ?? "Staff member",
          organisationId: orgId,
          organisationName: orgId ? (orgNames.get(orgId) ?? null) : null,
          role: asString(row.role),
          contact: (person && asString(person.email)) ?? asString(row.clerk_user_id),
          meta: null,
          joinedAt: asString(row.created_at),
        };
      }),
    };
  } catch {
    return null;
  }
}

async function studentPeople(db: SupabaseClient, search: string, window: number): Promise<Paged<PersonRow> | null> {
  try {
    let query = db
      .from("school_profiles")
      .select("id, organization_id, department_id, matric_number, level, created_at", { count: "exact" })
      .order("created_at", { ascending: false })
      .limit(window);
    if (search) {
      const matched = await peopleIdsMatching(db, search);
      const term = orTerm(search);
      query = matched.length
        ? query.or(`matric_number.ilike.%${term}%,id.in.(${matched.join(",")})`)
        : query.ilike("matric_number", `%${search}%`);
    }
    const { data, count, error } = await query;
    if (error) return null;
    const rows = (data ?? []) as Row[];
    const orgNames = await resolveOrgNames(db, rows.map((r) => asString(r.organization_id) ?? ""));
    const people = await resolvePeople(db, rows.map((r) => asString(r.id) ?? ""));
    return {
      total: count ?? rows.length,
      rows: rows.map((row) => {
        const orgId = asString(row.organization_id);
        const person = people.get(asString(row.id) ?? "");
        return {
          key: `student-${asString(row.id)}`,
          source: "student" as const,
          id: asString(row.id) ?? "",
          name: (person && asString(person.full_name)) ?? "Student",
          organisationId: orgId,
          organisationName: orgId ? (orgNames.get(orgId) ?? null) : null,
          role: `Student · Level ${asString(row.level) ?? "—"}`,
          contact: person ? asString(person.email) : null,
          meta: asString(row.matric_number),
          joinedAt: asString(row.created_at),
        };
      }),
    };
  } catch {
    return null;
  }
}

async function teamPeople(db: SupabaseClient, search: string, window: number): Promise<Paged<PersonRow> | null> {
  try {
    let query = db
      .from("team_profiles")
      .select("id, full_name, role_title, is_published, created_at", { count: "exact" })
      .order("created_at", { ascending: false })
      .limit(window);
    if (search) {
      const term = orTerm(search);
      query = query.or(`full_name.ilike.%${term}%,role_title.ilike.%${term}%`);
    }
    const { data, count, error } = await query;
    if (error) return null;
    const rows = (data ?? []) as Row[];
    return {
      total: count ?? rows.length,
      rows: rows.map((row) => ({
        key: `team-${asString(row.id)}`,
        source: "team" as const,
        id: asString(row.id) ?? "",
        name: asString(row.full_name) ?? "Team member",
        organisationId: null,
        organisationName: null,
        role: asString(row.role_title),
        contact: null,
        meta: row.is_published === false ? "Unpublished" : "Published",
        joinedAt: asString(row.created_at),
      })),
    };
  } catch {
    return null;
  }
}

export async function listPeople(opts: {
  search: string;
  type: PersonSource | null;
  page: number;
}): Promise<PeopleResult | null> {
  const db = dbOrNull();
  if (!db) return null;
  const search = sanitizeSearchTerm(opts.search);
  const window = opts.page * ADMIN_PAGE_SIZE;
  try {
    const [staff, students, team, staffTotal, studentTotal, teamTotal] = await Promise.all([
      !opts.type || opts.type === "staff" ? staffPeople(db, search, window) : Promise.resolve(null),
      !opts.type || opts.type === "student" ? studentPeople(db, search, window) : Promise.resolve(null),
      !opts.type || opts.type === "team" ? teamPeople(db, search, window) : Promise.resolve(null),
      exactCount(db, "business_members"),
      exactCount(db, "school_profiles"),
      exactCount(db, "team_profiles"),
    ]);
    const parts = [staff, students, team].filter((part): part is Paged<PersonRow> => part !== null);
    const active = [staff, students, team].filter((part, index) => {
      const source = (["staff", "student", "team"] as const)[index];
      return !opts.type || opts.type === source;
    });
    if (active.length && parts.length === 0) return null;
    const merged = parts.flatMap((part) => part.rows);
    merged.sort((a, b) => (b.joinedAt ?? "").localeCompare(a.joinedAt ?? ""));
    const total = parts.reduce((sum, part) => sum + part.total, 0);
    const { from } = rangeFor(opts.page, ADMIN_PAGE_SIZE);
    return {
      rows: merged.slice(from, from + ADMIN_PAGE_SIZE),
      total,
      counts: { staff: staffTotal, student: studentTotal, team: teamTotal },
    };
  } catch {
    return null;
  }
}

export type PersonDetail =
  | { source: "staff"; record: Row; person: Row | null; organisationName: string | null }
  | {
      source: "student";
      record: Row;
      person: Row | null;
      organisationName: string | null;
      departmentName: string | null;
      attendanceCount: number | null;
      submissionCount: number | null;
    }
  | { source: "team"; record: Row };

export async function getPersonDetail(source: PersonSource, id: string): Promise<PersonDetail | null> {
  const db = dbOrNull();
  if (!db) return null;
  try {
    if (source === "team") {
      const { data, error } = await db.from("team_profiles").select("*").eq("id", id).maybeSingle();
      if (error || !data) return null;
      return { source, record: asRow(data) };
    }
    if (source === "staff") {
      const { data, error } = await db.from("business_members").select("*").eq("id", id).maybeSingle();
      if (error || !data) return null;
      const member = asRow(data);
      const orgId = asString(member.business_id);
      const names = orgId ? await resolveOrgNames(db, [orgId]) : new Map<string, string>();
      let person: Row | null = null;
      const clerkId = asString(member.clerk_user_id);
      if (clerkId && orgId) {
        const { data: personRow } = await db
          .from("people")
          .select("*")
          .eq("organization_id", orgId)
          .eq("clerk_user_id", clerkId)
          .limit(1)
          .maybeSingle();
        person = personRow ? asRow(personRow) : null;
      }
      return { source, record: member, person, organisationName: orgId ? (names.get(orgId) ?? null) : null };
    }
    const { data, error } = await db.from("school_profiles").select("*").eq("id", id).maybeSingle();
    if (error || !data) return null;
    const profile = asRow(data);
    const orgId = asString(profile.organization_id);
    const names = orgId ? await resolveOrgNames(db, [orgId]) : new Map<string, string>();
    const people = await resolvePeople(db, [id]);
    let departmentName: string | null = null;
    const departmentId = asString(profile.department_id);
    if (departmentId) {
      const { data: dept } = await db.from("departments").select("name").eq("id", departmentId).maybeSingle();
      departmentName = dept ? asString(asRow(dept).name) : null;
    }
    const [attendanceCount, submissionCount] = await Promise.all([
      exactCount(db, "attendance_records", { column: "student_id", value: id }),
      exactCount(db, "assignment_submissions", { column: "student_id", value: id }),
    ]);
    return {
      source,
      record: profile,
      person: people.get(id) ?? null,
      organisationName: orgId ? (names.get(orgId) ?? null) : null,
      departmentName,
      attendanceCount,
      submissionCount,
    };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Queues and tickets
// ---------------------------------------------------------------------------

export const QUEUE_STATUSES = ["open", "paused", "closed"] as const;
export const TICKET_STATUSES = ["waiting", "serving", "completed", "no_show", "cancelled"] as const;

export type QueueRow = Row & {
  organisationName: string | null;
  ticketsToday: number | null;
  waitingToday: number | null;
};

export async function listQueues(opts: {
  status: string;
  orgId: string;
  page: number;
}): Promise<Paged<QueueRow> | null> {
  const db = dbOrNull();
  if (!db) return null;
  const status = QUEUE_STATUSES.includes(opts.status as (typeof QUEUE_STATUSES)[number]) ? opts.status : "";
  try {
    const { from, to } = rangeFor(opts.page, ADMIN_PAGE_SIZE);
    let query = db
      .from("queues")
      .select("id, business_id, location_id, name, slug, status, created_at", { count: "exact" })
      .order("created_at", { ascending: false })
      .range(from, to);
    if (status) query = query.eq("status", status);
    if (opts.orgId) query = query.eq("business_id", opts.orgId);
    const { data, count, error } = await query;
    if (error) return null;
    const rows = (data ?? []) as Row[];
    const names = await resolveOrgNames(db, rows.map((r) => asString(r.business_id) ?? ""));
    const today = todayUtc();
    const counts = new Map<string, { total: number; waiting: number }>();
    const queueIds = rows.map((r) => asString(r.id)).filter((v): v is string => v !== null);
    if (queueIds.length) {
      const { data: ticketRows } = await db
        .from("tickets")
        .select("queue_id, status")
        .in("queue_id", queueIds)
        .eq("service_date", today)
        .limit(10000);
      for (const ticket of (ticketRows ?? []) as Row[]) {
        const qid = asString(ticket.queue_id);
        if (!qid) continue;
        const entry = counts.get(qid) ?? { total: 0, waiting: 0 };
        entry.total += 1;
        if (asString(ticket.status) === "waiting") entry.waiting += 1;
        counts.set(qid, entry);
      }
    }
    return {
      total: count ?? rows.length,
      rows: rows.map((row) => {
        const orgId = asString(row.business_id);
        const entry = counts.get(asString(row.id) ?? "");
        return {
          ...row,
          organisationName: orgId ? (names.get(orgId) ?? null) : null,
          ticketsToday: entry ? entry.total : 0,
          waitingToday: entry ? entry.waiting : 0,
        };
      }),
    };
  } catch {
    return null;
  }
}

export type TicketRow = Row & { queueName: string | null; organisationName: string | null };

export async function listTickets(opts: {
  search: string;
  status: string;
  orgId: string;
  page: number;
}): Promise<Paged<TicketRow> | null> {
  const db = dbOrNull();
  if (!db) return null;
  const search = sanitizeSearchTerm(opts.search);
  const status = TICKET_STATUSES.includes(opts.status as (typeof TICKET_STATUSES)[number]) ? opts.status : "";
  try {
    let queueIds: string[] | null = null;
    if (opts.orgId) {
      const { data, error } = await db.from("queues").select("id").eq("business_id", opts.orgId).limit(2000);
      if (error) return null;
      queueIds = ((data ?? []) as Row[]).map((row) => asString(row.id)).filter((v): v is string => v !== null);
      if (!queueIds.length) return { rows: [], total: 0 };
    }
    const { from, to } = rangeFor(opts.page, ADMIN_PAGE_SIZE);
    let query = db
      .from("tickets")
      .select("id, queue_id, display_number, customer_name, status, service_date, joined_at, called_at, completed_at, created_at", {
        count: "exact",
      })
      .order("created_at", { ascending: false })
      .range(from, to);
    if (status) query = query.eq("status", status);
    if (queueIds) query = query.in("queue_id", queueIds);
    if (search) {
      const term = orTerm(search);
      query = query.or(`display_number.ilike.%${term}%,customer_name.ilike.%${term}%`);
    }
    const { data, count, error } = await query;
    if (error) return null;
    const rows = (data ?? []) as Row[];
    const queueInfo = new Map<string, { name: string | null; businessId: string | null }>();
    const rowQueueIds = [...new Set(rows.map((r) => asString(r.queue_id)).filter((v): v is string => v !== null))];
    if (rowQueueIds.length) {
      const { data: queues } = await db.from("queues").select("id, name, business_id").in("id", rowQueueIds);
      for (const queue of (queues ?? []) as Row[]) {
        const qid = asString(queue.id);
        if (qid) queueInfo.set(qid, { name: asString(queue.name), businessId: asString(queue.business_id) });
      }
    }
    const names = await resolveOrgNames(
      db,
      [...queueInfo.values()].map((info) => info.businessId ?? ""),
    );
    return {
      total: count ?? rows.length,
      rows: rows.map((row) => {
        const info = queueInfo.get(asString(row.queue_id) ?? "");
        return {
          ...row,
          queueName: info?.name ?? null,
          organisationName: info?.businessId ? (names.get(info.businessId) ?? null) : null,
        };
      }),
    };
  } catch {
    return null;
  }
}

export type TicketDetail = {
  ticket: Row;
  queue: Row | null;
  organisationName: string | null;
  events: Row[] | null;
};

export async function getTicketDetail(id: string): Promise<TicketDetail | null> {
  const db = dbOrNull();
  if (!db) return null;
  try {
    const { data, error } = await db.from("tickets").select("*").eq("id", id).maybeSingle();
    if (error || !data) return null;
    const ticket = asRow(data);
    const queueId = asString(ticket.queue_id);
    let queue: Row | null = null;
    let organisationName: string | null = null;
    if (queueId) {
      const { data: queueRow } = await db.from("queues").select("*").eq("id", queueId).maybeSingle();
      queue = queueRow ? asRow(queueRow) : null;
      const businessId = queue ? asString(queue.business_id) : null;
      if (businessId) {
        const names = await resolveOrgNames(db, [businessId]);
        organisationName = names.get(businessId) ?? null;
      }
    }
    const { data: events, error: eventsError } = await db
      .from("ticket_events")
      .select("id, type, actor_type, actor_id, metadata, created_at")
      .eq("ticket_id", id)
      .order("created_at", { ascending: true })
      .limit(200);
    return { ticket, queue, organisationName, events: eventsError ? null : ((events ?? []) as Row[]) };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Bookings (bookings + appointments merged)
// ---------------------------------------------------------------------------

export type BookingRow = {
  key: string;
  kind: "booking" | "appointment";
  id: string;
  customer: string;
  contact: string | null;
  organisationId: string | null;
  organisationName: string | null;
  context: string | null;
  when: string | null;
  status: string | null;
  reference: string | null;
};

export async function listBookings(opts: {
  status: string;
  date: string;
  page: number;
}): Promise<Paged<BookingRow> | null> {
  const db = dbOrNull();
  if (!db) return null;
  const pageSize = ADMIN_PAGE_SIZE;
  const window = opts.page * pageSize;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(opts.date) ? opts.date : "";
  try {
    let bookingQuery = db
      .from("bookings")
      .select(
        "id, organization_id, queue_id, service_id, customer_name, customer_phone, booking_reference, booking_date, start_time, starts_at, status",
        { count: "exact" },
      )
      .order("starts_at", { ascending: false })
      .limit(window);
    if (opts.status) bookingQuery = bookingQuery.eq("status", opts.status);
    if (date) bookingQuery = bookingQuery.eq("booking_date", date);

    let appointmentQuery = db
      .from("appointments")
      .select("id, organization_id, unit_id, service_id, guest_name, user_id, scheduled_at, status", { count: "exact" })
      .order("scheduled_at", { ascending: false })
      .limit(window);
    if (opts.status) appointmentQuery = appointmentQuery.eq("status", opts.status);
    if (date) {
      const next = new Date(`${date}T00:00:00Z`);
      next.setUTCDate(next.getUTCDate() + 1);
      appointmentQuery = appointmentQuery
        .gte("scheduled_at", `${date}T00:00:00Z`)
        .lt("scheduled_at", next.toISOString());
    }

    const [bookingsRes, appointmentsRes] = await Promise.all([bookingQuery, appointmentQuery]);
    if (bookingsRes.error && appointmentsRes.error) return null;

    const bookingRows = bookingsRes.error ? [] : ((bookingsRes.data ?? []) as Row[]);
    const appointmentRows = appointmentsRes.error ? [] : ((appointmentsRes.data ?? []) as Row[]);

    const orgIds = [
      ...bookingRows.map((r) => asString(r.organization_id) ?? ""),
      ...appointmentRows.map((r) => asString(r.organization_id) ?? ""),
    ];
    const names = await resolveOrgNames(db, orgIds);

    const queueNames = new Map<string, string>();
    const queueIds = [...new Set(bookingRows.map((r) => asString(r.queue_id)).filter((v): v is string => v !== null))];
    if (queueIds.length) {
      const { data } = await db.from("queues").select("id, name").in("id", queueIds);
      for (const queue of (data ?? []) as Row[]) {
        const qid = asString(queue.id);
        if (qid) queueNames.set(qid, asString(queue.name) ?? "Queue");
      }
    }
    const serviceNames = new Map<string, string>();
    const serviceIds = [
      ...new Set(
        [...bookingRows, ...appointmentRows].map((r) => asString(r.service_id)).filter((v): v is string => v !== null),
      ),
    ];
    if (serviceIds.length) {
      const { data } = await db.from("institution_services").select("id, name").in("id", serviceIds);
      for (const service of (data ?? []) as Row[]) {
        const sid = asString(service.id);
        if (sid) serviceNames.set(sid, asString(service.name) ?? "Service");
      }
    }

    const merged: BookingRow[] = [
      ...bookingRows.map((row): BookingRow => {
        const orgId = asString(row.organization_id);
        const context = [queueNames.get(asString(row.queue_id) ?? ""), serviceNames.get(asString(row.service_id) ?? "")]
          .filter(Boolean)
          .join(" · ");
        return {
          key: `booking-${asString(row.id)}`,
          kind: "booking",
          id: asString(row.id) ?? "",
          customer: asString(row.customer_name) ?? "Customer",
          contact: asString(row.customer_phone),
          organisationId: orgId,
          organisationName: orgId ? (names.get(orgId) ?? null) : null,
          context: context || null,
          when: asString(row.starts_at),
          status: asString(row.status),
          reference: asString(row.booking_reference),
        };
      }),
      ...appointmentRows.map((row): BookingRow => {
        const orgId = asString(row.organization_id);
        return {
          key: `appointment-${asString(row.id)}`,
          kind: "appointment",
          id: asString(row.id) ?? "",
          customer: asString(row.guest_name) ?? "Guest",
          contact: null,
          organisationId: orgId,
          organisationName: orgId ? (names.get(orgId) ?? null) : null,
          context: serviceNames.get(asString(row.service_id) ?? "") ?? null,
          when: asString(row.scheduled_at),
          status: asString(row.status),
          reference: null,
        };
      }),
    ];
    merged.sort((a, b) => (b.when ?? "").localeCompare(a.when ?? ""));
    const total = (bookingsRes.error ? 0 : (bookingsRes.count ?? bookingRows.length)) +
      (appointmentsRes.error ? 0 : (appointmentsRes.count ?? appointmentRows.length));
    const { from } = rangeFor(opts.page, pageSize);
    return { rows: merged.slice(from, from + pageSize), total };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Classes and attendance
// ---------------------------------------------------------------------------

export const ATTENDANCE_STATUSES = ["PRESENT", "LATE", "ABSENT", "EARLY_LEAVE", "INCOMPLETE", "EXCUSED", "FLAGGED"] as const;

export type ClassSessionRow = Row & {
  organisationName: string | null;
  courseLabel: string | null;
  derivedStatus: string;
  records: number | null;
  roster: number | null;
};

export function sessionStatus(row: Row): string {
  if (!asString(row.opened_at)) return "Not opened";
  return row.arrival_open === true ? "Open for arrival" : "Closed";
}

async function courseLabels(db: SupabaseClient, courseIds: Iterable<string>): Promise<Map<string, string>> {
  const unique = [...new Set(courseIds)].filter(Boolean);
  const labels = new Map<string, string>();
  if (!unique.length) return labels;
  const { data, error } = await db.from("courses").select("id, code, title").in("id", unique);
  if (error) return labels;
  for (const course of (data ?? []) as Row[]) {
    const id = asString(course.id);
    if (id) labels.set(id, [asString(course.code), asString(course.title)].filter(Boolean).join(" · ") || "Course");
  }
  return labels;
}

export async function listClassSessions(opts: { orgId: string; page: number }): Promise<Paged<ClassSessionRow> | null> {
  const db = dbOrNull();
  if (!db) return null;
  try {
    const { from, to } = rangeFor(opts.page, ADMIN_PAGE_SIZE);
    let query = db
      .from("class_sessions")
      .select("id, organization_id, course_id, arrival_open, opened_at, planned_ends_at, created_at", { count: "exact" })
      .order("created_at", { ascending: false })
      .range(from, to);
    if (opts.orgId) query = query.eq("organization_id", opts.orgId);
    const { data, count, error } = await query;
    if (error) return null;
    const rows = (data ?? []) as Row[];
    const names = await resolveOrgNames(db, rows.map((r) => asString(r.organization_id) ?? ""));
    const labels = await courseLabels(db, rows.map((r) => asString(r.course_id) ?? ""));
    const sessionIds = rows.map((r) => asString(r.id)).filter((v): v is string => v !== null);
    const recordCounts = new Map<string, number>();
    const rosterCounts = new Map<string, number>();
    if (sessionIds.length) {
      const [recordsRes, rosterRes] = await Promise.all([
        db.from("attendance_records").select("class_session_id").in("class_session_id", sessionIds).limit(20000),
        db.from("class_roster").select("class_session_id").in("class_session_id", sessionIds).limit(20000),
      ]);
      for (const record of (recordsRes.data ?? []) as Row[]) {
        const sid = asString(record.class_session_id);
        if (sid) recordCounts.set(sid, (recordCounts.get(sid) ?? 0) + 1);
      }
      for (const entry of (rosterRes.data ?? []) as Row[]) {
        const sid = asString(entry.class_session_id);
        if (sid) rosterCounts.set(sid, (rosterCounts.get(sid) ?? 0) + 1);
      }
    }
    return {
      total: count ?? rows.length,
      rows: rows.map((row) => {
        const orgId = asString(row.organization_id);
        const sid = asString(row.id) ?? "";
        return {
          ...row,
          organisationName: orgId ? (names.get(orgId) ?? null) : null,
          courseLabel: labels.get(asString(row.course_id) ?? "") ?? null,
          derivedStatus: sessionStatus(row),
          records: recordCounts.get(sid) ?? 0,
          roster: rosterCounts.get(sid) ?? 0,
        };
      }),
    };
  } catch {
    return null;
  }
}

export type AttendanceRecordRow = Row & { studentName: string | null; studentMeta: string | null };

export async function listAttendanceRecords(opts: {
  sessionId: string;
  studentSearch: string;
  status: string;
  page: number;
}): Promise<Paged<AttendanceRecordRow> | null> {
  const db = dbOrNull();
  if (!db) return null;
  const status = ATTENDANCE_STATUSES.includes(opts.status as (typeof ATTENDANCE_STATUSES)[number]) ? opts.status : "";
  const search = sanitizeSearchTerm(opts.studentSearch);
  try {
    let studentIds: string[] | null = null;
    if (search) {
      const byName = await peopleIdsMatching(db, search);
      const { data } = await db.from("school_profiles").select("id").ilike("matric_number", `%${search}%`).limit(500);
      const byMatric = ((data ?? []) as Row[]).map((row) => asString(row.id)).filter((v): v is string => v !== null);
      studentIds = [...new Set([...byName, ...byMatric])];
      if (!studentIds.length) return { rows: [], total: 0 };
    }
    const { from, to } = rangeFor(opts.page, ADMIN_PAGE_SIZE);
    let query = db
      .from("attendance_records")
      .select("id, organization_id, class_session_id, student_id, check_in_at, check_out_at, status, verification_score, flag_reason, created_at", {
        count: "exact",
      })
      .order("created_at", { ascending: false })
      .range(from, to);
    if (opts.sessionId) query = query.eq("class_session_id", opts.sessionId);
    if (status) query = query.eq("status", status);
    if (studentIds) query = query.in("student_id", studentIds);
    const { data, count, error } = await query;
    if (error) return null;
    const rows = (data ?? []) as Row[];
    const people = await resolvePeople(db, rows.map((r) => asString(r.student_id) ?? ""));
    const matric = new Map<string, string>();
    const sids = [...new Set(rows.map((r) => asString(r.student_id)).filter((v): v is string => v !== null))];
    if (sids.length) {
      const { data: profiles } = await db.from("school_profiles").select("id, matric_number").in("id", sids);
      for (const profile of (profiles ?? []) as Row[]) {
        const sid = asString(profile.id);
        if (sid) matric.set(sid, asString(profile.matric_number) ?? "");
      }
    }
    return {
      total: count ?? rows.length,
      rows: rows.map((row) => {
        const sid = asString(row.student_id) ?? "";
        const person = people.get(sid);
        return {
          ...row,
          studentName: person ? asString(person.full_name) : null,
          studentMeta: matric.get(sid) ?? null,
        };
      }),
    };
  } catch {
    return null;
  }
}

export type AttendanceFlagRow = Row & { organisationName: string | null; studentName: string | null };

export async function listAttendanceFlags(opts: {
  resolved: boolean | null;
  page: number;
}): Promise<Paged<AttendanceFlagRow> | null> {
  const db = dbOrNull();
  if (!db) return null;
  try {
    const { from, to } = rangeFor(opts.page, ADMIN_PAGE_SIZE);
    let query = db
      .from("attendance_flags")
      .select("id, organization_id, class_session_id, student_id, reason, created_at, resolved_at, resolution, resolved_by", {
        count: "exact",
      })
      .order("created_at", { ascending: false })
      .range(from, to);
    if (opts.resolved === false) query = query.is("resolved_at", null);
    if (opts.resolved === true) query = query.not("resolved_at", "is", null);
    const { data, count, error } = await query;
    if (error) return null;
    const rows = (data ?? []) as Row[];
    const names = await resolveOrgNames(db, rows.map((r) => asString(r.organization_id) ?? ""));
    const people = await resolvePeople(db, rows.map((r) => asString(r.student_id) ?? ""));
    return {
      total: count ?? rows.length,
      rows: rows.map((row) => {
        const orgId = asString(row.organization_id);
        const person = people.get(asString(row.student_id) ?? "");
        return {
          ...row,
          organisationName: orgId ? (names.get(orgId) ?? null) : null,
          studentName: person ? asString(person.full_name) : null,
        };
      }),
    };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Assignments and submissions
// ---------------------------------------------------------------------------

export const ASSIGNMENT_STATUSES = ["DRAFT", "SCHEDULED", "PUBLISHED", "CLOSED", "ARCHIVED"] as const;
export const SUBMISSION_STATUSES = [
  "DRAFT",
  "SUBMITTED",
  "LATE",
  "AUTO_MARKED",
  "UNDER_REVIEW",
  "MARKED",
  "RETURNED",
  "RESUBMITTED",
] as const;

export type AssignmentRow = Row & {
  organisationName: string | null;
  courseLabel: string | null;
  submissions: number | null;
};

export async function listAssignments(opts: {
  status: string;
  orgId: string;
  page: number;
}): Promise<Paged<AssignmentRow> | null> {
  const db = dbOrNull();
  if (!db) return null;
  const status = ASSIGNMENT_STATUSES.includes(opts.status as (typeof ASSIGNMENT_STATUSES)[number]) ? opts.status : "";
  try {
    const { from, to } = rangeFor(opts.page, ADMIN_PAGE_SIZE);
    let query = db
      .from("assignments")
      .select("id, organization_id, course_id, title, category, status, due_at, total_marks, created_at", { count: "exact" })
      .order("created_at", { ascending: false })
      .range(from, to);
    if (status) query = query.eq("status", status);
    if (opts.orgId) query = query.eq("organization_id", opts.orgId);
    const { data, count, error } = await query;
    if (error) return null;
    const rows = (data ?? []) as Row[];
    const names = await resolveOrgNames(db, rows.map((r) => asString(r.organization_id) ?? ""));
    const labels = await courseLabels(db, rows.map((r) => asString(r.course_id) ?? ""));
    const submissionCounts = new Map<string, number>();
    const assignmentIds = rows.map((r) => asString(r.id)).filter((v): v is string => v !== null);
    if (assignmentIds.length) {
      const { data: subs } = await db
        .from("assignment_submissions")
        .select("assignment_id")
        .in("assignment_id", assignmentIds)
        .limit(20000);
      for (const sub of (subs ?? []) as Row[]) {
        const aid = asString(sub.assignment_id);
        if (aid) submissionCounts.set(aid, (submissionCounts.get(aid) ?? 0) + 1);
      }
    }
    return {
      total: count ?? rows.length,
      rows: rows.map((row) => {
        const orgId = asString(row.organization_id);
        return {
          ...row,
          organisationName: orgId ? (names.get(orgId) ?? null) : null,
          courseLabel: labels.get(asString(row.course_id) ?? "") ?? null,
          submissions: submissionCounts.get(asString(row.id) ?? "") ?? 0,
        };
      }),
    };
  } catch {
    return null;
  }
}

export type SubmissionRow = Row & { assignmentTitle: string | null; studentName: string | null };

export async function listSubmissions(opts: {
  status: string;
  assignmentId: string;
  page: number;
}): Promise<Paged<SubmissionRow> | null> {
  const db = dbOrNull();
  if (!db) return null;
  const status = SUBMISSION_STATUSES.includes(opts.status as (typeof SUBMISSION_STATUSES)[number]) ? opts.status : "";
  try {
    const { from, to } = rangeFor(opts.page, ADMIN_PAGE_SIZE);
    let query = db
      .from("assignment_submissions")
      .select(
        "id, organization_id, assignment_id, student_id, submission_reference, status, attempt_number, is_late, submitted_at, final_score, created_at",
        { count: "exact" },
      )
      .order("created_at", { ascending: false })
      .range(from, to);
    if (status) query = query.eq("status", status);
    if (opts.assignmentId) query = query.eq("assignment_id", opts.assignmentId);
    const { data, count, error } = await query;
    if (error) return null;
    const rows = (data ?? []) as Row[];
    const titles = new Map<string, string>();
    const assignmentIds = [...new Set(rows.map((r) => asString(r.assignment_id)).filter((v): v is string => v !== null))];
    if (assignmentIds.length) {
      const { data: assignments } = await db.from("assignments").select("id, title").in("id", assignmentIds);
      for (const assignment of (assignments ?? []) as Row[]) {
        const aid = asString(assignment.id);
        if (aid) titles.set(aid, asString(assignment.title) ?? "Assignment");
      }
    }
    const people = await resolvePeople(db, rows.map((r) => asString(r.student_id) ?? ""));
    return {
      total: count ?? rows.length,
      rows: rows.map((row) => {
        const person = people.get(asString(row.student_id) ?? "");
        return {
          ...row,
          assignmentTitle: titles.get(asString(row.assignment_id) ?? "") ?? null,
          studentName: person ? asString(person.full_name) : null,
        };
      }),
    };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Billing
// ---------------------------------------------------------------------------

export const LEDGER_TYPES = [
  "STUDENT_PAYMENT",
  "PLATFORM_ALLOCATION",
  "LECTURER_COMMISSION",
  "REFERRAL_COMMISSION",
  "REFUND",
  "REVERSAL",
  "WITHDRAWAL",
  "ADJUSTMENT",
] as const;
export const ASSIGNMENT_PAYMENT_STATUSES = ["PENDING", "PAID", "FAILED", "REFUNDED"] as const;
export const WITHDRAWAL_STATUSES = ["PENDING", "APPROVED", "PAID", "FAILED", "REJECTED"] as const;

type OrgRow = Row & { organisationName: string | null };

async function withOrgNames(db: SupabaseClient, rows: Row[]): Promise<OrgRow[]> {
  const names = await resolveOrgNames(db, rows.map((r) => asString(r.organization_id) ?? asString(r.business_id) ?? ""));
  return rows.map((row) => {
    const orgId = asString(row.organization_id) ?? asString(row.business_id);
    return { ...row, organisationName: orgId ? (names.get(orgId) ?? null) : null };
  });
}

export async function listSubscriptions(opts: { status: string; page: number }): Promise<Paged<OrgRow> | null> {
  const db = dbOrNull();
  if (!db) return null;
  const status = SUBSCRIPTION_STATUSES.includes(opts.status as (typeof SUBSCRIPTION_STATUSES)[number])
    ? opts.status
    : "";
  try {
    const { from, to } = rangeFor(opts.page, ADMIN_PAGE_SIZE);
    let query = db
      .from("subscriptions")
      .select("id, business_id, provider, plan, status, current_period_end, created_at", { count: "exact" })
      .order("created_at", { ascending: false })
      .range(from, to);
    if (status) query = query.eq("status", status);
    const { data, count, error } = await query;
    if (error) return null;
    const rows = (data ?? []) as Row[];
    return { rows: await withOrgNames(db, rows), total: count ?? rows.length };
  } catch {
    return null;
  }
}

export type PlanReference = Row & { prices: Row[] };

export async function getPlansReference(): Promise<PlanReference[] | null> {
  const db = dbOrNull();
  if (!db) return null;
  try {
    const [plansRes, pricesRes] = await Promise.all([
      db.from("plans").select("id, code, name, description, is_active, is_featured, sort_order").order("sort_order", { ascending: true }),
      db.from("plan_prices").select("id, plan_id, currency, interval, amount_minor, provider, is_active").order("amount_minor", { ascending: true }),
    ]);
    if (plansRes.error) return null;
    const prices = pricesRes.error ? [] : ((pricesRes.data ?? []) as Row[]);
    return ((plansRes.data ?? []) as Row[]).map((plan) => ({
      ...plan,
      prices: prices.filter((price) => asString(price.plan_id) === asString(plan.id)),
    }));
  } catch {
    return null;
  }
}

export async function listLedger(opts: { type: string; page: number }): Promise<Paged<OrgRow> | null> {
  const db = dbOrNull();
  if (!db) return null;
  const type = LEDGER_TYPES.includes(opts.type as (typeof LEDGER_TYPES)[number]) ? opts.type : "";
  try {
    const { from, to } = rangeFor(opts.page, ADMIN_PAGE_SIZE);
    let query = db
      .from("financial_ledger")
      .select("id, organization_id, payment_reference, transaction_type, amount_minor, currency, status, created_at", {
        count: "exact",
      })
      .order("created_at", { ascending: false })
      .range(from, to);
    if (type) query = query.eq("transaction_type", type);
    const { data, count, error } = await query;
    if (error) return null;
    const rows = (data ?? []) as Row[];
    return { rows: await withOrgNames(db, rows), total: count ?? rows.length };
  } catch {
    return null;
  }
}

export type CreditRow = OrgRow & { studentName: string | null };

export async function listCreditTransactions(opts: { page: number }): Promise<Paged<CreditRow> | null> {
  const db = dbOrNull();
  if (!db) return null;
  try {
    const { from, to } = rangeFor(opts.page, ADMIN_PAGE_SIZE);
    const { data, count, error } = await db
      .from("credit_transactions")
      .select("id, organization_id, student_id, transaction_type, delta, previous_balance, new_balance, reason, created_at", {
        count: "exact",
      })
      .order("created_at", { ascending: false })
      .range(from, to);
    if (error) return null;
    const rows = (data ?? []) as Row[];
    const withOrgs = await withOrgNames(db, rows);
    const people = await resolvePeople(db, rows.map((r) => asString(r.student_id) ?? ""));
    return {
      rows: withOrgs.map((row) => {
        const person = people.get(asString(row.student_id) ?? "");
        return { ...row, studentName: person ? asString(person.full_name) : null };
      }),
      total: count ?? rows.length,
    };
  } catch {
    return null;
  }
}

export async function listAssignmentPayments(opts: { status: string; page: number }): Promise<Paged<OrgRow> | null> {
  const db = dbOrNull();
  if (!db) return null;
  const status = ASSIGNMENT_PAYMENT_STATUSES.includes(opts.status as (typeof ASSIGNMENT_PAYMENT_STATUSES)[number])
    ? opts.status
    : "";
  try {
    const { from, to } = rangeFor(opts.page, ADMIN_PAGE_SIZE);
    let query = db
      .from("assignment_payments")
      .select("id, reference, organization_id, assignment_id, fee_category, amount_minor, currency, status, provider, verified_at, created_at", {
        count: "exact",
      })
      .order("created_at", { ascending: false })
      .range(from, to);
    if (status) query = query.eq("status", status);
    const { data, count, error } = await query;
    if (error) return null;
    const rows = (data ?? []) as Row[];
    return { rows: await withOrgNames(db, rows), total: count ?? rows.length };
  } catch {
    return null;
  }
}

export async function listPayoutAccounts(): Promise<OrgRow[] | null> {
  const db = dbOrNull();
  if (!db) return null;
  try {
    const { data, error } = await db
      .from("payout_bank_accounts")
      .select("id, organization_id, bank_name, account_number_last4, account_name, verified, created_at")
      .order("created_at", { ascending: false })
      .limit(200);
    if (error) return null;
    return withOrgNames(db, (data ?? []) as Row[]);
  } catch {
    return null;
  }
}

export async function listWithdrawals(opts: { status: string; page: number }): Promise<Paged<OrgRow> | null> {
  const db = dbOrNull();
  if (!db) return null;
  const status = WITHDRAWAL_STATUSES.includes(opts.status as (typeof WITHDRAWAL_STATUSES)[number]) ? opts.status : "";
  try {
    const { from, to } = rangeFor(opts.page, ADMIN_PAGE_SIZE);
    let query = db
      .from("withdrawal_requests")
      .select("id, organization_id, amount_minor, currency, status, reviewed_by, reviewed_at, created_at", { count: "exact" })
      .order("created_at", { ascending: false })
      .range(from, to);
    if (status) query = query.eq("status", status);
    const { data, count, error } = await query;
    if (error) return null;
    const rows = (data ?? []) as Row[];
    return { rows: await withOrgNames(db, rows), total: count ?? rows.length };
  } catch {
    return null;
  }
}

export type BillingSummary = {
  activeSubscriptions: number | null;
  revenueMinor: number | null;
  pendingWithdrawals: number | null;
  paidPaymentsMinor: number | null;
};

export async function getBillingSummary(): Promise<BillingSummary> {
  const empty: BillingSummary = {
    activeSubscriptions: null,
    revenueMinor: null,
    pendingWithdrawals: null,
    paidPaymentsMinor: null,
  };
  const db = dbOrNull();
  if (!db) return empty;
  try {
    const [activeSubscriptions, revenueMinor, pendingWithdrawals, paidRes] = await Promise.all([
      exactCount(db, "subscriptions", { column: "status", value: "active" }),
      sumLedgerRevenue(db),
      exactCount(db, "withdrawal_requests", { column: "status", value: "PENDING" }),
      db.from("assignment_payments").select("amount_minor").eq("status", "PAID").limit(10000),
    ]);
    let paidPaymentsMinor: number | null = null;
    if (!paidRes.error) {
      paidPaymentsMinor = 0;
      for (const row of (paidRes.data ?? []) as Row[]) {
        const amount = row.amount_minor;
        if (typeof amount === "number") paidPaymentsMinor += amount;
        else if (typeof amount === "string" && amount.trim() !== "" && !Number.isNaN(Number(amount)))
          paidPaymentsMinor += Number(amount);
      }
    }
    return { activeSubscriptions, revenueMinor, pendingWithdrawals, paidPaymentsMinor };
  } catch {
    return empty;
  }
}
