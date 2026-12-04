"use client";
import { useEffect, useRef, useState } from "react";
import { Volume2, VolumeX } from "lucide-react";
import { announcementText, pickVoice } from "@/lib/queue/announcement";

/**
 * Voice door for the waiting-room display: when a new ticket is called, the
 * number is spoken aloud as well as shown. Browsers block audio before a
 * user gesture, so a staff member enables sound once with the button; the
 * choice is remembered on this display. Muting stops future announcements
 * without disabling the display.
 */
export function DisplayAnnouncer({ nowServing, serviceName }: { nowServing: string | null; serviceName: string | null }) {
  const [enabled, setEnabled] = useState(false);
  const [muted, setMuted] = useState(false);
  const lastAnnounced = useRef<string | null>(null);

  useEffect(() => {
    let on = false;
    try { on = localStorage.getItem("turnmark-display-sound") === "on"; }
    catch { /* Storage may be unavailable; the button still works for this session. */ }
    if (on) queueMicrotask(() => setEnabled(true));
  }, []);

  useEffect(() => {
    if (!enabled || muted || !nowServing) return;
    if (lastAnnounced.current === nowServing) return;
    lastAnnounced.current = nowServing;
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    const speak = () => {
      const utterance = new SpeechSynthesisUtterance(announcementText(nowServing, serviceName));
      const voice = pickVoice(window.speechSynthesis.getVoices());
      if (voice) { utterance.voice = voice; utterance.lang = voice.lang; }
      utterance.rate = 0.92;
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(utterance);
    };
    if (window.speechSynthesis.getVoices().length) speak();
    else {
      window.speechSynthesis.addEventListener("voiceschanged", speak, { once: true });
      return () => window.speechSynthesis.removeEventListener("voiceschanged", speak);
    }
  }, [enabled, muted, nowServing, serviceName]);

  function enableSound() {
    setEnabled(true);
    try { localStorage.setItem("turnmark-display-sound", "on"); } catch { /* Session-only is fine. */ }
    // Speak the current number once so staff can confirm the room can hear it.
    lastAnnounced.current = null;
  }

  if (!enabled) {
    return <button type="button" className="display-sound-button" onClick={enableSound}>
      <Volume2 size={18} aria-hidden="true" /> Enable sound announcements
    </button>;
  }
  return <button type="button" className="display-sound-button" aria-pressed={muted} onClick={() => setMuted((value) => !value)}>
    {muted ? <VolumeX size={18} aria-hidden="true" /> : <Volume2 size={18} aria-hidden="true" />}
    {muted ? "Sound announcements muted" : "Sound announcements on"}
  </button>;
}
