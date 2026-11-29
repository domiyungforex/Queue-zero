import "server-only";

/**
 * Web research for lecturer question generation.
 *
 * A small provider interface gathers a handful of public web sources for a
 * topic so generated questions can be grounded in real material instead of
 * the model's memory alone. The default provider is keyless (DuckDuckGo's
 * public HTML endpoint + direct page fetches). Everything is defensive:
 * any failure — network, timeout, unparseable HTML — resolves to an empty
 * result and the caller falls back to topic-only generation and tells the
 * lecturer. Only a few public pages are fetched per request; there is no
 * paywall bypass and nothing is cached beyond the request.
 */

export interface ResearchSource {
  title: string;
  url: string;
  /** Readable text pulled from the page (or the search snippet as fallback). */
  excerpt: string;
}

export interface ResearchSearchResult {
  title: string;
  url: string;
  snippet: string;
}

export interface ResearchProvider {
  search(topic: string, limit: number): Promise<ResearchSearchResult[]>;
  fetchPageText(url: string): Promise<string>;
}

const SEARCH_TIMEOUT_MS = 6_000;
const PAGE_TIMEOUT_MS = 6_000;
const MAX_SEARCH_RESULTS = 6;
const MAX_SOURCES = 3;
const MAX_EXCERPT_CHARS = 1_500;

const BROWSER_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
  Accept: "text/html,application/xhtml+xml",
};

function decodeHtmlEntities(text: string): string {
  return text
    .replaceAll("&amp;", "&")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&apos;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&nbsp;", " ")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)));
}

function stripTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * DuckDuckGo result links are redirect wrappers
 * (//duckduckgo.com/l/?uddg=<encoded target>&rut=…). Unwrap to the real
 * URL; pass direct URLs through unchanged.
 */
export function decodeResearchResultUrl(href: string): string {
  const raw = href.startsWith("//") ? `https:${href}` : href;
  try {
    const parsed = new URL(raw);
    const target = parsed.searchParams.get("uddg");
    if (target) return target;
    return parsed.toString();
  } catch {
    return raw;
  }
}

/**
 * Parse DuckDuckGo HTML search results (html.duckduckgo.com markup:
 * anchors with class "result__a" and snippets with class
 * "result__snippet"). Pure and fixture-friendly: no network involved.
 */
export function parseDuckDuckGoResults(html: string): ResearchSearchResult[] {
  const results: ResearchSearchResult[] = [];
  const anchorPattern =
    /<a[^>]+class="[^"]*result__a[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
  const snippetPattern =
    /<a[^>]+class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>/g;
  const snippets: string[] = [];
  let snippetMatch: RegExpExecArray | null;
  while ((snippetMatch = snippetPattern.exec(html)) !== null) {
    snippets.push(stripTags(snippetMatch[1]));
  }

  let match: RegExpExecArray | null;
  let index = 0;
  while ((match = anchorPattern.exec(html)) !== null) {
    const url = decodeResearchResultUrl(decodeHtmlEntities(match[1]));
    const title = stripTags(match[2]);
    if (title && /^https?:\/\//i.test(url) && !url.includes("duckduckgo.com")) {
      results.push({ title, url, snippet: snippets[index] ?? "" });
    }
    index += 1;
  }
  return results;
}

/**
 * Reduce a fetched HTML page to readable text: drop script/style/nav
 * chrome, strip tags, collapse whitespace. Deliberately simple — the text
 * only needs to ground question generation, not render the page.
 */
export function extractReadableText(html: string): string {
  const withoutChrome = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<svg[\s\S]*?<\/svg>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ");
  return stripTags(withoutChrome);
}

async function fetchText(url: string, timeoutMs: number): Promise<string> {
  const res = await fetch(url, {
    headers: BROWSER_HEADERS,
    signal: AbortSignal.timeout(timeoutMs),
    redirect: "follow",
  });
  if (!res.ok) throw new Error(`Research fetch failed with ${res.status}`);
  return await res.text();
}

/** Keyless default provider: DuckDuckGo HTML search + direct page fetch. */
export const duckDuckGoResearchProvider: ResearchProvider = {
  async search(topic: string, limit: number): Promise<ResearchSearchResult[]> {
    const query = encodeURIComponent(topic);
    const html = await fetchText(
      `https://html.duckduckgo.com/html/?q=${query}`,
      SEARCH_TIMEOUT_MS,
    );
    return parseDuckDuckGoResults(html).slice(0, Math.max(1, limit));
  },
  async fetchPageText(url: string): Promise<string> {
    const html = await fetchText(url, PAGE_TIMEOUT_MS);
    return extractReadableText(html);
  },
};

export interface ResearchOutcome {
  ok: boolean;
  sources: ResearchSource[];
}

/**
 * Gather up to MAX_SOURCES grounded sources for a topic. Never throws:
 * a provider failure or an empty result set returns { ok: false } so the
 * caller can fall back honestly.
 */
export async function gatherResearchSources(
  topic: string,
  provider: ResearchProvider = duckDuckGoResearchProvider,
): Promise<ResearchOutcome> {
  const cleaned = topic.trim();
  if (!cleaned) return { ok: false, sources: [] };
  try {
    const results = await provider.search(cleaned, MAX_SEARCH_RESULTS);
    const usable = results.filter((r) => r.title && /^https?:\/\//i.test(r.url));
    if (usable.length === 0) return { ok: false, sources: [] };

    const top = usable.slice(0, MAX_SOURCES);
    const sources = await Promise.all(
      top.map(async (result): Promise<ResearchSource> => {
        let pageText = "";
        try {
          pageText = await provider.fetchPageText(result.url);
        } catch {
          pageText = "";
        }
        const excerpt = (pageText || result.snippet).slice(0, MAX_EXCERPT_CHARS).trim();
        return { title: result.title, url: result.url, excerpt };
      }),
    );
    const withContent = sources.filter((s) => s.excerpt.length > 0);
    if (withContent.length === 0) return { ok: false, sources: [] };
    return { ok: true, sources: withContent };
  } catch {
    return { ok: false, sources: [] };
  }
}
