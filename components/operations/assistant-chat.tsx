"use client";

import { useRef, useState } from "react";
import {
  ArrowRight,
  BarChart3,
  CalendarClock,
  CheckCircle2,
  Clock3,
  Download,
  ListOrdered,
  MessageCircleQuestion,
  Sparkles,
  Users,
} from "lucide-react";
import { CustomDropdown } from "@/components/ui/custom-dropdown";
import { useToast } from "@/components/ui/toast";
import { askOperatorAssistantAction } from "@/lib/operations/assistant-actions";
import {
  formatQueueLabel,
  type OperatorAnswer,
  type OperatorQueue,
  type SectorVocabulary,
} from "@/lib/operations/assistant";

interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  text?: string;
  answer?: OperatorAnswer;
}

function toCsv(columns: string[], rows: string[][]): string {
  const escape = (value: string) => `"${value.replaceAll('"', '""')}"`;
  return [columns.map(escape).join(","), ...rows.map((r) => r.map(escape).join(","))].join("\n");
}

function downloadCsv(title: string, columns: string[], rows: string[][]) {
  const blob = new Blob([toCsv(columns, rows)], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${title.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").toLowerCase() || "turnmark-export"}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

const paperCardClass =
  "relative w-full max-w-[95%] rounded-2xl border border-black/5 bg-white p-4 shadow-[0_12px_32px_rgba(17,19,24,0.10)] sm:p-5";

export function OperatorAssistantChat({
  queues,
  vocabulary,
  businessName,
}: {
  queues: OperatorQueue[];
  vocabulary: SectorVocabulary;
  businessName: string;
}) {
  const toast = useToast();
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: "welcome",
      role: "assistant",
      text: `Hello. I answer from this workspace's own queues only: ${queues.map((q) => formatQueueLabel(q)).join("; ")}. Ask me how many ${vocabulary.plural} are waiting, who has waited the longest, how many you served today, the average wait, your busiest times, today's bookings, or whether a queue is open.`,
    },
  ]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [currentQueueId, setCurrentQueueId] = useState<string>(
    queues.length === 1 ? queues[0].id : "",
  );
  const listRef = useRef<HTMLDivElement>(null);

  const currentQueue = queues.find((q) => q.id === currentQueueId) ?? null;

  function scrollToEnd() {
    requestAnimationFrame(() => {
      listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: "smooth" });
    });
  }

  async function send(raw?: string) {
    const text = (raw ?? input).trim();
    if (!text || busy) return;
    setInput("");
    setMessages((prev) => [...prev, { id: crypto.randomUUID(), role: "user", text }]);
    scrollToEnd();
    setBusy(true);
    try {
      const res = await askOperatorAssistantAction({
        message: text,
        currentQueueId: currentQueueId || null,
      });
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      if (res.answer.queueId) setCurrentQueueId(res.answer.queueId);
      setMessages((prev) => [
        ...prev,
        { id: crypto.randomUUID(), role: "assistant", answer: res.answer },
      ]);
      scrollToEnd();
    } catch {
      toast.error("The assistant could not answer right now. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  const quickActions = [
    { label: "Waiting now", hint: `How many ${vocabulary.plural}`, icon: Users, message: `How many ${vocabulary.plural} are waiting right now?` },
    { label: "Longest waiting", hint: "Who is next to help", icon: MessageCircleQuestion, message: "Who has waited the longest?" },
    { label: "Served today", hint: "Served & no-shows", icon: ListOrdered, message: "How many did we serve today?" },
    { label: "Average wait", hint: "This week's waits", icon: Clock3, message: "What is the average wait this week?" },
    { label: "Busiest times", hint: "Peak days & hours", icon: BarChart3, message: "When are we busiest this week?" },
    { label: "Today's bookings", hint: "Appointments list", icon: CalendarClock, message: "Show today's bookings" },
    { label: "Queue status", hint: "Open, paused, closed", icon: CheckCircle2, message: "What is the queue status?" },
  ] as const;

  function renderTableCard(answer: Extract<OperatorAnswer, { kind: "table" }>) {
    return (
      <div className={paperCardClass}>
        <div className="mb-3 flex items-center gap-2">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-[#ff6b2b] to-[#ff4765] text-white">
            <ListOrdered size={16} aria-hidden="true" />
          </span>
          <p className="font-bold text-[#111318]">{answer.title}</p>
        </div>
        <p className="mb-3 leading-relaxed text-[#111318]">{answer.text}</p>
        <div className="overflow-x-auto rounded-xl border border-black/10 bg-white">
          <table className="w-full min-w-[420px] text-left text-xs sm:text-sm">
            <thead>
              <tr className="border-y border-black/10 bg-[#fff5ef]">
                {answer.columns.map((col) => (
                  <th key={col} className="px-3 py-2 font-bold text-[#111318]">
                    {col}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {answer.rows.map((row, i) => (
                <tr key={i} className="border-b border-black/5 last:border-0">
                  {row.map((cell, j) => (
                    <td key={j} className="px-3 py-2">
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <button
          type="button"
          onClick={() => downloadCsv(answer.title, answer.columns, answer.rows)}
          className="button-secondary mt-3"
        >
          <Download size={14} aria-hidden="true" />
          Export CSV
        </button>
      </div>
    );
  }

  function renderAssistantMessage(m: ChatMessage) {
    const answer = m.answer;
    if (answer?.kind === "table") return renderTableCard(answer);
    return (
      <div className="w-full max-w-[95%] rounded-2xl rounded-bl-md border border-black/10 bg-[#fffaf7] px-4 py-3 text-sm text-[#111318]">
        <p className="leading-relaxed">{answer ? answer.text : m.text}</p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* ── Concept A hero: Command Centre ─────────────────────────────── */}
      <section
        className="relative overflow-hidden rounded-3xl bg-[#111318] p-5 text-white shadow-[0_18px_40px_rgba(17,19,24,0.35)] sm:p-6"
        aria-label="Operator assistant"
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-16 -top-16 h-56 w-56 animate-pulse rounded-full bg-[radial-gradient(circle_at_center,#ff6b2b_0%,#ff4765_45%,transparent_70%)] opacity-60 blur-2xl"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-20 left-1/3 h-40 w-40 rounded-full bg-[radial-gradient(circle_at_center,#ff4765_0%,transparent_70%)] opacity-30 blur-2xl"
        />
        <div className="relative space-y-5">
          <div className="flex flex-wrap items-center gap-3">
            <span className="flex h-12 w-12 items-center justify-center rounded-full bg-gradient-to-br from-[#ff6b2b] to-[#ff4765] shadow-[0_0_24px_rgba(255,107,43,0.65)]">
              <Sparkles size={22} aria-hidden="true" />
            </span>
            <div>
              <h2 className="text-xl font-black leading-tight">Ask TuRnMaRk AI</h2>
              <p className="text-sm text-white/70">
                Live answers from {businessName ? `${businessName}’s` : "your"} queues — waiting
                counts, waits, busy periods and today’s bookings.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-end gap-3">
            <div className="min-w-56 flex-1 sm:max-w-xs">
              <p className="mb-1.5 text-[12.5px] font-bold text-white/80">Answering for</p>
              <CustomDropdown
                value={currentQueueId}
                onChange={(val) => setCurrentQueueId(val)}
                options={[
                  { value: "", label: queues.length > 1 ? "All queues" : "—" },
                  ...queues.map((q) => ({ value: q.id, label: formatQueueLabel(q) })),
                ]}
              />
            </div>
            {currentQueue ? (
              <p
                className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/10 px-3 py-1.5 text-xs font-semibold"
                role="status"
              >
                <span className="h-2 w-2 rounded-full bg-gradient-to-r from-[#ff6b2b] to-[#ff4765]" />
                Context: {formatQueueLabel(currentQueue)}
              </p>
            ) : (
              <p className="inline-flex items-center rounded-full border border-white/15 bg-white/10 px-3 py-1.5 text-xs font-semibold" role="status">
                All queues — name a queue in your message to narrow an answer.
              </p>
            )}
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
            {quickActions.map((action) => (
              <button
                key={action.label}
                type="button"
                disabled={busy}
                onClick={() => void send(action.message)}
                className="rounded-2xl border border-white/10 bg-white/5 p-3 text-left transition hover:bg-white/10 disabled:opacity-60"
              >
                <span className="mb-2 flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-[#ff6b2b] to-[#ff4765] text-white">
                  <action.icon size={16} aria-hidden="true" />
                </span>
                <span className="block text-sm font-bold leading-tight">{action.label}</span>
                <span className="mt-0.5 block text-[11px] text-white/60">{action.hint}</span>
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* ── Conversation: bubbles for chat, paper cards for data ── */}
      <section className="panel p-4 sm:p-6" aria-label="Operator assistant conversation">
        <div
          ref={listRef}
          className="max-h-[60vh] space-y-3 overflow-y-auto pr-1"
          aria-live="polite"
        >
          {messages.map((m) => (
            <div key={m.id} className={m.role === "user" ? "flex justify-end" : "flex justify-start"}>
              {m.role === "user" ? (
                <div className="max-w-[85%] rounded-2xl rounded-br-md bg-[#ff6b2b] px-4 py-3 text-sm font-semibold text-white">
                  <p>{m.text}</p>
                </div>
              ) : (
                renderAssistantMessage(m)
              )}
            </div>
          ))}
          {busy ? (
            <p className="text-xs font-semibold text-[#d94b14]" role="status">
              TuRnMaRk AI is working on that…
            </p>
          ) : null}
        </div>

        <div className="mt-4 flex flex-col gap-2 sm:flex-row">
          <label className="sr-only" htmlFor="operator-assistant-input">
            Ask about your queues
          </label>
          <input
            id="operator-assistant-input"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void send();
            }}
            placeholder={`e.g. How many ${vocabulary.plural} are waiting? — or: Show today’s bookings`}
            className="min-h-12 flex-1 rounded-xl border border-black/15 bg-white px-3.5 text-base"
          />
          <button
            type="button"
            disabled={busy || !input.trim()}
            onClick={() => void send()}
            className="button-primary"
          >
            <ArrowRight size={16} aria-hidden="true" />
            {busy ? "Asking…" : "Ask"}
          </button>
        </div>
      </section>
    </div>
  );
}
