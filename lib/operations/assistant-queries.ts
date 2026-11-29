import {
  assertQueueInScope,
  dateStringInTimezone,
  formatQueueLabel,
  formatWaitDuration,
  weekStartDateString,
  type OperatorAnswer,
  type OperatorQueue,
} from "./assistant";
import type { OperationsDb, OperatorScope } from "./assistant-data";

/**
 * Fixed, parameterised executors for the operator assistant's intents.
 *
 * Scoping law: every query is filtered to the operator's own workspace —
 * tickets/bookings only ever for queue ids in the resolved scope list,
 * bookings additionally by the workspace id. Nothing here accepts a queue
 * id from the caller without assertQueueInScope, and customer phone
 * numbers are never selected.
 */

function messageAnswer(text: string, queueId: string | null = null): OperatorAnswer {
  return { kind: "message", text, queueId };
}

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

interface TicketRow {
  queue_id: string;
  status: string;
  display_number: string;
  joined_at: string;
  called_at: string | null;
  service_date: string;
}

async function loadTickets(
  db: OperationsDb,
  queueIds: string[],
  filters: { statusIn?: string[]; serviceDate?: string; serviceDateFrom?: string },
): Promise<TicketRow[]> {
  let query = db
    .from("tickets")
    .select("queue_id,status,display_number,joined_at,called_at,service_date")
    .in("queue_id", queueIds);
  if (filters.statusIn) query = query.in("status", filters.statusIn);
  if (filters.serviceDate) query = query.eq("service_date", filters.serviceDate);
  if (filters.serviceDateFrom) query = query.gte("service_date", filters.serviceDateFrom);
  const { data } = await query.limit(5000);
  return (data ?? []) as unknown as TicketRow[];
}

function targetQueues(scope: OperatorScope, queue: OperatorQueue | null): OperatorQueue[] {
  return queue ? [assertQueueInScope(queue.id, scope.queues)] : scope.queues;
}

export async function answerWaitingNow(
  db: OperationsDb,
  scope: OperatorScope,
  queue: OperatorQueue | null,
): Promise<OperatorAnswer> {
  const targets = targetQueues(scope, queue);
  const tickets = await loadTickets(
    db,
    targets.map((q) => q.id),
    { statusIn: ["waiting", "serving"] },
  );
  const waitingByQueue = new Map<string, number>();
  const servingByQueue = new Map<string, number>();
  for (const t of tickets) {
    const map = t.status === "serving" ? servingByQueue : waitingByQueue;
    map.set(t.queue_id, (map.get(t.queue_id) ?? 0) + 1);
  }
  const totalWaiting = tickets.filter((t) => t.status === "waiting").length;
  const vocab = scope.vocabulary;

  if (targets.length === 1) {
    const only = targets[0];
    const serving = servingByQueue.get(only.id) ?? 0;
    return messageAnswer(
      `${totalWaiting} ${totalWaiting === 1 ? vocab.singular : vocab.plural} waiting in ${formatQueueLabel(only)} right now${serving ? `, with ${serving} being served` : ""}.`,
      only.id,
    );
  }

  const rows = targets.map((q) => [
    formatQueueLabel(q),
    String(waitingByQueue.get(q.id) ?? 0),
    String(servingByQueue.get(q.id) ?? 0),
  ]);
  return {
    kind: "table",
    title: `Waiting now — ${scope.businessName}`,
    text: `${totalWaiting} ${totalWaiting === 1 ? vocab.singular : vocab.plural} waiting across ${targets.length} queues right now.`,
    columns: ["Queue", `Waiting ${vocab.plural}`, "Being served"],
    rows,
    queueId: null,
  };
}

export async function answerLongestWaiting(
  db: OperationsDb,
  scope: OperatorScope,
  queue: OperatorQueue,
  now: Date,
): Promise<OperatorAnswer> {
  const inScope = assertQueueInScope(queue.id, scope.queues);
  const { data } = await db
    .from("tickets")
    .select("queue_id,status,display_number,joined_at,called_at,service_date")
    .eq("queue_id", inScope.id)
    .eq("status", "waiting")
    .order("joined_at", { ascending: true })
    .limit(1);
  const ticket = (data ?? [])[0] as unknown as TicketRow | undefined;
  if (!ticket) {
    return messageAnswer(
      `Nobody is waiting in ${formatQueueLabel(inScope)} right now.`,
      inScope.id,
    );
  }
  const waitedSeconds = Math.max(0, (now.getTime() - new Date(ticket.joined_at).getTime()) / 1000);
  return messageAnswer(
    `Ticket ${ticket.display_number} has waited the longest in ${formatQueueLabel(inScope)} — ${formatWaitDuration(waitedSeconds)} so far (joined at ${new Date(ticket.joined_at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: scope.timeZone })}).`,
    inScope.id,
  );
}

