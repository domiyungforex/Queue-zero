"use client";

// Browser wiring for the attendance outbox: the shared store, the real
// transports (the existing photo upload route and the record server
// action), and a single-flight sync runner used by the page triggers and
// the scan flow. Client-only module: it is imported by client components.

import { recordAttendance } from "./actions";
import { createBrowserOutboxStore, type OutboxEntry, type OutboxStore } from "./outbox";
import { syncOutbox, type RecordOutcome, type UploadOutcome } from "./outbox-sync";

export const OUTBOX_CHANGED_EVENT = "turnmark:outbox-changed";

let sharedStore: OutboxStore | null = null;

export function attendanceOutbox(): OutboxStore {
  sharedStore ??= createBrowserOutboxStore();
  return sharedStore;
}

export function notifyOutboxChanged() {
  try {
    window.dispatchEvent(new Event(OUTBOX_CHANGED_EVENT));
  } catch {
    // No window (tests, prerender): nothing to notify.
  }
}

async function uploadPhotoTransport(entry: OutboxEntry): Promise<UploadOutcome> {
  let response: Response;
  try {
    response = await fetch(`/api/school/classes/${entry.sessionId}/photo`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token: entry.token,
        nonce: entry.nonce,
        photo: entry.photoDataUrl,
        capturedAt: entry.checkInCapturedAt,
      }),
    });
  } catch {
    return { ok: false, terminal: false, error: "Network error while uploading photograph." };
  }
  const json = (await response.json().catch(() => ({}))) as { path?: string; url?: string; error?: string };
  if (!response.ok) {
    const terminal = response.status === 410 || response.status === 401 || response.status === 403;
    return { ok: false, terminal, error: json.error || "Photograph upload failed. Please retry." };
  }
  if (json.path && !json.path.startsWith("data:") && !json.path.includes("..")) {
    return { ok: true, path: json.path };
  }
  if (json.url && !json.url.startsWith("data:")) {
    return { ok: true, path: json.url };
  }
  return { ok: false, terminal: false, error: "Photograph storage did not return a valid reference. Please retry." };
}

async function recordTransport(entry: OutboxEntry, photoPath: string | null): Promise<RecordOutcome> {
  const result = await recordAttendance({
    token: entry.token,
    requestId: entry.id,
    fullName: entry.fullName,
    matricNumber: entry.matricNumber,
    photo: photoPath,
    latitude: entry.latitude,
    longitude: entry.longitude,
    accuracy: entry.accuracy,
    capturedAt: entry.locationCapturedAt,
    checkInCapturedAt: entry.checkInCapturedAt,
  });
  return {
    ok: result.ok,
    status: result.status,
    message: result.message,
    recorded_at: result.recorded_at ?? null,
    location_status: result.location_status ?? null,
    needs_review: result.needs_review ?? null,
  };
}

let running = false;

/**
 * Drains the outbox once. Safe to call from every trigger (page open,
 * back online, periodic retry, right after a capture): concurrent calls
 * collapse into the run already in flight.
 */
export async function runAttendanceSync(): Promise<void> {
  if (running) return;
  running = true;
  try {
    const summary = await syncOutbox(attendanceOutbox(), {
      uploadPhoto: uploadPhotoTransport,
      record: recordTransport,
    });
    if (summary.sent > 0 || summary.rejected > 0) notifyOutboxChanged();
  } catch {
    // A failed run leaves every entry exactly as stored. The next trigger retries.
  } finally {
    running = false;
  }
}
