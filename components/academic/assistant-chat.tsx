"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowRight,
  CalendarCheck,
  CalendarDays,
  CheckCircle2,
  ListOrdered,
  Copy,
  Download,
  FileText,
  BookOpen,
  Pencil,
  Sparkles,
  Users,
} from "lucide-react";
import { CustomDropdown } from "@/components/ui/custom-dropdown";
import { useToast } from "@/components/ui/toast";
import {
  approveAssistantDraftAction,
  askLecturerAssistantAction,
} from "@/lib/academic/assistant-actions";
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

type DraftAnswer = Extract<
  AssistantAnswer,
  { kind: "draft_assignment" } | { kind: "draft_attendance" }
>;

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

function formatDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Concept B stamp: a pending draft is lecturer work product awaiting sign-off. */
function ApprovalStamp() {
  return (
    <span className="pointer-events-none absolute -top-3 right-4 -rotate-6 rounded-lg bg-gradient-to-r from-[#ff6b2b] to-[#ff4765] px-3 py-1 text-[10px] font-black uppercase tracking-[0.14em] text-white shadow-lg">
      Waiting for your approval
    </span>
  );
}

const paperCardClass =
  "relative w-full max-w-[95%] rounded-2xl border border-black/5 bg-white p-4 shadow-[0_12px_32px_rgba(17,19,24,0.10)] sm:p-5";

