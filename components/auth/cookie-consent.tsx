"use client";

import Link from "next/link";
import { useState, useSyncExternalStore } from "react";
import styles from "./cookie-consent.module.css";

const STORAGE_KEY = "turnmark-cookie-consent";

function subscribe(callback: () => void) {
  window.addEventListener("storage", callback);
  return () => window.removeEventListener("storage", callback);
}

function getSnapshot(): string {
  try {
    return window.localStorage.getItem(STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

function getServerSnapshot(): string {
  return "server";
}

/** Cookie acceptance bar for the auth pages. The choice is remembered on
 * this device; nothing is stored before the visitor chooses. */
export function CookieConsent() {
  const stored = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const [dismissed, setDismissed] = useState(false);

  function choose(value: "accepted" | "declined") {
    try {
      window.localStorage.setItem(STORAGE_KEY, value);
    } catch {
      // Storage unavailable; the bar simply hides for this visit.
    }
    setDismissed(true);
  }

  if (dismissed || stored === "accepted" || stored === "declined" || stored === "server") return null;

  return (
    <div className={styles.bar} role="region" aria-label="Cookie consent">
      <p>
        We use cookies to keep you signed in and to understand how Turnmark is used. Read our{" "}
        <Link href="/privacy">Cookie Policy</Link>.
      </p>
      <div className={styles.actions}>
        <button type="button" className={styles.decline} onClick={() => choose("declined")}>
          Decline
        </button>
        <button type="button" className={styles.accept} onClick={() => choose("accepted")}>
          Accept cookies
        </button>
      </div>
    </div>
  );
}
