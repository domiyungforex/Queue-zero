"use client";

import { useEffect, useState } from "react";
import { formatAdminNumber, formatMoneyMinor } from "@/lib/admin/format";

export type CountUpSpec = {
  /** Final value the counter lands on (minor units when kind is "money"). */
  to: number;
  kind: "number" | "money";
  currency?: string;
};

/**
 * Animated stat value. The server render and the first client render both
 * show the final value, so the figure is correct without JavaScript and
 * never flashes an empty state; on mount the value replays from zero
 * unless the user prefers reduced motion.
 */
export function CountUp({ to, kind, currency }: CountUpSpec) {
  const [value, setValue] = useState(to);

  useEffect(() => {
    if (typeof window.matchMedia !== "function" || typeof window.requestAnimationFrame !== "function") return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let raf = 0;
    const duration = 900;
    const start = performance.now();
    const tick = (now: number) => {
      const progress = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - progress, 3);
      setValue(Math.round(to * eased));
      if (progress < 1) raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(raf);
  }, [to]);

  return <>{kind === "money" ? formatMoneyMinor(value, currency ?? "NGN") : formatAdminNumber(value)}</>;
}