export function AssistantChat({ courses }: { courses: LecturerCourse[] }) {
  const toast = useToast();
  const router = useRouter();
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: "welcome",
      role: "assistant",
      text: `Hello. I work only from your own courses: ${courses.map((c) => formatCourseLabel(c)).join("; ")}. Ask me for test scores, today's or this semester's attendance, or a class roster — or ask me to prepare a test, homework or today's attendance session and I will draft it for your approval. Nothing is ever saved without you approving it.`,
    },
  ]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [busyDrafts, setBusyDrafts] = useState<Record<string, boolean>>({});
  const [currentCourseId, setCurrentCourseId] = useState<string>(
    courses.length === 1 ? courses[0].id : "",
  );
  const listRef = useRef<HTMLDivElement>(null);

  const currentCourse = courses.find((c) => c.id === currentCourseId) ?? null;
  const courseById = new Map(courses.map((c) => [c.id, c]));

  function scrollToEnd() {
    requestAnimationFrame(() => {
      listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: "smooth" });
    });
  }

  function latestPendingDraft(): { id: string; answer: DraftAnswer } | null {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const m = messages[i];
      if (
        m.role === "assistant" &&
        m.answer &&
        (m.answer.kind === "draft_assignment" || m.answer.kind === "draft_attendance")
      ) {
        return { id: m.id, answer: m.answer };
      }
    }
    return null;
  }

  async function approveDraft(
    messageId: string,
    answer: DraftAnswer,
    opts: { publishNow?: boolean; thenEdit?: boolean } = {},
  ) {
    if (busyDrafts[messageId]) return;
    setBusyDrafts((prev) => ({ ...prev, [messageId]: true }));
    try {
      const res = await approveAssistantDraftAction(
        answer.kind === "draft_assignment"
          ? { kind: "assignment", publishNow: Boolean(opts.publishNow), draft: answer.draft }
          : { kind: "attendance", draft: answer.draft },
      );
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      if (res.answer.courseId) setCurrentCourseId(res.answer.courseId);
      setMessages((prev) =>
        prev.map((m) => (m.id === messageId ? { ...m, answer: res.answer } : m)),
      );
      toast.success(
        res.answer.kind === "created_attendance"
          ? "Attendance session created."
          : res.answer.kind === "created_assignment" && res.answer.status === "PUBLISHED"
            ? "Published — the student link is ready."
            : "Saved as a draft assignment.",
      );
      scrollToEnd();
      if (opts.thenEdit && res.answer.kind === "created_assignment") {
        router.push(res.answer.editPath);
      }
    } catch {
      toast.error("That approval could not be completed. Please try again.");
    } finally {
      setBusyDrafts((prev) => ({ ...prev, [messageId]: false }));
    }
  }

  async function send(raw?: string) {
    const text = (raw ?? input).trim();
    if (!text || busy) return;
    setInput("");
    setMessages((prev) => [...prev, { id: crypto.randomUUID(), role: "user", text }]);
    scrollToEnd();

    // "Approve" / "Approve and publish" typed in chat acts on the latest
    // pending draft card — the same explicit approval as the buttons.
    const pending = latestPendingDraft();
    if (pending && /^approve( and publish)?$/i.test(text)) {
      await approveDraft(pending.id, pending.answer, {
        publishNow: /publish/i.test(text),
      });
      return;
    }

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
      scrollToEnd();
    } catch {
      toast.error("The assistant could not answer right now. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  function primeInput(prefix: string) {
    setInput(prefix);
    document.getElementById("assistant-input")?.focus();
  }

  async function copyShareLink(path: string) {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}${path}`);
      toast.success("Student link copied.");
    } catch {
      toast.error("Copy failed — long-press the link to copy it.");
    }
  }

  // Data-only tile definitions (no closures): the click handler below
  // dispatches on prefix (prime the composer) vs message (send at once).
  const quickActions = [
    { label: "Create test", hint: "Questions on a topic", icon: FileText, prefix: "Create a test on " },
    { label: "Create homework", hint: "Drafted for approval", icon: BookOpen, prefix: "Create homework on " },
    { label: "Today's attendance", hint: "Pull the register", icon: CalendarCheck, message: "Get me today's attendance" },
    { label: "Semester attendance", hint: "Every session so far", icon: CalendarDays, message: "Get me all of this semester's attendance in this course" },
    { label: "Most absent", hint: "Ranked by sessions missed", icon: ListOrdered, message: "Who missed my class the most?" },
    { label: "Below 70%", hint: "Attendance under 70 percent", icon: CalendarDays, message: "How many people did not attend 70% of the classes?" },
    { label: "Semester report", hint: "Marks plus attendance, downloadable", icon: FileText, message: "Generate the entire semester report for this class" },
    { label: "Class roster", hint: "Enrolled students", icon: Users, message: "Show the class roster" },
  ] as const;

  function renderTableCard(answer: Extract<AssistantAnswer, { kind: "table" }>) {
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

  function renderDraftAssignmentCard(
    messageId: string,
    answer: Extract<AssistantAnswer, { kind: "draft_assignment" }>,
  ) {
    const draft = answer.draft;
    const course = courseById.get(draft.courseId);
    const isHomework = draft.category === "HOMEWORK";
    const draftBusy = Boolean(busyDrafts[messageId]);
    return (
      <div className={paperCardClass}>
        <ApprovalStamp />
        <div className="mb-2 flex items-center gap-2">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-[#ff6b2b] to-[#ff4765] text-white">
            <FileText size={16} aria-hidden="true" />
          </span>
          <p className="text-xs font-black uppercase tracking-[0.12em] text-[#d94b14]">
            Draft {isHomework ? "homework" : "test"}
            {course ? ` · ${course.code}` : ""}
          </p>
        </div>
        <p className="text-base font-bold text-[#111318]">{draft.title}</p>
        <p className="mt-1 text-xs font-semibold text-neutral-500">
          {draft.questions.length} question(s) · {draft.totalMarks} marks · Topic: {draft.topic}
          {course ? ` · ${formatCourseLabel(course)}` : ""}
        </p>
        <p className="mt-3 leading-relaxed text-[#111318]">{answer.text}</p>
        <ol className="mt-3 space-y-2">
          {draft.questions.map((q, i) => (
            <li key={i} className="flex gap-2 rounded-xl bg-[#fffaf7] px-3 py-2">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#111318] text-[11px] font-bold text-white">
                {i + 1}
              </span>
              <div className="min-w-0">
                <p className="text-sm font-medium text-[#111318]">{q.prompt}</p>
                <p className="text-[11px] font-semibold text-neutral-500">
                  {q.questionType.replaceAll("_", " ")} · {q.marks} mark(s)
                </p>
                {q.options.length > 0 ? (
                  <p className="text-[11px] text-neutral-500">
                    Options: {q.options.join(" · ")}
                  </p>
                ) : null}
              </div>
            </li>
          ))}
        </ol>
        {draft.markingInstructions ? (
          <details className="mt-3 rounded-xl border border-black/10 px-3 py-2">
            <summary className="cursor-pointer text-xs font-bold text-[#111318]">
              Marking instructions (draft)
            </summary>
            <p className="mt-2 whitespace-pre-wrap text-xs leading-relaxed text-neutral-600">
              {draft.markingInstructions}
            </p>
          </details>
        ) : null}
        <div className="mt-4 flex flex-wrap gap-2">
          <button
            type="button"
            disabled={draftBusy}
            onClick={() => void approveDraft(messageId, answer, { publishNow: false })}
            className="button-primary"
          >
            <CheckCircle2 size={16} aria-hidden="true" />
            {draftBusy ? "Working…" : "Approve & save draft"}
          </button>
          <button
            type="button"
            disabled={draftBusy}
            onClick={() => void approveDraft(messageId, answer, { publishNow: true })}
            className="button-secondary"
          >
            Approve & publish
          </button>
          <button
            type="button"
            disabled={draftBusy}
            onClick={() => void approveDraft(messageId, answer, { publishNow: false, thenEdit: true })}
            className="button-secondary"
          >
            <Pencil size={14} aria-hidden="true" />
            Edit in wizard
          </button>
        </div>
        <p className="mt-2 text-[11px] text-neutral-500">
          “Edit in wizard” saves this draft first, then opens it in the assignment wizard.
          Publishing stays your deliberate step unless you choose “Approve & publish”.
        </p>
      </div>
    );
  }

  function renderDraftAttendanceCard(
    messageId: string,
    answer: Extract<AssistantAnswer, { kind: "draft_attendance" }>,
  ) {
    const draft = answer.draft;
    const course = courseById.get(draft.courseId);
    const draftBusy = Boolean(busyDrafts[messageId]);
    return (
      <div className={paperCardClass}>
        <ApprovalStamp />
        <div className="mb-2 flex items-center gap-2">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-[#ff6b2b] to-[#ff4765] text-white">
            <CalendarCheck size={16} aria-hidden="true" />
          </span>
          <p className="text-xs font-black uppercase tracking-[0.12em] text-[#d94b14]">
            Attendance session draft{course ? ` · ${course.code}` : ""}
          </p>
        </div>
        <p className="text-base font-bold text-[#111318]">
          {draft.title ?? `Attendance — ${course ? formatCourseLabel(course) : "class session"}`}
        </p>
        <p className="mt-3 leading-relaxed text-[#111318]">{answer.text}</p>
        <dl className="mt-3 grid grid-cols-1 gap-2 text-sm sm:grid-cols-3">
          <div className="rounded-xl bg-[#fffaf7] px-3 py-2">
            <dt className="text-[11px] font-bold uppercase tracking-wide text-neutral-500">Starts</dt>
            <dd className="font-semibold text-[#111318]">{formatDateTime(draft.startsAt)}</dd>
          </div>
          <div className="rounded-xl bg-[#fffaf7] px-3 py-2">
            <dt className="text-[11px] font-bold uppercase tracking-wide text-neutral-500">
              Attendance closes
            </dt>
            <dd className="font-semibold text-[#111318]">{formatDateTime(draft.attendanceClosesAt)}</dd>
          </div>
          <div className="rounded-xl bg-[#fffaf7] px-3 py-2">
            <dt className="text-[11px] font-bold uppercase tracking-wide text-neutral-500">
              Late after
            </dt>
            <dd className="font-semibold text-[#111318]">{draft.lateAfterMinutes} minutes</dd>
          </div>
        </dl>
        <div className="mt-4 flex flex-wrap gap-2">
          <button
            type="button"
            disabled={draftBusy}
            onClick={() => void approveDraft(messageId, answer)}
            className="button-primary"
          >
            <CheckCircle2 size={16} aria-hidden="true" />
            {draftBusy ? "Creating…" : "Approve & create session"}
          </button>
        </div>
      </div>
    );
  }

  function renderCreatedCard(answer: AssistantAnswer) {
    if (answer.kind === "created_assignment") {
      return (
        <div className={paperCardClass}>
          <div className="mb-2 flex items-center gap-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#111318] text-white">
              <CheckCircle2 size={16} aria-hidden="true" />
            </span>
            <span
              className={
                answer.status === "PUBLISHED"
                  ? "rounded-full bg-gradient-to-r from-[#ff6b2b] to-[#ff4765] px-3 py-1 text-[10px] font-black uppercase tracking-[0.14em] text-white"
                  : "rounded-full border border-[#111318] px-3 py-1 text-[10px] font-black uppercase tracking-[0.14em] text-[#111318]"
              }
            >
              {answer.status === "PUBLISHED" ? "Published" : "Saved as draft"}
            </span>
          </div>
          <p className="text-base font-bold text-[#111318]">{answer.title}</p>
          <p className="mt-2 leading-relaxed text-[#111318]">{answer.text}</p>
          {answer.sharePath ? (
            <div className="mt-3 flex flex-col gap-2 sm:flex-row">
              <input
                readOnly
                value={answer.sharePath}
                aria-label="Student link"
                className="min-h-11 flex-1 rounded-xl border border-black/15 bg-[#fffaf7] px-3 text-sm"
                onFocus={(e) => e.target.select()}
              />
              <button
                type="button"
                onClick={() => void copyShareLink(answer.sharePath!)}
                className="button-secondary"
              >
                <Copy size={14} aria-hidden="true" />
                Copy student link
              </button>
            </div>
          ) : null}
          <div className="mt-3 flex flex-wrap gap-2">
            <Link href={answer.editPath} className="button-secondary">
              <Pencil size={14} aria-hidden="true" />
              Open in wizard
            </Link>
          </div>
        </div>
      );
    }
    if (answer.kind === "created_attendance") {
      return (
        <div className={paperCardClass}>
          <div className="mb-2 flex items-center gap-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#111318] text-white">
              <CheckCircle2 size={16} aria-hidden="true" />
            </span>
            <span className="rounded-full bg-gradient-to-r from-[#ff6b2b] to-[#ff4765] px-3 py-1 text-[10px] font-black uppercase tracking-[0.14em] text-white">
              Session created
            </span>
          </div>
          <p className="leading-relaxed text-[#111318]">{answer.text}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Link href={answer.checkInPath} className="button-primary">
              <CalendarCheck size={14} aria-hidden="true" />
              Open check-in page
            </Link>
          </div>
        </div>
      );
    }
    return null;
  }

  function renderAssistantMessage(m: ChatMessage) {
    const answer = m.answer;
    if (!answer) {
      return (
        <div className="w-full max-w-[95%] rounded-2xl rounded-bl-md border border-black/10 bg-[#fffaf7] px-4 py-3 text-sm text-[#111318]">
          <p className="leading-relaxed">{m.text}</p>
        </div>
      );
    }
    switch (answer.kind) {
      case "table":
        return renderTableCard(answer);
      case "draft_assignment":
        return renderDraftAssignmentCard(m.id, answer);
      case "draft_attendance":
        return renderDraftAttendanceCard(m.id, answer);
      case "created_assignment":
      case "created_attendance":
        return renderCreatedCard(answer);
      default:
        return (
          <div className="w-full max-w-[95%] rounded-2xl rounded-bl-md border border-black/10 bg-[#fffaf7] px-4 py-3 text-sm text-[#111318]">
            <p className="leading-relaxed">{answer.text}</p>
          </div>
        );
    }
  }

  return (
    <div className="space-y-4">
      {/* ── Concept A hero: Command Centre ─────────────────────────────── */}
      <section
        className="relative overflow-hidden rounded-3xl bg-[#111318] p-5 text-white shadow-[0_18px_40px_rgba(17,19,24,0.35)] sm:p-6"
        aria-label="Lecturer assistant"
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
                Answers from your courses — and drafts of tests, homework and attendance,
                created only when you approve them.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-end gap-3">
            <div className="min-w-56 flex-1 sm:max-w-xs">
              <p className="mb-1.5 text-[12.5px] font-bold text-white/80">Answering for</p>
              <CustomDropdown
                value={currentCourseId}
                onChange={(val) => setCurrentCourseId(val)}
                options={[
                  { value: "", label: courses.length > 1 ? "Ask me (no course picked)" : "—" },
                  ...courses.map((c) => ({ value: c.id, label: formatCourseLabel(c) })),
                ]}
              />
            </div>
            {currentCourse ? (
              <p
                className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/10 px-3 py-1.5 text-xs font-semibold"
                role="status"
              >
                <span className="h-2 w-2 rounded-full bg-gradient-to-r from-[#ff6b2b] to-[#ff4765]" />
                Context: {formatCourseLabel(currentCourse)}
              </p>
            ) : (
              <p className="inline-flex items-center rounded-full border border-white/15 bg-white/10 px-3 py-1.5 text-xs font-semibold" role="status">
                No course picked — name a course code in your message, or pick one.
              </p>
            )}
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
            {quickActions.map((action) => (
              <button
                key={action.label}
                type="button"
                disabled={busy}
                onClick={() => {
                  if ("prefix" in action) primeInput(action.prefix);
                  else void send(action.message);
                }}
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

      {/* ── Conversation: bubbles for chat, paper cards for work product ── */}
      <section className="panel p-4 sm:p-6" aria-label="Lecturer assistant conversation">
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
          <label className="sr-only" htmlFor="assistant-input">
            Ask about your courses, or ask the assistant to create work
          </label>
          <input
            id="assistant-input"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void send();
            }}
            placeholder="e.g. I want test questions on thermodynamics — or: Get me today's attendance for MEE 403"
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
