/**
 * Queue Operator AI assistant — pure intent/scoping logic.
 *
 * Mirrors the lecturer assistant's architecture (lib/academic/assistant):
 * the model (or the heuristic fallback below) only classifies a message
 * into a small set of safe, parameterised intents; server code then
 * resolves the queue strictly against the signed-in operator's own
 * workspace queues and executes fixed queries. A queue that is not in the
 * operator's workspace list can never resolve — see resolveOperatorQueue.
 */

export interface OperatorQueue {
  id: string;
  name: string;
  serviceName: string;
  status: "open" | "paused" | "closed";
  locationName: string;
}

/** Minimal queue reference the AI classifier is allowed to see. */
export interface OperatorQueueRef {
  name: string;
  serviceName: string;
}

/** Structured answer the chat UI renders (text or a table card). */
export type OperatorAnswer =
  | { kind: "message"; text: string; queueId: string | null }
  | {
      kind: "table";
      text: string;
      title: string;
      columns: string[];
      rows: string[][];
      queueId: string | null;
    };

export type OperatorIntent =
  | "waiting_now"
  | "longest_waiting"
  | "served_today"
  | "average_wait"
  | "busiest_periods"
  | "bookings_today"
  | "queue_status"
  | "unknown";

/** Intents that are about one specific queue and must clarify when ambiguous. */
export const QUEUE_SCOPED_INTENTS: ReadonlySet<OperatorIntent> = new Set([
  "longest_waiting",
  "queue_status",
]);

export interface ParsedOperatorQuery {
  intent: OperatorIntent;
  /** Queue name as named by the user/model — validated server-side, never trusted. */
  queueName: string | null;
  /** For average_wait: which span to average over. */
  period: "today" | "week" | null;
}

/**
 * How the people in the queue are referred to. Driven by the workspace's
 * own declared organisation type (the platform's existing taxonomy in
 * public.organization_type), with the free-text industry as a fallback for
 * workspaces that never picked a type.
 */
export interface SectorVocabulary {
  singular: string;
  plural: string;
}

export function sectorVocabulary(input: {
  organizationType?: string | null;
  industry?: string | null;
}): SectorVocabulary {
  switch (input.organizationType) {
    case "HOSPITAL_CLINIC":
      return { singular: "patient", plural: "patients" };
    case "BANK_FINANCIAL":
      return { singular: "customer", plural: "customers" };
    case "UNIVERSITY_SCHOOL":
      return { singular: "student", plural: "students" };
    case "GOVERNMENT_OFFICE":
      return { singular: "visitor", plural: "visitors" };
    case "SALON_BARBERSHOP":
      return { singular: "client", plural: "clients" };
    default:
      break;
  }
  const industry = (input.industry ?? "").toLowerCase();
  if (/\b(hospital|clinic|health|medical|pharmacy)\b/.test(industry)) {
    return { singular: "patient", plural: "patients" };
  }
  if (/\b(school|university|college|education|academy)\b/.test(industry)) {
    return { singular: "student", plural: "students" };
  }
  if (/\b(government|agency|ministry|municipal|council)\b/.test(industry)) {
    return { singular: "visitor", plural: "visitors" };
  }
  if (/\b(salon|barber|spa|beauty)\b/.test(industry)) {
    return { singular: "client", plural: "clients" };
  }
  return { singular: "customer", plural: "customers" };
}

export function formatQueueLabel(queue: OperatorQueue): string {
  const service = queue.serviceName.trim();
  const base =
    service && service.toLowerCase() !== queue.name.trim().toLowerCase()
      ? `${queue.name} (${service})`
      : queue.name;
  return queue.locationName ? `${base} — ${queue.locationName}` : base;
}

