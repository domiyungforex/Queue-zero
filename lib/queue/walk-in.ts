import "server-only";
import { z } from "zod";
import { unstable_rethrow } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createUserSupabaseClient } from "@/lib/db/server";
import { getManagedQueue } from "@/lib/queue/management";
import { walkInInputSchema, walkInResponseSchema, type WalkInResult } from "@/lib/validation/walk-in";

/** Caller must retain requestId after ambiguous failures; fresh walk-ins get a new ID. */
export async function addWalkIn(input: unknown): Promise<WalkInResult> {
  const parsed = walkInInputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, code: "invalid_input", message: "Check the walk-in details and try again." };
  const value = parsed.data;
  try {
    // RLS and verified membership scope this lookup to the selected business.
    // The RPC independently authorizes again under the queue transaction lock.
    await getManagedQueue(value.queueId);
    const db = await createUserSupabaseClient();
    const { data, error } = await db.rpc("add_walk_in_ticket", {
      p_queue_id: value.queueId,
      p_request_id: value.requestId,
      p_customer_name: value.customerName?.trim() ? value.customerName.trim() : null,
      p_phone: value.phone?.trim() ? value.phone.trim() : null,
      p_assistance_priority: value.assistancePriority,
    });
    if (error?.code === "42501") return { ok: false, code: "forbidden", message: "You no longer have access to operate this queue." };
    if (error?.code === "QZ001") return { ok: false, code: "queue_unavailable", message: "This queue is unavailable. Refresh and try again." };
    if (error?.code === "QZ002") return { ok: false, code: "queue_closed", message: "The queue is not open. Open the queue before adding a walk-in." };
    if (error?.code === "QZ003") return { ok: false, code: "invalid_phone", message: "That phone number is not valid. Use the international format, for example +2348012345678, or leave it blank." };
    if (error?.code === "QZ004") return { ok: false, code: "queue_full", message: "The queue is at capacity. Serve or close some tickets before adding more." };
    if (error?.code === "22023") return { ok: false, code: "invalid_input", message: "Check the name and details, then try again." };
    if (error) return retryResult();
    const response = z.array(walkInResponseSchema).length(1).safeParse(data);
    if (!response.success) return retryResult();
    revalidatePath("/dashboard");
    revalidatePath(`/dashboard/queues/${value.queueId}`);
    // A replayed requestId returns the original ticket, so a retry after an
    // ambiguous failure shows the same slip instead of adding a duplicate.
    return { ok: true, ticket: response.data[0] };
  } catch (error) {
    unstable_rethrow(error);
    return retryResult();
  }
}
function retryResult(): WalkInResult {
  return { ok: false, code: "retry", message: "We couldn’t confirm the walk-in was added. Retry the same request to safely check or finish it." };
}
