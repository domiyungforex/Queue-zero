"use client";

import { useRef, useState } from "react";
import { ArrowRight, Download, Sparkles } from "lucide-react";
import { CustomDropdown } from "@/components/ui/custom-dropdown";
import { useToast } from "@/components/ui/toast";
import { askLecturerAssistantAction } from "@/lib/academic/assistant-actions";
import {
  formatCourseLabel,
  type AssistantAnswer,
  type LecturerCourse,
} from "@/lib/academic/assistant";

interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  text?: string;
  answer?: AssistantAnswer;
}

const SUGGESTIONS = [
  "Get me the test score of each student in this course",
  "Get me today's attendance",
  "Get me all of this semester's attendance in this course",
  "Show the class roster",
];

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

export function AssistantChat({ courses }: { courses: LecturerCourse[] }) {
  const toast = useToast();
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: "welcome",
      role: "assistant",
      text: `Hello. I answer from your own courses only: ${courses.map((c) => formatCourseLabel(c)).join("; ")}. Ask me for test scores, today's or this semester's attendance, or a class roster — and name a course code any time to switch course.`,
    },
  ]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [currentCourseId, setCurrentCourseId] = useState<string>(
    courses.length === 1 ? courses[0].id : "",
  );
  const listRef = useRef<HTMLDivElement>(null);

  const currentCourse = courses.find((c) => c.id === currentCourseId) ?? null;

  async function send(raw?: string) {
    const text = (raw ?? input).trim();
    if (!text || busy) return;
    setInput("");
    setMessages((prev) => [...prev, { id: crypto.randomUUID(), role: "user", text }]);
    setBusy(true);
    try {
      const res = await askLecturerAssistantAction({
        message: text,
        currentCourseId: currentCourseId || null,
      });
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      if (res.answer.courseId) setCurrentCourseId(res.answer.courseId);
      setMessages((prev) => [
        ...prev,
        { id: crypto.randomUUID(), role: "assistant", answer: res.answer },
      ]);
      requestAnimationFrame(() => {
        listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: "smooth" });
      });
    } catch {
      toast.error("The assistant could not answer right now. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel p-4 sm:p-6 space-y-4" aria-label="Lecturer assistant chat">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 font-bold text-[#111318]">
          <Sparkles size={18} className="text-[#ff6b2b]" aria-hidden="true" />
          Ask TuRnMaRk AI
        </div>
        <div className="min-w-56">
          <CustomDropdown
            label="Answering for"
            value={currentCourseId}
            onChange={(val) => setCurrentCourseId(val)}
            options={[
              { value: "", label: courses.length > 1 ? "Ask me (no course picked)" : "—" },
              ...courses.map((c) => ({ value: c.id, label: formatCourseLabel(c) })),
            ]}
          />
        </div>
      </div>
      {currentCourse ? (
        <p className="text-xs font-semibold text-neutral-600" role="status">
          Current course context: <span className="text-[#d94b14]">{formatCourseLabel(currentCourse)}</span>
        </p>
      ) : null}

      <div ref={listRef} className="max-h-[55vh] space-y-3 overflow-y-auto pr-1" aria-live="polite">
        {messages.map((m) => (
          <div key={m.id} className={m.role === "user" ? "flex justify-end" : "flex justify-start"}>
            <div
              className={
                m.role === "user"
                  ? "max-w-[85%] rounded-2xl rounded-br-md bg-[#ff6b2b] px-4 py-3 text-sm font-semibold text-white"
                  : "w-full max-w-[95%] rounded-2xl rounded-bl-md border border-black/10 bg-[#fffaf7] px-4 py-3 text-sm text-[#111318]"
              }
            >
              {m.role === "user" ? (
                <p>{m.text}</p>
              ) : m.answer ? (
                <div className="space-y-3">
                  <p className="leading-relaxed">{m.answer.text}</p>
                  {m.answer.kind === "table" ? (
                    <>
                      <div className="overflow-x-auto rounded-xl border border-black/10 bg-white">
                        <table className="w-full min-w-[420px] text-left text-xs sm:text-sm">
                          <caption className="px-3 py-2 text-left font-bold text-[#111318]">
                            {m.answer.title}
                          </caption>
                          <thead>
                            <tr className="border-y border-black/10 bg-[#fff5ef]">
                              {m.answer.columns.map((col) => (
                                <th key={col} className="px-3 py-2 font-bold text-[#111318]">
                                  {col}
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {m.answer.rows.map((row, i) => (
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
                        onClick={() =>
                          m.answer?.kind === "table" &&
                          downloadCsv(m.answer.title, m.answer.columns, m.answer.rows)
                        }
                        className="button-secondary"
                      >
                        <Download size={14} aria-hidden="true" />
                        Export CSV
                      </button>
                    </>
                  ) : null}
                </div>
              ) : (
                <p className="leading-relaxed">{m.text}</p>
              )}
            </div>
          </div>
        ))}
        {busy ? (
          <p className="text-xs font-semibold text-[#d94b14]" role="status">
            TuRnMaRk AI is checking your course data…
          </p>
        ) : null}
      </div>

      <div className="flex flex-wrap gap-2">
        {SUGGESTIONS.map((s) => (
          <button
            key={s}
            type="button"
            disabled={busy}
            onClick={() => void send(s)}
            className="rounded-full border border-[#ffd9ca] bg-white px-3 py-1.5 text-xs font-bold text-[#111318] transition hover:bg-[#fff0e8]"
          >
            {s}
          </button>
        ))}
      </div>

      <div className="flex flex-col gap-2 sm:flex-row">
        <label className="sr-only" htmlFor="assistant-input">
          Ask about your courses
        </label>
        <input
          id="assistant-input"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void send();
          }}
          placeholder="e.g. Get me today's attendance for MEE 403"
          className="min-h-12 flex-1 rounded-xl border border-black/15 bg-white px-3.5 text-base"
        />
        <button type="button" disabled={busy || !input.trim()} onClick={() => void send()} className="button-primary">
          <ArrowRight size={16} aria-hidden="true" />
          {busy ? "Asking…" : "Ask"}
        </button>
      </div>
    </section>
  );
}
