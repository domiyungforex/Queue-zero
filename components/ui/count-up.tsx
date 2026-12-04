"use client";

import { useEffect, useState } from "react";

const formatter = new Intl.NumberFormat("en");

/**
 * Animated stat value, shared by the workspace dashboards. The server render
 * and the first client render both show the final value, so the figure is
 * correct without JavaScript and never flashes an empty state; on mount the
 * value replays from zero unless the user prefers reduced motion. Mirrors
 * the platform admin counter in app/admin/count-up.tsx.
 */
export function CountUp({ value, duration = 900 }: { value: number; duration?: number }) {
  const [display, setDisplay] = useState(value);

  useEffect(() => {
    if (typeof window.matchMedia !== "function" || typeof window.requestAnimationFrame !== "function") return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let raf = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const progress = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - progress, 3);
      setDisplay(Math.round(value * eased));
      if (progress < 1) raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(raf);
  }, [value, duration]);

  return <>{formatter.format(display)}</>;
}
