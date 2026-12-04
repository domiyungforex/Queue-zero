import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

function ruleBody(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(escaped + "\\s*\\{([^}]*)\\}", "g");
  return [...css.matchAll(pattern)].map((match) => match[1]).join("\n");
}

describe("hero capability bar titles", () => {
  it("gives the titles an explicit ink colour instead of the hero's inherited cream", () => {
    const css = readFileSync(join(process.cwd(), "components", "marketing", "site.module.css"), "utf8");
    // Regression: the dark hero sets color #f4f7f2, which the bar titles used
    // to inherit, rendering cream text on the bar's white background. The
    // sub-labels always had an explicit colour, which is why only they showed.
    expect(ruleBody(css, ".tmCapabilityBar strong")).toContain("color:var(--ink)");
    expect(ruleBody(css, ".tmCapabilityBar small")).toContain("color:var(--muted)");
  });
});

describe("admin primary metric rings", () => {
  const css = readFileSync(join(process.cwd(), "app", "admin", "admin.module.css"), "utf8");

  it("styles every class MetricRing renders", () => {
    for (const selector of [".ringWrap", ".ring", ".ringTrack", ".ringValue", ".ringText"]) {
      expect(ruleBody(css, selector), selector).not.toBe("");
    }
  });

  it("draws the circles as strokes with no fill so they cannot paint as solid discs", () => {
    expect(ruleBody(css, ".ringTrack")).toContain("fill: none");
    expect(ruleBody(css, ".ringValue")).toContain("fill: none");
    expect(ruleBody(css, ".ringTrack")).toContain("stroke:");
    expect(ruleBody(css, ".ringTrack")).toContain("stroke-width:");
    expect(ruleBody(css, ".ringValue")).toContain("stroke-width:");
  });

  it("centres the percentage label over the ring in the ink colour", () => {
    const text = ruleBody(css, ".ringText");
    expect(text).toContain("position: absolute");
    expect(text).toContain("place-items: center");
    expect(text).toContain("color: #111318");
    expect(ruleBody(css, ".ringWrap")).toContain("position: relative");
  });
});
