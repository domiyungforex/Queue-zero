/** Presentation helpers for the platform admin panel (pure, shared). */

export function formatAdminDate(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatAdminNumber(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  return value.toLocaleString("en-GB");
}

/**
 * Percentage of part out of whole, rounded to a whole number. Renders a dash
 * when either side is missing or the whole is zero, so a rate is never
 * invented from an empty denominator.
 */
export function formatAdminPercent(part: number | null | undefined, whole: number | null | undefined): string {
  if (part === null || part === undefined || whole === null || whole === undefined || whole <= 0) return "—";
  return `${Math.round((part / whole) * 100)}%`;
}

/** Format a date-only value (yyyy-mm-dd or a timestamp) as "Mon 2 Dec 2026". */
export function formatAdminDay(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value.length === 10 ? `${value}T12:00:00Z` : value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

/**
 * Format a minor-unit money amount (kobo/cents) in its currency. NGN renders
 * with the naira sign; other currencies render as "CODE amount". Amounts are
 * stored as integers in *_minor columns across the billing tables.
 */
export function formatMoneyMinor(
  amountMinor: number | null | undefined,
  currency: string | null | undefined,
): string {
  if (amountMinor === null || amountMinor === undefined || !Number.isFinite(amountMinor)) return "—";
  const major = amountMinor / 100;
  const formatted = major.toLocaleString("en-GB", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const code = (currency ?? "NGN").toUpperCase();
  return code === "NGN" ? `₦${formatted}` : `${code} ${formatted}`;
}

/** Strip LIKE wildcards and trim a user search term; "" when nothing usable remains. */
export function sanitizeSearchTerm(value: string | null | undefined): string {
  if (!value) return "";
  return value.replace(/[%_\\]/g, "").trim().slice(0, 120);
}

/** Parse a 1-based page parameter; anything unusable becomes page 1. */
export function parsePageParam(value: string | null | undefined): number {
  const parsed = Number.parseInt(typeof value === "string" ? value : "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
}

/** Total pages for a paged list; always at least 1. */
export function totalPagesFor(total: number, pageSize: number): number {
  if (pageSize <= 0) return 1;
  return Math.max(1, Math.ceil(Math.max(0, total) / pageSize));
}

/**
 * Build a page href that preserves the active filters: pass the current
 * search params (without `page`) and the target page.
 */
export function pageHref(basePath: string, params: Record<string, string>, page: number): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value) search.set(key, value);
  }
  if (page > 1) search.set("page", String(page));
  const query = search.toString();
  return query ? `${basePath}?${query}` : basePath;
}

/** Render any database cell value as short plain text for read-only views. */
export function formatCellValue(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number") return String(value);
  if (typeof value === "string") {
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)) return formatAdminDate(value);
    return value.length > 140 ? `${value.slice(0, 140)}…` : value;
  }
  const json = JSON.stringify(value);
  return json.length > 140 ? `${json.slice(0, 140)}…` : json;
}
