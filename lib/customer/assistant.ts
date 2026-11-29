/**
 * Customer Queue AI assistant — pure intent/answer logic.
 *
 * Same safe pattern as the lecturer and operator assistants: a free-text
 * question is classified into a small set of parameterised intents (by the
 * heuristic parser below, or by the model when configured — the model
 * never touches the database), and answers are computed from a
 * token-scoped context that contains ONLY the asker's own ticket facts
 * plus queue-level counts. People ahead/behind are counts, never
 * identities; a question about someone else is declined.
 */

export type CustomerIntent =
  | "my_position"
  | "people_ahead"
  | "people_behind"
  | "estimated_wait"
  | "my_ticket_number"
  | "now_serving"
  | "which_counter"
  | "queue_status"
  | "other_person"
  | "unknown";

export interface CustomerTicketContext {
  displayNumber: string;
  status: "waiting" | "serving" | "completed" | "no_show" | "cancelled";
  queueStatus: "open" | "paused" | "closed";
  queueName: string;
  businessName: string;
  /** Waiting tickets ahead of the asker (null unless the asker is waiting). */
  peopleAhead: number | null;
  /** Waiting tickets behind the asker (null unless the asker is waiting). */
  peopleBehind: number | null;
  /** Display number currently being served in this queue, if any. */
  nowServing: string | null;
  /** Mean service duration (called → completed) for tickets completed today. */
  avgServiceSecondsToday: number | null;
  /** How many tickets were completed today — the estimate's sample size. */
  servedTodayCount: number;
}

export interface CustomerVocabulary {
  singular: string;
  plural: string;
}

/** Minimum completed-ticket sample before a wait estimate is honest. */
export const MIN_SERVICE_SAMPLE = 3;

/**
 * Estimated wait for the asker: people ahead × today's average service
 * time. Returns null when there is not enough real service data — the
 * caller then answers honestly instead of inventing a number.
 */
export function estimateWaitSeconds(input: {
  peopleAhead: number | null;
  avgServiceSecondsToday: number | null;
  servedTodayCount: number;
}): number | null {
  if (input.peopleAhead === null) return null;
  if (input.avgServiceSecondsToday === null) return null;
  if (input.servedTodayCount < MIN_SERVICE_SAMPLE) return null;
  if (input.avgServiceSecondsToday <= 0) return null;
  return Math.round(input.peopleAhead * input.avgServiceSecondsToday);
}

/** "about 10–15 minutes" — a sensible rounded range, never false precision. */
export function formatEstimatedWait(totalSeconds: number): string {
  const minutes = totalSeconds / 60;
  if (minutes < 1) return "less than a minute";
  if (minutes < 3) return "about a minute or two";
  if (minutes < 5) return `about ${Math.round(minutes)} minutes`;
  const low = Math.floor(minutes / 5) * 5;
  if (minutes - low < 1) return `about ${low} minutes`;
  return `about ${low}–${low + 5} minutes`;
}

const OTHER_PERSON_PATTERN =
  /\b(my (friend|wife|husband|brother|sister|mother|father|son|daughter|colleague|boss)|someone else|another (person|customer|patient|visitor|ticket)|other (person|people|customer|patient|visitor)|his (ticket|number|turn)|her (ticket|number|turn)|their (ticket|number|turn)|person (before|ahead of|behind) me)\b/;

/**
 * Deterministic fallback parser — deliberately tolerant of typos and
 * informal phrasing, including Nigerian pidgin forms ("dey", "wetin",
 * "don"). Rule order matters: questions about someone else are caught
 * first so they can be declined; "behind/after" is checked before
 * "ahead/before" because the words overlap.
 */
export function parseCustomerMessageHeuristically(message: string): CustomerIntent {
  const lower = ` ${message.toLowerCase().replace(/[^a-z0-9]+/g, " ")} `;

  if (OTHER_PERSON_PATTERN.test(lower)) return "other_person";
  if (/\b(which|what|wetin)\b[^.]*\bcounter\b/.test(lower) || /\bcounter\b[^.]*\b(call|serve)\b/.test(lower)) {
    return "which_counter";
  }
  if (/\b(ticket number|my number|number be|wetin be my number|my ticket)\b/.test(lower)) {
    return "my_ticket_number";
  }
  // Strong time wording wins over ahead/behind: "how many minutes before
  // my turn?" is a wait question, not a people-ahead question.
  if (
    /\b(how long|how many minutes|how much time|minutes|when (will|go|is) my turn|when my turn|reach my turn|wait(ing)? time|how soon|e go take|go reach me)\b/.test(lower)
  ) {
    return "estimated_wait";
  }
  if (/\b(behind me|after me|my back|behind|back of me)\b/.test(lower)) return "people_behind";
  if (/\b(before me|ahead of me|in front of me|dey before me|ahead|in front)\b/.test(lower)) {
    return "people_ahead";
  }
  if (
    /\b(now serving|being served|who (is|dey) (being )?serv|dey serve|currently serving|on seat|who is at the counter)\b/.test(lower)
  ) {
    return "now_serving";
  }
  if (
    /\b(where am i|where i dey|my position|position|place in (the )?(line|queue)|i dey for (the )?(line|queue)|my place|my turn reach)\b/.test(lower)
  ) {
    return "my_position";
  }
  if (/\b(queue|line)\b[^.]*\b(open|closed|close|paused|moving|stop|still on)\b/.test(lower) || /\bdon (close|stop)\b/.test(lower)) {
    return "queue_status";
  }
  return "unknown";
}

/** Extract a ticket display number (e.g. "A012") mentioned in a message. */
export function extractDisplayNumber(message: string): string | null {
  const match = message.toUpperCase().match(/\b([A-Z]{1,3}\d{3,})\b/);
  return match ? match[1] : null;
}

