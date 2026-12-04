"use client";

import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, Clock3, RefreshCw, ShieldAlert, X } from "lucide-react";
import type { OutboxEntry } from "@/lib/school-student/outbox";
import {
  attendanceOutbox,
  OUTBOX_CHANGED_EVENT,
  runAttendanceSync,
} from "@/lib/school-student/outbox-client";
import styles from "./attendance-scan.module.css";

function formatTime(iso: string): string {
  try {
    return new Intl.DateTimeFormat(undefined, {
      hour: "2-digit",
      minute: "2-digit",
      dateStyle: "medium",
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

/**
 * The student's outbox, shown under the attendance card: how many check-ins
 * are waiting to send, and the final state of the ones already resolved.
 * A rejected check-in stays here with the server's reason until the student
 * dismisses it, so nothing ever disappears silently.
 */
export function OutboxPanel() {
  const [entries, setEntries] = useState<OutboxEntry[]>([]);
  const [syncing, setSyncing] = useState(false);

  const load = useCallback(async () => {
    try {
      const all = await attendanceOutbox().all();
      setEntries(
        all.sort((a, b) => b.checkInCapturedAt.localeCompare(a.checkInCapturedAt)),
      );
    } catch {
      setEntries([]);
    }
  }, []);

  useEffect(() => {
    // Deferred to avoid setState-in-effect, the same pattern the scan flow uses.
    const id = setTimeout(() => {
      void load();
    }, 0);
    const refresh = () => {
      void load();
    };
    window.addEventListener(OUTBOX_CHANGED_EVENT, refresh);
    window.addEventListener("online", refresh);
    return () => {
      clearTimeout(id);
      window.removeEventListener(OUTBOX_CHANGED_EVENT, refresh);
      window.removeEventListener("online", refresh);
    };
  }, [load]);

  const pendingCount = entries.filter((entry) => entry.status === "PENDING").length;

  const trySendNow = async () => {
    setSyncing(true);
    try {
      await runAttendanceSync();
    } finally {
      setSyncing(false);
      void load();
    }
  };

  const dismiss = async (id: string) => {
    try {
      await attendanceOutbox().remove(id);
    } catch {}
    void load();
  };

  if (entries.length === 0) return null;

  return (
    <section className={styles.outboxPanel} aria-label="Attendance outbox">
      <div className={styles.outboxHeader}>
        <h2>Your attendance outbox</h2>
        {pendingCount > 0 ? (
          <button type="button" className={styles.outboxSendButton} disabled={syncing} onClick={trySendNow}>
            <RefreshCw size={14} /> {syncing ? "Sending…" : "Send now"}
          </button>
        ) : null}
      </div>
      {pendingCount > 0 ? (
        <p className={styles.outboxNote}>
          {pendingCount} {pendingCount === 1 ? "attendance is" : "attendances are"} waiting to send.
          They send automatically when network returns. If this phone is closed first, reopen
          Turnmark when you have network and they will send then.
        </p>
      ) : null}
      <ul className={styles.outboxList}>
        {entries.map((entry) => (
          <li key={entry.id} className={styles.outboxItem}>
            <div className={styles.outboxItemMain}>
              <strong>
                {entry.courseCode} · {entry.matricNumber}
              </strong>
              <span>Captured {formatTime(entry.checkInCapturedAt)}</span>
              {entry.status === "REJECTED" && entry.resultMessage ? (
                <span className={styles.outboxReason}>{entry.resultMessage}</span>
              ) : null}
              {entry.status === "SENT" && entry.recordedAt ? (
                <span>Recorded {formatTime(entry.recordedAt)}</span>
              ) : null}
            </div>
            <div className={styles.outboxItemSide}>
              {entry.status === "PENDING" ? (
                <span className={styles.outboxChipPending}>
                  <Clock3 size={13} /> Waiting to send
                </span>
              ) : entry.status === "SENT" ? (
                <span className={styles.outboxChipSent}>
                  <CheckCircle2 size={13} /> {entry.resultStatus === "DUPLICATE" ? "Already recorded" : "Sent"}
                </span>
              ) : (
                <span className={styles.outboxChipRejected}>
                  <ShieldAlert size={13} /> Not accepted
                </span>
              )}
              {entry.status !== "PENDING" ? (
                <button
                  type="button"
                  className={styles.outboxDismiss}
                  aria-label={`Dismiss the ${entry.courseCode} entry`}
                  onClick={() => dismiss(entry.id)}
                >
                  <X size={14} />
                </button>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
