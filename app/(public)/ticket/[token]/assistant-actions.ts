"use server";

import { classifyCustomerQueryWithClaude } from "@/lib/ai/anthropic";
import {
  buildCustomerAnswer,
  extractDisplayNumber,
  parseCustomerMessageHeuristically,
  type CustomerIntent,
  type CustomerTicketContext,
} from "@/lib/customer/assistant";
import { getCustomerTicketContext } from "@/lib/queue/customer-context";
import { sectorVocabulary } from "@/lib/operations/assistant";
import { publicTicketTokenSchema } from "@/lib/validation/ticket";

/**
 * Ask the Customer Queue AI about your own ticket. The opaque ticket
 * token is the only credential: the context RPC returns the asker's own
 * ticket facts plus queue-level counts, and answers are built from that
 * context alone. Mentions of a different ticket number are treated as
 * asking about someone else and declined.
 */
export async function askCustomerAssistantAction(
  token: string,
  message: string,
): Promise<{ ok: true; answer: string } | { ok: false; error: string }> {
  if (!publicTicketTokenSchema.safeParse(token).success) {
    return { ok: false, error: "This ticket link is unavailable. Please ask staff for help." };
  }
  const text = message?.trim();
  if (!text) return { ok: false, error: "Type a question first." };
  if (text.length > 300) return { ok: false, error: "Please keep the question under 300 characters." };

  let row;
  try {
    row = await getCustomerTicketContext(token);
  } catch {
    return { ok: false, error: "I couldn't load your ticket just now. Please try again." };
  }
  if (!row) {
    return { ok: false, error: "This ticket link is unavailable. Please ask staff for help." };
  }

  const ctx: CustomerTicketContext = {
    displayNumber: row.display_number,
    status: row.status,
    queueStatus: row.queue_status,
    queueName: row.queue_name,
    businessName: row.business_name,
    peopleAhead: row.people_ahead,
    peopleBehind: row.people_behind,
    nowServing: row.now_serving,
    avgServiceSecondsToday: row.avg_service_seconds_today,
    servedTodayCount: row.served_today_count,
  };
  const vocabulary = sectorVocabulary({
    organizationType: row.organization_type,
    industry: row.industry,
  });

  // A question naming a different ticket number is about someone else.
  const mentioned = extractDisplayNumber(text);
  let intent: CustomerIntent;
  if (mentioned && mentioned !== ctx.displayNumber) {
    intent = "other_person";
  } else {
    intent =
      (await classifyCustomerQueryWithClaude({ message: text })) ??
      parseCustomerMessageHeuristically(text);
  }

  return { ok: true, answer: buildCustomerAnswer(intent, ctx, vocabulary) };
}
