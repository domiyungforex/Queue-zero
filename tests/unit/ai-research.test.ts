import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  decodeResearchResultUrl,
  extractReadableText,
  gatherResearchSources,
  parseDuckDuckGoResults,
  type ResearchProvider,
} from "@/lib/ai/research";

const DDG_FIXTURE = `
<html><body>
  <div class="result results_links results_links_deep web-result">
    <h2 class="result__title">
      <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fphotosynthesis-basics&amp;rut=abc123">Photosynthesis Basics</a>
    </h2>
    <a class="result__snippet" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fphotosynthesis-basics">Photosynthesis is how plants convert <b>sunlight</b> into energy.</a>
  </div>
  <div class="result results_links results_links_deep web-result">
    <h2 class="result__title">
      <a rel="nofollow" class="result__a" href="https://science.example.org/chlorophyll">Chlorophyll &amp; Light</a>
    </h2>
    <a class="result__snippet" href="https://science.example.org/chlorophyll">Chlorophyll absorbs light most strongly in the blue portion of the spectrum.</a>
  </div>
</body></html>`;

describe("parseDuckDuckGoResults — fixture parsing, no network", () => {
  it("extracts titles, unwraps redirect URLs and pairs snippets", () => {
    const results = parseDuckDuckGoResults(DDG_FIXTURE);
    expect(results).toHaveLength(2);
    expect(results[0]).toEqual({
      title: "Photosynthesis Basics",
      url: "https://example.com/photosynthesis-basics",
      snippet: "Photosynthesis is how plants convert sunlight into energy.",
    });
    expect(results[1].title).toBe("Chlorophyll & Light");
    expect(results[1].url).toBe("https://science.example.org/chlorophyll");
  });

  it("returns an empty list for unparseable HTML", () => {
    expect(parseDuckDuckGoResults("<html><body>No results</body></html>")).toEqual([]);
    expect(parseDuckDuckGoResults("")).toEqual([]);
  });
});

describe("decodeResearchResultUrl", () => {
  it("unwraps the uddg redirect parameter", () => {
    expect(
      decodeResearchResultUrl("//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa%3Fx%3D1&rut=z"),
    ).toBe("https://example.com/a?x=1");
  });

  it("passes direct URLs through unchanged", () => {
    expect(decodeResearchResultUrl("https://example.com/page")).toBe("https://example.com/page");
  });
});

describe("extractReadableText", () => {
  it("drops scripts, styles and tags and decodes entities", () => {
    const html = `<html><head><style>.a{color:red}</style><script>var secret = 1;</script></head>
      <body><h1>Cell &amp; Energy</h1><p>The mitochondria is the <b>powerhouse</b> of the cell.</p></body></html>`;
    const text = extractReadableText(html);
    expect(text).toContain("Cell & Energy");
    expect(text).toContain("powerhouse");
    expect(text).not.toContain("secret");
    expect(text).not.toContain("color:red");
    expect(text).not.toContain("<");
  });
});

function stubProvider(partial: Partial<ResearchProvider>): ResearchProvider {
  return {
    search: async () => [],
    fetchPageText: async () => "",
    ...partial,
  };
}

describe("gatherResearchSources — fallback behaviour", () => {
  it("returns ok:false when the provider finds nothing", async () => {
    const outcome = await gatherResearchSources("photosynthesis", stubProvider({}));
    expect(outcome).toEqual({ ok: false, sources: [] });
  });

  it("returns ok:false when the provider throws", async () => {
    const outcome = await gatherResearchSources(
      "photosynthesis",
      stubProvider({
        search: async () => {
          throw new Error("network down");
        },
      }),
    );
    expect(outcome.ok).toBe(false);
    expect(outcome.sources).toEqual([]);
  });

  it("returns ok:false for a blank topic without calling the provider", async () => {
    const search = vi.fn(async () => []);
    const outcome = await gatherResearchSources("   ", stubProvider({ search }));
    expect(outcome.ok).toBe(false);
    expect(search).not.toHaveBeenCalled();
  });

  it("grounds sources in fetched page text", async () => {
    const outcome = await gatherResearchSources(
      "photosynthesis",
      stubProvider({
        search: async () => [
          { title: "Photosynthesis Basics", url: "https://example.com/p", snippet: "Snippet text." },
        ],
        fetchPageText: async () => "Full page text about photosynthesis and chlorophyll.",
      }),
    );
    expect(outcome.ok).toBe(true);
    expect(outcome.sources).toHaveLength(1);
    expect(outcome.sources[0].excerpt).toContain("Full page text");
  });

  it("falls back to the search snippet when the page fetch fails", async () => {
    const outcome = await gatherResearchSources(
      "photosynthesis",
      stubProvider({
        search: async () => [
          { title: "Photosynthesis Basics", url: "https://example.com/p", snippet: "Snippet text." },
        ],
        fetchPageText: async () => {
          throw new Error("403");
        },
      }),
    );
    expect(outcome.ok).toBe(true);
    expect(outcome.sources[0].excerpt).toBe("Snippet text.");
  });

  it("returns ok:false when neither page text nor snippets have content", async () => {
    const outcome = await gatherResearchSources(
      "photosynthesis",
      stubProvider({
        search: async () => [{ title: "Empty", url: "https://example.com/e", snippet: "" }],
        fetchPageText: async () => "",
      }),
    );
    expect(outcome.ok).toBe(false);
  });
});