export async function answerServedToday(
  db: OperationsDb,
  scope: OperatorScope,
  queue: OperatorQueue | null,
  now: Date,
): Promise<OperatorAnswer> {
  const targets = targetQueues(scope, queue);
  const today = dateStringInTimezone(now, scope.timeZone);
  const tickets = await loadTickets(
    db,
    targets.map((q) => q.id),
    { statusIn: ["completed", "no_show"], serviceDate: today },
  );
  const servedByQueue = new Map<string, number>();
  const noShowByQueue = new Map<string, number>();
  for (const t of tickets) {
    const map = t.status === "completed" ? servedByQueue : noShowByQueue;
    map.set(t.queue_id, (map.get(t.queue_id) ?? 0) + 1);
  }
  const totalServed = tickets.filter((t) => t.status === "completed").length;
  const totalNoShow = tickets.length - totalServed;
  const vocab = scope.vocabulary;

  if (targets.length === 1) {
    const only = targets[0];
    return messageAnswer(
      `${formatQueueLabel(only)} has served ${totalServed} ${totalServed === 1 ? vocab.singular : vocab.plural} today, with ${totalNoShow} no-show${totalNoShow === 1 ? "" : "s"}.`,
      only.id,
    );
  }

  return {
    kind: "table",
    title: `Served today — ${scope.businessName}`,
    text: `${totalServed} ${vocab.plural} served across ${targets.length} queues today, with ${totalNoShow} no-show${totalNoShow === 1 ? "" : "s"}.`,
    columns: ["Queue", "Served today", "No-shows"],
    rows: targets.map((q) => [
      formatQueueLabel(q),
      String(servedByQueue.get(q.id) ?? 0),
      String(noShowByQueue.get(q.id) ?? 0),
    ]),
    queueId: null,
  };
}

export async function answerAverageWait(
  db: OperationsDb,
  scope: OperatorScope,
  queue: OperatorQueue | null,
  period: "today" | "week",
  now: Date,
): Promise<OperatorAnswer> {
  const targets = targetQueues(scope, queue);
  const today = dateStringInTimezone(now, scope.timeZone);
  const tickets = await loadTickets(
    db,
    targets.map((q) => q.id),
    period === "week"
      ? { statusIn: ["completed", "serving"], serviceDateFrom: weekStartDateString(now, scope.timeZone) }
      : { statusIn: ["completed", "serving"], serviceDate: today },
  );
  const waitsByQueue = new Map<string, number[]>();
  for (const t of tickets) {
    if (!t.called_at) continue;
    const wait = (new Date(t.called_at).getTime() - new Date(t.joined_at).getTime()) / 1000;
    if (!Number.isFinite(wait) || wait < 0) continue;
    const list = waitsByQueue.get(t.queue_id) ?? [];
    list.push(wait);
    waitsByQueue.set(t.queue_id, list);
  }
  const allWaits = [...waitsByQueue.values()].flat();
  const spanLabel = period === "week" ? "this week" : "today";
  if (allWaits.length === 0) {
    return messageAnswer(
      `No ${scope.vocabulary.plural} have been called yet ${spanLabel}, so there is no average wait to report.`,
      queue?.id ?? null,
    );
  }
  const average = allWaits.reduce((a, b) => a + b, 0) / allWaits.length;

  if (targets.length === 1) {
    return messageAnswer(
      `The average wait in ${formatQueueLabel(targets[0])} ${spanLabel} is ${formatWaitDuration(average)}, across ${allWaits.length} called ${allWaits.length === 1 ? scope.vocabulary.singular : scope.vocabulary.plural}.`,
      targets[0].id,
    );
  }

  return {
    kind: "table",
    title: `Average wait ${spanLabel} — ${scope.businessName}`,
    text: `Across all queues, the average wait ${spanLabel} is ${formatWaitDuration(average)} (${allWaits.length} called).`,
    columns: ["Queue", "Average wait", "Called"],
    rows: targets.map((q) => {
      const waits = waitsByQueue.get(q.id) ?? [];
      const avg = waits.length ? waits.reduce((a, b) => a + b, 0) / waits.length : null;
      return [formatQueueLabel(q), avg === null ? "—" : formatWaitDuration(avg), String(waits.length)];
    }),
    queueId: null,
  };
}

