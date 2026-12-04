"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { BellRing, Smartphone, Volume2 } from "lucide-react";
import type { PublicTicket } from "@/lib/validation/ticket";

/**
 * Two free call alerts that need no gateway and cost nothing:
 * 1. The in-page alarm. When this ticket is called, the customer's own
 *    phone rings (Web Audio, generated tone, no file), vibrates (Android)
 *    and flashes a full-screen "IT'S YOUR TURN" state until they tap
 *    "I'm coming". Browsers only allow sound after a tap, so the alarm is
 *    only ever described as ON after the AudioContext is actually
 *    running. iOS Safari cannot vibrate from a web page and only plays
 *    sound while the page is open; the copy says exactly that.
 * 2. Away alerts (Web Push). The customer can subscribe this ticket to a
 *    browser push subscription, so the call reaches them even after they
 *    leave the page or open another app. On iPhone this only exists for a
 *    Home Screen installed web app, so iOS browsers that are not running
 *    standalone get Add to Home Screen guidance instead of a button. When
 *    push is unsupported or not configured, nothing extra renders and the
 *    in-page alarm stands alone.
 */
export function TurnAlarm({ status, displayNumber, queueName, businessName, token }: {
  status: PublicTicket["status"];
  displayNumber: string;
  queueName: string;
  businessName: string;
  token?: string;
}) {
  const contextRef = useRef<AudioContext | null>(null);
  const previousStatus = useRef(status);
  const [armed, setArmed] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [away, setAway] = useState<"hidden" | "install" | "off" | "on">("hidden");
  const [awayBusy, setAwayBusy] = useState(false);
  const [awayMessage, setAwayMessage] = useState("");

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

  // Work out whether away alerts can be offered, and whether this browser
  // already holds a subscription for the ticket.
  useEffect(() => {
    if (!token || !process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY) return;
    if (isIosDevice() && !isStandalone()) {
      // Deferred like the audio arming above: state only ever updates
      // from async callbacks, never synchronously during the effect.
      const timer = setTimeout(() => setAway("install"), 0);
      return () => clearTimeout(timer);
    }
    if (!pushSupported()) return;
    let cancelled = false;
    void (async () => {
      try {
        const registration = await navigator.serviceWorker.ready;
        const existing = await registration.pushManager.getSubscription();
        if (!cancelled) setAway(existing && Notification.permission === "granted" ? "on" : "off");
      } catch { if (!cancelled) setAway("off"); }
    })();
    return () => { cancelled = true; };
  }, [token]);

  const enableAway = async () => {
    if (!token) return;
    setAwayBusy(true);
    setAwayMessage("");
    try {
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        setAwayMessage("Notifications are off for this browser. You can turn them on in your browser or phone settings. The alarm on this page still works while the page is open.");
        return;
      }
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.getSubscription()
        ?? await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ?? "") });
      const value = subscription.toJSON();
      if (!value.endpoint || !value.keys?.p256dh || !value.keys?.auth) throw new Error("Incomplete subscription");
      const response = await fetch("/api/notifications/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, endpoint: value.endpoint, keys: value.keys }),
      });
      if (!response.ok) throw new Error("Subscribe failed");
      setAway("on");
    } catch {
      setAwayMessage("Could not turn on away alerts. Please try again. The alarm on this page still works while the page is open.");
    } finally { setAwayBusy(false); }
  };

  const disableAway = async () => {
    if (!token) return;
    setAwayBusy(true);
    setAwayMessage("");
    try {
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.getSubscription();
      if (subscription) {
        await fetch("/api/notifications/subscribe", {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token, endpoint: subscription.endpoint }),
        }).catch(() => undefined);
        await subscription.unsubscribe();
      }
      setAway("off");
    } catch {
      setAwayMessage("Could not turn off away alerts. Please try again.");
    } finally { setAwayBusy(false); }
  };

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

  const awayOn = away === "on";

  return <>
    <section className="turn-alarm-controls" aria-label="Turn alarm">
      <div>
        <BellRing size={21} aria-hidden="true" />
        <div>
          <strong>Your turn alarm is free and built in.</strong>
          {armed
            ? <p role="status">{awayOn
              ? "Alarm on. This page will ring, vibrate and flash when you are called, and away alerts can reach you after you leave."
              : "Alarm on. Keep this page open and it will ring, vibrate and flash when you are called."}</p>
            : <p role="status">Sound needs one tap on this page before your phone can ring.</p>}
          <p>On iPhone, web pages cannot vibrate, and the alarm on this page only sounds while the page is open.</p>
        </div>
      </div>
      {!armed && <button type="button" className="button-secondary" onClick={ensureAudio}><Volume2 size={17} aria-hidden="true" /> Enable turn alarm</button>}
      {status === "serving" && acknowledged && <p role="status">Alarm stopped. Please proceed to {queueName}.</p>}
      {away !== "hidden" && <div className="turn-alarm-away">
        <div>
          <Smartphone size={21} aria-hidden="true" />
          <div>
            <strong>Away alerts</strong>
            {away === "install" && <p>On iPhone, away alerts need TuRnMaRk on your Home Screen. Tap the Share button, then tap Add to Home Screen. Open TuRnMaRk from your Home Screen and turn on away alerts there.</p>}
            {away === "on" && <p role="status">Away alerts on. You can leave this page and use other apps. We will send a notification when your turn comes.</p>}
            {away === "off" && <p>Get a notification when your turn comes, even if you leave this page or open another app.</p>}
            {awayMessage && <p role="status">{awayMessage}</p>}
          </div>
        </div>
        {away === "off" && <button type="button" className="button-secondary" disabled={awayBusy} onClick={() => void enableAway()}>{awayBusy ? "Turning on..." : "Alert me even if I leave this page"}</button>}
        {away === "on" && <button type="button" className="button-secondary" disabled={awayBusy} onClick={() => void disableAway()}>{awayBusy ? "Turning off..." : "Turn off away alerts"}</button>}
      </div>}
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

function pushSupported() {
  return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

function isIosDevice() {
  return /iPhone|iPad|iPod/.test(navigator.userAgent)
    || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

function isStandalone() {
  return window.matchMedia("(display-mode: standalone)").matches
    || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

function urlBase64ToUint8Array(value: string) {
  const padding = "=".repeat((4 - (value.length % 4)) % 4);
  const base64 = (value + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

/** One ringtone-style burst: three bright beeps, generated. No audio file. */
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
