// The outbox sync engine.
//
// Sends each pending check-in in capture order: upload the selfie first
// (its storage path is written back to the entry before the record call,
// so a crash between the two steps never uploads twice), then submit the
// record with the entry's device-generated ID as the server idempotency
// request ID and the entry's capture time as the judged moment.
//
// Result classification is deliberate:
// - ok, or DUPLICATE (the register already holds this student, so the
//   attendance exists): the entry is SENT.
// - UNAVAILABLE or RATE_LIMITED: the server could not judge right now.
//   The entry stays PENDING and the run stops, so a whole class
//   reconnecting at once backs off instead of hammering.
// - Anything else is a decision the server made about this check-in
//   (outside the window, not registered, name mismatch, invalid): the
//   entry is REJECTED and keeps the server's reason, visible to the
//   student in their outbox history. It is never deleted silently.
// A transport throw means the network itself failed: the entry stays
// PENDING and the run stops.

import type { OutboxEntry, OutboxStore } from "./outbox";

export type UploadOutcome =
  | { ok: true; path: string }
  | { ok: false; terminal: boolean; error: string };

export type RecordOutcome = {
  ok: boolean;
  status: string;
  message: string;
  recorded_at?: string | null;
  location_status?: string | null;
  needs_review?: boolean | null;
};

export interface OutboxTransport {
  uploadPhoto(entry: OutboxEntry): Promise<UploadOutcome>;
  record(entry: OutboxEntry, photoPath: string | null): Promise<RecordOutcome>;
}

export type SyncSummary = {
  sent: number;
  rejected: number;
  pending: number;
};

const RETRY_LATER_STATUSES = new Set(["UNAVAILABLE", "RATE_LIMITED"]);

export async function syncOutbox(
  store: OutboxStore,
  transport: OutboxTransport,
  options: { now?: () => string } = {},
): Promise<SyncSummary> {
  const now = options.now ?? (() => new Date().toISOString());
  const pending = (await store.all())
    .filter((entry) => entry.status === "PENDING")
    .sort((a, b) => a.checkInCapturedAt.localeCompare(b.checkInCapturedAt));

  let sent = 0;
  let rejected = 0;

  for (const entry of pending) {
    entry.attempts += 1;
    entry.updatedAt = now();
    await store.put(entry);

    if (entry.photoDataUrl && !entry.photoPath) {
      let upload: UploadOutcome;
      try {
        upload = await transport.uploadPhoto(entry);
      } catch {
        break; // The network itself failed. Everything waits for the next run.
      }
      if (!upload.ok) {
        if (upload.terminal) {
          entry.status = "REJECTED";
          entry.resultStatus = "PHOTO_REJECTED";
          entry.resultMessage = upload.error;
          entry.lastPhotoError = null;
          entry.photoDataUrl = null;
          entry.updatedAt = now();
          await store.put(entry);
          rejected += 1;
          continue;
        }
        // The server answered but could not take the photo right now
        // (limit, storage): the entry stays pending and keeps retrying,
        // and the reason is kept on the entry so the student can be told.
        entry.lastPhotoError = upload.error;
        entry.updatedAt = now();
        await store.put(entry);
        break;
      }
      entry.lastPhotoError = null;
      entry.photoPath = upload.path;
      entry.updatedAt = now();
      await store.put(entry); // Persist the path BEFORE the record call.
    }

    let result: RecordOutcome;
    try {
      result = await transport.record(entry, entry.photoPath);
    } catch {
      break; // The response may or may not have landed; the request ID makes the retry safe.
    }

    if (result.ok || result.status === "DUPLICATE") {
      entry.status = "SENT";
      entry.resultStatus = result.status;
      entry.resultMessage = result.message;
      entry.lastPhotoError = null;
      entry.resultLocationStatus = result.location_status ?? null;
      entry.resultNeedsReview = result.needs_review ?? null;
      entry.recordedAt = result.recorded_at ?? null;
      entry.photoDataUrl = null;
      entry.updatedAt = now();
      await store.put(entry);
      sent += 1;
      continue;
    }

    if (RETRY_LATER_STATUSES.has(result.status)) {
      entry.updatedAt = now();
      await store.put(entry);
      break;
    }

    entry.status = "REJECTED";
    entry.resultStatus = result.status;
    entry.resultMessage = result.message;
    entry.lastPhotoError = null;
    entry.photoDataUrl = null;
    entry.updatedAt = now();
    await store.put(entry);
    rejected += 1;
  }

  const remaining = (await store.all()).filter((entry) => entry.status === "PENDING").length;
  return { sent, rejected, pending: remaining };
}