function normaliseName(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/**
 * Find one of the operator's own queues named in the message, if any.
 * Matches on the queue name or its service name appearing in the text.
 */
export function findOwnQueueInMessage(
  message: string,
  queues: OperatorQueue[],
): OperatorQueue | null {
  const normalisedMessage = ` ${normaliseName(message)} `;
  let best: OperatorQueue | null = null;
  let bestLength = 0;
  for (const queue of queues) {
    for (const candidate of [queue.name, queue.serviceName]) {
      const needle = normaliseName(candidate);
      if (needle.length >= 3 && normalisedMessage.includes(` ${needle} `)) {
        if (needle.length > bestLength) {
          best = queue;
          bestLength = needle.length;
        }
      }
    }
  }
  return best;
}

/** Match a model/user-supplied queue name against the operator's queues. */
export function matchQueueByName(
  rawName: string,
  queues: OperatorQueue[],
): OperatorQueue | null {
  const needle = normaliseName(rawName);
  if (!needle) return null;
  return (
    queues.find(
      (q) => normaliseName(q.name) === needle || normaliseName(q.serviceName) === needle,
    ) ??
    queues.find(
      (q) =>
        normaliseName(q.name).includes(needle) || normaliseName(q.serviceName).includes(needle),
    ) ??
    null
  );
}

export type QueueResolution =
  | { status: "resolved"; queue: OperatorQueue }
  | { status: "all" }
  | { status: "clarify"; message: string }
  | { status: "forbidden"; queueName: string };

/**
 * Resolve which of the operator's queues a query refers to.
 *
 * Order: explicit queue name (from the parser or the message text) →
 * current UI queue context → the workspace's only queue → aggregate
 * ("all") for workspace-wide intents, or a clarifying question for
 * queue-scoped intents. An explicitly named queue that is not in the
 * operator's workspace is "forbidden": the assistant must refuse, never
 * fall back to another queue.
 */
export function resolveOperatorQueue(input: {
  parsed: ParsedOperatorQuery;
  message: string;
  queues: OperatorQueue[];
  currentQueueId?: string | null;
}): QueueResolution {
  const { parsed, message, queues, currentQueueId } = input;

  if (parsed.queueName) {
    const match = matchQueueByName(parsed.queueName, queues);
    if (match) return { status: "resolved", queue: match };
    return { status: "forbidden", queueName: parsed.queueName };
  }

  const inMessage = findOwnQueueInMessage(message, queues);
  if (inMessage) return { status: "resolved", queue: inMessage };

  if (currentQueueId) {
    const current = queues.find((q) => q.id === currentQueueId);
    if (current) return { status: "resolved", queue: current };
  }

  if (queues.length === 1) {
    return { status: "resolved", queue: queues[0] };
  }

  if (!QUEUE_SCOPED_INTENTS.has(parsed.intent)) {
    return { status: "all" };
  }

  const list = queues.map((q) => formatQueueLabel(q)).join("; ");
  return {
    status: "clarify",
    message:
      queues.length === 0
        ? "This workspace has no queues yet, so there is no queue data I can pull. Create a queue first and I will answer from it right away."
        : `Which queue do you mean? This workspace has ${queues.length} queues: ${list}. Name one (for example, "${queues[0]?.name}") and I will pull it right away.`,
  };
}

/** Hard guard used by the data executors: the queue must be in scope. */
export function assertQueueInScope(queueId: string, queues: OperatorQueue[]): OperatorQueue {
  const queue = queues.find((q) => q.id === queueId);
  if (!queue) {
    throw new Error("Queue is outside the operator's workspace queues.");
  }
  return queue;
}

/** yyyy-mm-dd calendar date of `now` in the given IANA timezone. */
export function dateStringInTimezone(now: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

/** yyyy-mm-dd of the Monday of the current week, in the given timezone. */
export function weekStartDateString(now: Date, timeZone: string): string {
  const today = dateStringInTimezone(now, timeZone);
  const cursor = new Date(`${today}T12:00:00Z`);
  const day = cursor.getUTCDay(); // 0 = Sunday
  const diff = (day + 6) % 7; // days since Monday
  cursor.setUTCDate(cursor.getUTCDate() - diff);
  return cursor.toISOString().slice(0, 10);
}

/** "45 seconds" → "under a minute", 300 → "5 min", 3900 → "1 h 5 min". */
export function formatWaitDuration(totalSeconds: number): string {
  const seconds = Math.max(0, Math.round(totalSeconds));
  if (seconds < 60) return "under a minute";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest > 0 ? `${hours} h ${rest} min` : `${hours} h`;
}

/**
 * Deterministic fallback parser, used when the AI provider is not
 * configured. Covers the seven read intents with keyword rules; queue
 * names are extracted only as a quoted phrase (free-text queue names are
 * matched against the workspace list by findOwnQueueInMessage instead).
 * Rule order matters: bookings and "longest waiting" are checked before
 * the broader served/status/waiting families they overlap with.
 */
export function parseOperatorMessageHeuristically(message: string): ParsedOperatorQuery {
  const lower = message.toLowerCase();
  const quoted = message.match(/["“](.+?)["”]/)?.[1]?.trim() ?? null;

  let intent: OperatorIntent = "unknown";
  let period: ParsedOperatorQuery["period"] = null;

  if (/\b(bookings?|appointments?|reservations?)\b/.test(lower)) {
    intent = "bookings_today";
  } else if (/\b(longest|waiting the longest|waited (the )?longest|been waiting (the )?longest)\b/.test(lower)) {
    intent = "longest_waiting";
  } else if (/\b(busiest|peak|busiest (day|time|hour)|rush hour)\b/.test(lower)) {
    intent = "busiest_periods";
  } else if (/\b(average|avg|typical)\b[^.]*\bwait/.test(lower) || /\bhow long\b[^.]*\bwait/.test(lower) || /\bwaiting time\b/.test(lower)) {
    intent = "average_wait";
    period = /\b(week|weekly|this week)\b/.test(lower) ? "week" : "today";
  } else if (/\b(serv(e|ed|ing)|completed|seen|attended to)\b/.test(lower) || /\bno[-\s]?shows?\b/.test(lower)) {
    intent = "served_today";
  } else if (/\b(status|open|paused|closed)\b/.test(lower) && /\b(queue|branch|desk|service)\b/.test(lower)) {
    intent = "queue_status";
  } else if (/\b(waiting|in (the )?queue|how many|line)\b/.test(lower)) {
    intent = "waiting_now";
  }

  return { intent, queueName: quoted, period };
}
