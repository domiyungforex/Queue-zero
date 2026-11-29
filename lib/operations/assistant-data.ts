import "server-only";
import { requireBusinessMembership } from "@/lib/business/membership";
import { requireUserId } from "@/lib/auth/server";
import { createUserSupabaseClient } from "@/lib/db/server";
import { sectorVocabulary, type OperatorQueue, type SectorVocabulary } from "./assistant";

type Row = Record<string, unknown>;

type UntypedResult = Promise<{ data: Row[] | null; error: unknown }>;
type UntypedQuery = UntypedResult & {
  eq: (col: string, val: unknown) => UntypedQuery;
  neq: (col: string, val: unknown) => UntypedQuery;
  is: (col: string, val: unknown) => UntypedQuery;
  in: (col: string, vals: unknown[]) => UntypedQuery;
  gte: (col: string, val: unknown) => UntypedQuery;
  lt: (col: string, val: unknown) => UntypedQuery;
  order: (col: string, opts?: { ascending: boolean }) => UntypedQuery;
  limit: (count: number) => UntypedQuery;
};

export type OperationsDb = {
  from: (table: string) => {
    select: (cols: string) => UntypedQuery;
  };
};

/**
 * The operator assistant runs on the request-scoped user client, so the
 * database's own RLS applies on top of the explicit workspace scoping in
 * the executors (RLS additionally limits staff to their assigned queues).
 */
export async function operationsDb(): Promise<OperationsDb> {
  const db = await createUserSupabaseClient();
  return db as unknown as OperationsDb;
}

export interface OperatorScope {
  organizationId: string;
  userId: string;
  role: string;
  businessName: string;
  /** IANA timezone of the workspace; service dates are computed in it. */
  timeZone: string;
  vocabulary: SectorVocabulary;
  queues: OperatorQueue[];
}

/**
 * The queues the signed-in operator may ask the assistant about: every
 * queue in their workspace (RLS further restricts staff to assigned
 * queues). Every assistant query is executed against this list and
 * nothing else.
 */
export async function getOperatorScope(db: OperationsDb): Promise<OperatorScope> {
  const membership = await requireBusinessMembership();
  const userId = await requireUserId();
  const organizationId = membership.businessId;

  const [{ data: businessRows }, { data: queueRows }] = await Promise.all([
    db
      .from("businesses")
      .select("name,industry,timezone")
      .eq("id", organizationId),
    db
      .from("queues")
      .select("id,name,service_name,status,location_id")
      .eq("business_id", organizationId)
      .order("name", { ascending: true }),
  ]);

  const business = (businessRows ?? [])[0] as
    | { name?: unknown; industry?: unknown; timezone?: unknown }
    | undefined;

  const queueRaw = (queueRows ?? []) as Array<{
    id: string;
    name: string;
    service_name: string;
    status: string;
    location_id: string;
  }>;

  const locationIds = [...new Set(queueRaw.map((q) => String(q.location_id)))];
  let locationName = new Map<string, string>();
  if (locationIds.length > 0) {
    const { data: locationRows } = await db
      .from("locations")
      .select("id,name")
      .eq("business_id", organizationId)
      .in("id", locationIds);
    locationName = new Map(
      (locationRows ?? []).map((l) => [String(l.id), String(l.name ?? "")]),
    );
  }

  const queues: OperatorQueue[] = queueRaw.map((q) => ({
    id: String(q.id),
    name: String(q.name),
    serviceName: String(q.service_name ?? q.name),
    status:
      q.status === "paused" || q.status === "closed" ? q.status : ("open" as const),
    locationName: locationName.get(String(q.location_id)) ?? "",
  }));

  return {
    organizationId,
    userId,
    role: membership.role,
    businessName: String(business?.name ?? membership.businessName ?? ""),
    timeZone: String(business?.timezone ?? "UTC") || "UTC",
    vocabulary: sectorVocabulary({
      organizationType: membership.organizationType ?? null,
      industry: business?.industry ? String(business.industry) : null,
    }),
    queues,
  };
}
