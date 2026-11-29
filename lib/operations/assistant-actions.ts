"use server";

import { requireBusinessMembership } from "@/lib/business/membership";
import { classifyOperatorQueryWithClaude } from "@/lib/ai/anthropic";
import {
  formatQueueLabel,
  parseOperatorMessageHeuristically,
  resolveOperatorQueue,
  type OperatorAnswer,
  type OperatorQueue,
} from "./assistant";
import { getOperatorScope, operationsDb } from "./assistant-data";
import {
  answerAverageWait,
  answerBookingsToday,
  answerBusiestPeriods,
  answerLongestWaiting,
  answerQueueStatus,
  answerServedToday,
  answerWaitingNow,
} from "./assistant-queries";

const OPERATOR_ROLES = ["owner", "admin", "staff"];

function messageAnswer(text: string, queueId: string | null = null): OperatorAnswer {
  return { kind: "message", text, queueId };
}

/**
 * Ask the Queue Operator AI assistant. Read-only: the assistant classifies
 * the message into a safe intent, resolves any named queue strictly
 * against the operator's own workspace queues, and runs a fixed query.
 * It never writes and never sees another workspace's queues.
 */
export async function askOperatorAssistantAction(input: {
  message: string;
  currentQueueId?: string | null;
}): Promise<{ ok: true; answer: OperatorAnswer } | { ok: false; error: string }> {
  const membership = await requireBusinessMembership();
  if (!OPERATOR_ROLES.includes(membership.role)) {
    return { ok: false, error: "The operator assistant is available to workspace staff only." };
  }
  const message = input.message?.trim();
  if (!message) return { ok: false, error: "Type a question first." };
  if (message.length > 500) return { ok: false, error: "Please keep the question under 500 characters." };

  const db = await operationsDb();
  const scope = await getOperatorScope(db);
  if (scope.queues.length === 0) {
    return {
      ok: true,
      answer: messageAnswer(
        "This workspace has no queues yet, so there is no queue data I can pull. Create your first queue and I will answer questions about it right away.",
      ),
    };
  }

  const currentQueue = scope.queues.find((q) => q.id === input.currentQueueId) ?? null;
  const parsed =
    (await classifyOperatorQueryWithClaude({
      message,
      queues: scope.queues,
      currentQueueName: currentQueue?.name ?? null,
    })) ?? parseOperatorMessageHeuristically(message);

  const resolution = resolveOperatorQueue({
    parsed,
    message,
    queues: scope.queues,
    currentQueueId: currentQueue?.id ?? null,
  });

  if (resolution.status === "forbidden") {
    const list = scope.queues.map((q) => formatQueueLabel(q)).join("; ");
    return {
      ok: true,
      answer: messageAnswer(
        `"${resolution.queueName}" is not one of this workspace's queues, so I cannot pull its data. Your queues: ${list}.`,
      ),
    };
  }
  if (resolution.status === "clarify") {
    return { ok: true, answer: messageAnswer(resolution.message) };
  }

  const queue: OperatorQueue | null =
    resolution.status === "resolved" ? resolution.queue : null;
  const now = new Date();

  switch (parsed.intent) {
    case "waiting_now":
      return { ok: true, answer: await answerWaitingNow(db, scope, queue) };
    case "longest_waiting":
      // Queue-scoped intent: resolution guarantees a queue here (clarify
      // and forbidden returned above); fall back to the first queue's
      // longest-waiting ticket only if resolution narrowed to "all".
      return {
        ok: true,
        answer: await answerLongestWaiting(db, scope, queue ?? scope.queues[0], now),
      };
    case "served_today":
      return { ok: true, answer: await answerServedToday(db, scope, queue, now) };
    case "average_wait":
      return {
        ok: true,
        answer: await answerAverageWait(db, scope, queue, parsed.period ?? "today", now),
      };
    case "busiest_periods":
      return { ok: true, answer: await answerBusiestPeriods(db, scope, queue, now) };
    case "bookings_today":
      return { ok: true, answer: await answerBookingsToday(db, scope, queue, now) };
    case "queue_status":
      return {
        ok: true,
        answer: await answerQueueStatus(db, scope, queue ?? scope.queues[0]),
      };
    default:
      return {
        ok: true,
        answer: messageAnswer(
          `I can answer questions about this workspace's queues (${scope.queues.map((q) => q.name).join(", ")}). Try: "How many ${scope.vocabulary.plural} are waiting?", "Who has waited the longest?", "How many did we serve today?", "What is the average wait this week?", "When are we busiest?", "Show today's bookings", or "Is the queue open?". Name a queue to narrow any answer to it.`,
          queue?.id ?? null,
        ),
      };
  }
}