export async function answerBusiestPeriods(
  db: OperationsDb,
  scope: OperatorScope,
  queue: OperatorQueue | null,
  now: Date,
): Promise<OperatorAnswer> {
  const targets = targetQueues(scope, queue);
  const tickets = await loadTickets(
    db,
    targets.map((q) => q.id),
    { serviceDateFrom: weekStartDateString(now, scope.timeZone) },
  );
  if (tickets.length === 0) {
    return messageAnswer(
      `No ${scope.vocabulary.plural} have joined ${queue ? formatQueueLabel(queue) : "any queue"} this week yet, so there are no busy periods to report.`,
      queue?.id ?? null,
    );
  }

  const dayCounts = new Map<string, number>();
  const hourCounts = new Map<number, number>();
  const dayFormatter = new Intl.DateTimeFormat("en-GB", {
    weekday: "long",
    timeZone: scope.timeZone,
  });
  const hourFormatter = new Intl.DateTimeFormat("en-GB", {
    hour: "numeric",
    hour12: false,
    timeZone: scope.timeZone,
  });
  for (const t of tickets) {
    const joined = new Date(t.joined_at);
    const day = dayFormatter.format(joined);
    dayCounts.set(day, (dayCounts.get(day) ?? 0) + 1);
    const hour = Number(hourFormatter.format(joined)) % 24;
    hourCounts.set(hour, (hourCounts.get(hour) ?? 0) + 1);
  }
  const busiestDay = [...dayCounts.entries()].sort((a, b) => b[1] - a[1])[0];
  const busiestHour = [...hourCounts.entries()].sort((a, b) => b[1] - a[1])[0];
  const hourLabel = (h: number) => {
    const suffix = h < 12 ? "am" : "pm";
    const display = h % 12 === 0 ? 12 : h % 12;
    return `${display}${suffix}`;
  };

  return {
    kind: "table",
    title: `Busiest periods this week — ${scope.businessName}`,
    text: `This week${queue ? ` in ${formatQueueLabel(queue)}` : ""}: ${tickets.length} ${tickets.length === 1 ? scope.vocabulary.singular : scope.vocabulary.plural} joined. The busiest day was ${busiestDay[0]} (${busiestDay[1]} joined) and the busiest hour starts at ${hourLabel(busiestHour[0])} (${busiestHour[1]} joined).`,
    columns: ["Day", `Joined ${scope.vocabulary.plural}`],
    rows: [...dayCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([day, count]) => [day, String(count)]),
    queueId: queue?.id ?? null,
  };
}

export async function answerBookingsToday(
  db: OperationsDb,
  scope: OperatorScope,
  queue: OperatorQueue | null,
  now: Date,
): Promise<OperatorAnswer> {
  const targets = targetQueues(scope, queue);
  const today = dateStringInTimezone(now, scope.timeZone);
  const { data } = await db
    .from("bookings")
    .select("queue_id,customer_name,booking_reference,start_time,status")
    .eq("organization_id", scope.organizationId)
    .in("queue_id", targets.map((q) => q.id))
    .eq("booking_date", today)
    .neq("status", "CANCELLED")
    .neq("status", "EXPIRED")
    .order("start_time", { ascending: true })
    .limit(50);
  const bookings = (data ?? []) as unknown as Array<{
    queue_id: string;
    customer_name: string;
    booking_reference: string;
    start_time: string;
    status: string;
  }>;
  if (bookings.length === 0) {
    return messageAnswer(
      `No bookings for today${queue ? ` in ${formatQueueLabel(queue)}` : ""}.`,
      queue?.id ?? null,
    );
  }
  const queueName = new Map(scope.queues.map((q) => [q.id, formatQueueLabel(q)]));
  return {
    kind: "table",
    title: `Today's bookings — ${scope.businessName}`,
    text: `${bookings.length} booking${bookings.length === 1 ? "" : "s"} for today${queue ? ` in ${formatQueueLabel(queue)}` : ""}.`,
    columns: ["Time", capitalise(scope.vocabulary.singular), "Reference", "Queue", "Status"],
    rows: bookings.map((b) => [
      String(b.start_time).slice(0, 5),
      String(b.customer_name),
      String(b.booking_reference),
      queueName.get(String(b.queue_id)) ?? "",
      String(b.status).replaceAll("_", " "),
    ]),
    queueId: queue?.id ?? null,
  };
}

export async function answerQueueStatus(
  db: OperationsDb,
  scope: OperatorScope,
  queue: OperatorQueue,
): Promise<OperatorAnswer> {
  const inScope = assertQueueInScope(queue.id, scope.queues);
  const tickets = await loadTickets(db, [inScope.id], { statusIn: ["waiting", "serving"] });
  const waiting = tickets.filter((t) => t.status === "waiting").length;
  const serving = tickets.filter((t) => t.status === "serving").length;
  return messageAnswer(
    `${formatQueueLabel(inScope)} is ${inScope.status}: ${waiting} ${waiting === 1 ? scope.vocabulary.singular : scope.vocabulary.plural} waiting${serving ? ` and ${serving} being served` : ""}.`,
    inScope.id,
  );
}
