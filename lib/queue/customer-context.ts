import "server-only";
import { z } from "zod";
import { createPublicSupabaseClient } from "@/lib/db/public";
import { publicTicketTokenSchema } from "@/lib/validation/ticket";

const customerTicketContextSchema = z.object({
  display_number: z.string().min(1).max(20),
  status: z.enum(["waiting", "serving", "completed", "no_show", "cancelled"]),
  queue_status: z.enum(["open", "paused", "closed"]),
  queue_name: z.string().min(1).max(160),
  business_name: z.string().min(1).max(160),
  location_timezone: z.string().min(1).max(100),
  organization_type: z.string().nullable(),
  industry: z.string().nullable(),
  people_ahead: z.number().int().nonnegative().nullable(),
  people_behind: z.number().int().nonnegative().nullable(),
  now_serving: z.string().nullable(),
  avg_service_seconds_today: z.number().int().nonnegative().nullable(),
  served_today_count: z.number().int().nonnegative(),
});

export type CustomerTicketContextRow = z.output<typeof customerTicketContextSchema>;

/**
 * Load the token-scoped context for the customer ticket assistant. The
 * opaque public_token is the only credential: the RPC returns the asker's
 * own ticket facts plus queue-level counts, never another visitor's data.
 */
export async function getCustomerTicketContext(
  token: string,
): Promise<CustomerTicketContextRow | null> {
  if (!publicTicketTokenSchema.safeParse(token).success) return null;
  // The RPC ships in migration 20261130000000 and is not yet in the
  // generated database types, so call it through a narrow untyped shim —
  // the response is fully validated by the zod schema below.
  const db = createPublicSupabaseClient();
  // The shim must stay bound to the client: supabase-js rpc() reads its
  // client context (this.rest), so a detached reference throws at call time.
  const rpc = db.rpc.bind(db) as unknown as (
    name: string,
    args: Record<string, unknown>,
  ) => Promise<{ data: unknown; error: { message?: string } | null }>;
  const { data, error } = await rpc("get_customer_ticket_context", { p_token: token });
  if (error) throw new Error("We couldn’t load your ticket. Please try again.");
  const parsed = z.array(customerTicketContextSchema).max(1).safeParse(data);
  if (!parsed.success) throw new Error("Ticket details are temporarily unavailable.");
  return parsed.data[0] ?? null;
}
