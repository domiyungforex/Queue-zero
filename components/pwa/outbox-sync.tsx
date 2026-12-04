"use client";
import { useEffect } from "react";
import { runAttendanceSync } from "@/lib/school-student/outbox-client";

/**
 * Keeps the attendance outbox draining: once when any Turnmark page opens,
 * again the moment the browser comes back online, and periodically while
 * the page stays open. iPhone and Safari have no background sync, so a
 * pending check-in sends on the next open, which is exactly this trigger.
 */
export function AttendanceOutboxSync() {
  useEffect(() => {
    void runAttendanceSync();
    const onOnline = () => {
      void runAttendanceSync();
    };
    window.addEventListener("online", onOnline);
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void runAttendanceSync();
    }, 60_000);
    return () => {
      window.removeEventListener("online", onOnline);
      window.clearInterval(timer);
    };
  }, []);
  return null;
}