function people(count: number, vocab: CustomerVocabulary): string {
  return count === 1 ? `1 ${vocab.singular}` : `${count} ${vocab.plural}`;
}

/**
 * Build the answer for one intent from the asker's scoped context. Every
 * branch uses only the asker's own facts and queue-level counts — there
 * is no input here that could identify another visitor.
 */
export function buildCustomerAnswer(
  intent: CustomerIntent,
  ctx: CustomerTicketContext,
  vocab: CustomerVocabulary,
): string {
  const ahead = ctx.peopleAhead ?? 0;

  switch (intent) {
    case "other_person":
      return `I can only share details about your own ticket (${ctx.displayNumber}) — I can't look up anyone else's place or ticket. Ask me "where am I?" or "how long will I wait?" and I'll tell you about yours.`;

    case "my_ticket_number":
      return `Your ticket number is ${ctx.displayNumber} for ${ctx.queueName} at ${ctx.businessName}. Keep this page open — staff will call ${ctx.displayNumber} when it is your turn.`;

    case "which_counter":
      return `There is no fixed counter for your ticket — staff call tickets by number in order. When ${ctx.displayNumber} is called, head to the service area and staff will direct you.`;

    case "now_serving": {
      if (ctx.status === "serving") {
        return `That is you — ticket ${ctx.displayNumber} is being served right now. Please head to the service area if you are not there yet.`;
      }
      if (ctx.nowServing) {
        return `Ticket ${ctx.nowServing} is being served right now in ${ctx.queueName}. Your ticket is ${ctx.displayNumber}${ctx.status === "waiting" ? `, with ${people(ahead, vocab)} ahead of you` : ""}.`;
      }
      return `Nobody is being served at this exact moment in ${ctx.queueName}. Your ticket is ${ctx.displayNumber}${ctx.status === "waiting" ? `, with ${people(ahead, vocab)} ahead of you` : ""}.`;
    }

    case "queue_status": {
      if (ctx.queueStatus === "paused") {
        return `The ${ctx.queueName} queue is paused right now. Your ticket (${ctx.displayNumber}) is still recorded — please check with staff for updates.`;
      }
      if (ctx.queueStatus === "closed") {
        return `The ${ctx.queueName} queue is closed to new joins right now. Your ticket (${ctx.displayNumber}) is still recorded — please check with staff for updates.`;
      }
      return `The ${ctx.queueName} queue is open and moving. ${ctx.nowServing ? `Ticket ${ctx.nowServing} is being served now.` : "Nobody is being served at this exact moment."}`;
    }

    case "people_ahead": {
      if (ctx.status === "serving") return "It is your turn — you are being served right now.";
      if (ctx.status !== "waiting") {
        return `Your ticket (${ctx.displayNumber}) is ${ctx.status.replace("_", " ")}, so you are no longer in the waiting line.`;
      }
      if (ahead === 0) return "There is nobody ahead of you — you are next in line. Please wait for staff to call your number.";
      return `There ${ahead === 1 ? "is" : "are"} ${people(ahead, vocab)} ahead of you in ${ctx.queueName}.`;
    }

    case "people_behind": {
      if (ctx.status !== "waiting") {
        return `Your ticket (${ctx.displayNumber}) is ${ctx.status.replace("_", " ")}, so there is no line behind you anymore.`;
      }
      const behind = ctx.peopleBehind ?? 0;
      if (behind === 0) return "There is nobody behind you yet — you are the last person in line right now.";
      return `There ${behind === 1 ? "is" : "are"} ${people(behind, vocab)} behind you in ${ctx.queueName}.`;
    }

    case "my_position": {
      if (ctx.status === "serving") return "It is your turn — you are being served right now.";
      if (ctx.status !== "waiting") {
        return `Your ticket (${ctx.displayNumber}) is ${ctx.status.replace("_", " ")}.`;
      }
      const position = ahead + 1;
      if (ahead === 0) {
        return `You are first in line for ${ctx.queueName} — next to be called. Your ticket number is ${ctx.displayNumber}.`;
      }
      return `You are number ${position} in line for ${ctx.queueName}: ${people(ahead, vocab)} ${ahead === 1 ? "is" : "are"} ahead of you. Your ticket number is ${ctx.displayNumber}.`;
    }

    case "estimated_wait": {
      if (ctx.status === "serving") return "No more waiting — it is your turn right now.";
      if (ctx.status !== "waiting") {
        return `Your ticket (${ctx.displayNumber}) is ${ctx.status.replace("_", " ")}, so there is no wait to estimate.`;
      }
      if (ctx.queueStatus !== "open") {
        return `The queue is ${ctx.queueStatus} right now, so I can't estimate your wait. Your ticket is still recorded — please check with staff.`;
      }
      if (ahead === 0) return "You are next in line, so your wait should only be a few minutes at most.";
      const estimate = estimateWaitSeconds({
        peopleAhead: ctx.peopleAhead,
        avgServiceSecondsToday: ctx.avgServiceSecondsToday,
        servedTodayCount: ctx.servedTodayCount,
      });
      if (estimate === null) {
        const position = ahead + 1;
        return `I can't estimate your wait yet — not enough ${vocab.plural} have been served today to work out a reliable average. You are number ${position} in line (${people(ahead, vocab)} ahead of you), so keep this page open and watch for your number.`;
      }
      return `Your estimated wait is ${formatEstimatedWait(estimate)}. That is based on ${people(ahead, vocab)} ahead of you and how long service has been taking today. Times can change — follow staff instructions when your number is close.`;
    }

    default:
      return `I can help with your own ticket. You can ask me: "Where am I in line?", "How many ${vocab.plural} are before me?", "How many are after me?", "How long will I wait?", "What is my ticket number?", or "Who is being served now?"`;
  }
}
