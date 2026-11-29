"use client";

import { useRef, useState } from "react";
import { ArrowRight, Sparkles } from "lucide-react";
import { askCustomerAssistantAction } from "@/app/(public)/ticket/[token]/assistant-actions";

interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
}

const QUICK_CHIPS = [
  { label: "Where am I?", message: "Where am I in the line?" },
  { label: "How long?", message: "How long will I wait?" },
  { label: "Who is being served now?", message: "Who is being served now?" },
] as const;

/**
 * "Ask about your ticket" — a small chat box on the live ticket page.
 * Answers come from the visitor's own token-scoped ticket data only.
 */
export function CustomerTicketAssistant({ token }: { token: string }) {
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: "welcome",
      role: "assistant",
      text: "Hi! I can answer questions about your own ticket — where you are in line, how many people are before or after you, and roughly how long you will wait.",
    },
  ]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);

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
      const res = await askCustomerAssistantAction(token, text);
      setMessages((prev) => [
        ...prev,
        {
          id: crypto.randomUUID(),
          role: "assistant",
          text: res.ok
            ? res.answer
            : "Sorry — I couldn't answer that just now. Please try again, or ask staff for help.",
        },
      ]);
      scrollToEnd();
    } catch {
      setMessages((prev) => [
        ...prev,
        {
          id: crypto.randomUUID(),
          role: "assistant",
          text: "Sorry — I couldn't answer that just now. Please try again, or ask staff for help.",
        },
      ]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      aria-label="Ask about your ticket"
      className="mt-6 rounded-2xl border border-black/10 bg-white p-4 text-left sm:p-5"
    >
      <div className="flex items-center gap-2">
        <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-[#ff6b2b] to-[#ff4765] text-white">
          <Sparkles size={16} aria-hidden="true" />
        </span>
        <h2 className="font-bold text-[#111318]">Ask about your ticket</h2>
      </div>

      <div className="mt-3 flex flex-wrap gap-2">
        {QUICK_CHIPS.map((chip) => (
          <button
            key={chip.label}
            type="button"
            disabled={busy}
            onClick={() => void send(chip.message)}
            className="rounded-full border border-black/15 bg-[#fffaf7] px-3 py-1.5 text-xs font-bold text-[#111318] transition hover:border-black/30 disabled:opacity-60"
          >
            {chip.label}
          </button>
        ))}
      </div>

      <div
        ref={listRef}
        className="mt-3 max-h-64 space-y-2 overflow-y-auto pr-1"
        aria-live="polite"
      >
        {messages.map((m) => (
          <div key={m.id} className={m.role === "user" ? "flex justify-end" : "flex justify-start"}>
            <div
              className={
                m.role === "user"
                  ? "max-w-[85%] rounded-2xl rounded-br-md bg-[#ff6b2b] px-3.5 py-2.5 text-sm font-semibold text-white"
                  : "max-w-[90%] rounded-2xl rounded-bl-md border border-black/10 bg-[#fffaf7] px-3.5 py-2.5 text-sm leading-relaxed text-[#111318]"
              }
            >
              <p>{m.text}</p>
            </div>
          </div>
        ))}
        {busy ? (
          <p className="text-xs font-semibold text-[#d94b14]" role="status">
            Checking your ticket…
          </p>
        ) : null}
      </div>

      <div className="mt-3 flex gap-2">
        <label className="sr-only" htmlFor="customer-assistant-input">
          Ask about your ticket
        </label>
        <input
          id="customer-assistant-input"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void send();
          }}
          placeholder="e.g. How many people dey before me?"
          className="min-h-11 flex-1 rounded-xl border border-black/15 bg-white px-3 text-base"
        />
        <button
          type="button"
          disabled={busy || !input.trim()}
          onClick={() => void send()}
          className="flex min-h-11 items-center gap-1.5 rounded-xl bg-[#ff6b2b] px-4 font-semibold text-white disabled:opacity-60"
        >
          <ArrowRight size={16} aria-hidden="true" />
          Ask
        </button>
      </div>
      <p className="mt-2 text-xs text-muted">
        Answers use your ticket only — I can’t see or share anyone else’s details.
      </p>
    </section>
  );
}
