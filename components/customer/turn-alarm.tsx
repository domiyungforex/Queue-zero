"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { BellRing, Volume2 } from "lucide-react";
import type { PublicTicket } from "@/lib/validation/ticket";

/**
 * The free, device-free call alert: when this ticket is called, the
 * customer's own phone rings (Web Audio, generated tone — no file, no
 * gateway, no cost), vibrates (Android) and flashes a full-screen
 * "IT'S YOUR TURN" state until they tap "I'm coming".
 *
 * Honesty rules: browsers only allow sound after a tap, so the alarm is
 * only ever described as ON after the AudioContext is actually running —
 * any first tap on this page arms it, and the button below does it
 * explicitly. iOS Safari cannot vibrate from a web page and only plays
 * sound while the page is open; the copy says exactly that.
 */
export function TurnAlarm({ status, displayNumber, queueName, businessName }: {
  status: PublicTicket["status"];
  displayNumber: string;
  queueName: string;
  businessName: string;
}) {
  const contextRef = useRef<AudioContext | null>(null);
  const previousStatus = useRef(status);
  const [armed, setArmed] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);

  const ensureAudio = useCallback(() => {
    try {
      const Ctor = window.AudioContext;
      if (!Ctor) return;
      if (!contextRef.current) contextRef.current = new Ctor();
      const context = contextRef.current;
      if (context.state === "running") { setArmed(true); return; }
      void context.resume().then(() => setArmed(context.state === "running")).catch(() => setArmed(false));
    } catch { /* No Web Audio in this browser: the flash + vibrate still apply. */ }
  }, []);

  // One natural tap anywhere on the ticket page arms the sound (the join
  // tap happened on the previous page, so the unlock must happen here).
  useEffect(() => {
    // Deferred so the armed state only ever updates from async callbacks
    // and real user gestures, never synchronously during the effect.
    const attempt = setTimeout(ensureAudio, 0);
    const arm = () => ensureAudio();
    document.addEventListener("pointerdown", arm);
    document.addEventListener("keydown", arm);
    return () => {
      clearTimeout(attempt);
      document.removeEventListener("pointerdown", arm);
      document.removeEventListener("keydown", arm);
    };
  }, [ensureAudio]);

  // A fresh call (waiting → serving) always re-rings, even after an
  // earlier acknowledgement.
  useEffect(() => {
    if (status === "serving" && previousStatus.current !== "serving") setAcknowledged(false);
    previousStatus.current = status;
  }, [status]);

  const ringing = status === "serving" && !acknowledged;

  useEffect(() => {
    if (!ringing) return;
    const vibrate = (pattern: number | number[]) => {
      if ("vibrate" in navigator) navigator.vibrate(pattern);
    };
    const cycle = () => {
      vibrate([500, 250, 500, 250, 500]);
      const context = contextRef.current;
      if (armed && context && context.state === "running") ringOnce(context);
    };
    cycle();
    const interval = setInterval(cycle, 2800);
    return () => { clearInterval(interval); vibrate(0); };
  }, [ringing, armed]);

  const acknowledge = () => {
    setAcknowledged(true);
    if ("vibrate" in navigator) navigator.vibrate(0);
  };

  if (status !== "waiting" && status !== "serving") return null;

  return <>
    <section className="turn-alarm-controls" aria-label="Turn alarm">
      <div>
        <BellRing size={21} aria-hidden="true" />
        <div>
          <strong>Your turn alarm is free and built in.</strong>
          {armed
            ? <p role="status">Alarm on — keep this page open. When you are called, this page will ring, vibrate and flash.</p>
            : <p role="status">Sound needs one tap on this page before your phone can ring.</p>}
          <p>On iPhone, web pages cannot vibrate and sound plays only while the page is open: keep this page open — your phone will ring and flash here when you&rsquo;re called.</p>
        </div>
      </div>
      {!armed && <button type="button" className="button-secondary" onClick={ensureAudio}><Volume2 size={17} aria-hidden="true" /> Enable turn alarm</button>}
      {status === "serving" && acknowledged && <p role="status">Alarm stopped — please proceed to {queueName}.</p>}
    </section>
    {ringing && <div className="turn-alarm-overlay" role="alertdialog" aria-modal="false" aria-label="It's your turn">
      <p className="turn-alarm-business">{businessName}</p>
      <h2>IT&rsquo;S YOUR TURN</h2>
      <p className="turn-alarm-number">{displayNumber}</p>
      <p className="turn-alarm-where">Please go to {queueName} now.</p>
      {!armed && <button type="button" className="button-secondary" onClick={ensureAudio}><Volume2 size={17} aria-hidden="true" /> Turn sound on</button>}
      <button type="button" className="turn-alarm-ack" onClick={acknowledge}>I&rsquo;m coming</button>
    </div>}
  </>;
}

/** One ringtone-style burst: three bright beeps, generated — no audio file. */
function ringOnce(context: AudioContext) {
  const start = context.currentTime;
  for (let i = 0; i < 3; i++) {
    const osc = context.createOscillator();
    const gain = context.createGain();
    osc.type = "sine";
    osc.frequency.value = 1046;
    const at = start + i * 0.32;
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(0.22, at + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.22);
    osc.connect(gain);
    gain.connect(context.destination);
    osc.start(at);
    osc.stop(at + 0.25);
  }
}
