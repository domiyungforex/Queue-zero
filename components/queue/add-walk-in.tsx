"use client";
import { useRef, useState } from "react";
import { UserPlus, X } from "lucide-react";
import { addWalkInTicket } from "@/app/dashboard/queues/[queueId]/walk-in-actions";
import type { WalkInTicket } from "@/lib/validation/walk-in";
import { WalkInSlip } from "./walk-in-slip";

/**
 * Assisted door: staff add a visitor who has no smartphone. One tap adds a
 * real ticket to the same queue; the slip view gives them their number on
 * paper, exactly as staff hand-write it today — now tracked and called in
 * order. The requestId is retained across ambiguous failures so a retry can
 * never add the same visitor twice.
 */
export function AddWalkIn({ queueId, queueStatus, onAdded }: {
  queueId: string;
  queueStatus: "open" | "paused" | "closed";
  onAdded: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [assisted, setAssisted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [slip, setSlip] = useState<WalkInTicket | null>(null);
  const requestId = useRef<string | null>(null);

  function resetForm() {
    setName(""); setPhone(""); setAssisted(false); setError("");
    requestId.current = null;
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true); setError("");
    requestId.current ??= crypto.randomUUID();
    try {
      const result = await addWalkInTicket({
        queueId,
        requestId: requestId.current,
        customerName: name.trim() ? name.trim() : undefined,
        phone: phone.trim() ? phone.trim() : undefined,
        assistancePriority: assisted,
      });
      if (result.ok) {
        setSlip(result.ticket);
        onAdded();
      } else {
        // Keep the requestId only when the server asks for a safe retry; a
        // definite refusal means the next attempt is a new walk-in.
        if (result.code !== "retry") requestId.current = null;
        setError(result.message);
      }
    } catch {
      setError("We couldn’t confirm the walk-in was added. Submit again to safely check or finish it.");
    } finally { setBusy(false); }
  }

  if (slip) {
    return <div className="walk-in-overlay">
      <WalkInSlip ticket={slip} onAddAnother={() => { setSlip(null); resetForm(); }} onDone={() => { setSlip(null); resetForm(); setOpen(false); }} />
    </div>;
  }

  if (!open) {
    return <button type="button" className="button-primary walk-in-open" disabled={queueStatus !== "open"} title={queueStatus !== "open" ? "Open the queue before adding a walk-in" : undefined} onClick={() => setOpen(true)}>
      <UserPlus size={17} /> Add walk-in
    </button>;
  }

  return <div className="walk-in-overlay">
    <form aria-labelledby="walk-in-title" className="walk-in-card" onSubmit={(event) => void submit(event)}>
      <button type="button" className="close-dialog" aria-label="Close add walk-in" onClick={() => { setOpen(false); resetForm(); }}><X /></button>
      <h2 id="walk-in-title">Add a walk-in</h2>
      <p>For a visitor without a smartphone. They join the same queue, in the same order, and get their number on paper.</p>
      {error && <p role="alert" className="notice warning">{error}</p>}
      <label className="walk-in-field">First name <span>(optional — blank means number only)</span>
        <input value={name} onChange={(event) => setName(event.target.value)} maxLength={80} autoComplete="off" placeholder="e.g. Mama Ngozi" />
      </label>
      <label className="walk-in-field">Phone number <span>(optional — for an SMS or flash call when called)</span>
        <input value={phone} onChange={(event) => setPhone(event.target.value)} maxLength={32} inputMode="tel" autoComplete="off" placeholder="+2348012345678" />
      </label>
      <label className="walk-in-check">
        <input type="checkbox" checked={assisted} onChange={(event) => setAssisted(event.target.checked)} />
        <span>Needs extra time or assistance <small>Only your team sees this marker.</small></span>
      </label>
      <div className="button-row">
        <button type="button" className="button-secondary" onClick={() => { setOpen(false); resetForm(); }}>Cancel</button>
        <button type="submit" className="button-primary" disabled={busy}>{busy ? "Adding…" : "Add to queue"}</button>
      </div>
    </form>
  </div>;
}
