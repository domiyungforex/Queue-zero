import { z } from "zod";

/** Staff add a walk-in: name and phone are optional; blank name = number only. */
export const walkInInputSchema = z.object({
  queueId: z.uuid(),
  requestId: z.uuid(),
  customerName: z.string().trim().max(80).optional(),
  phone: z.string().trim().max(32).optional(),
  assistancePriority: z.boolean(),
}).strict();

export const walkInResponseSchema = z.object({
  ticket_id: z.uuid(),
  public_token: z.uuid(),
  display_number: z.string(),
  customer_name: z.string().nullable(),
  business_name: z.string(),
  queue_name: z.string(),
  service_name: z.string(),
  joined_at: z.string(),
  people_ahead: z.number(),
}).strict();

export type WalkInTicket = z.infer<typeof walkInResponseSchema>;
export type WalkInResult =
  | { ok: true; ticket: WalkInTicket }
  | { ok: false; code: "invalid_input" | "forbidden" | "queue_unavailable" | "queue_closed" | "invalid_phone" | "queue_full" | "retry"; message: string };
