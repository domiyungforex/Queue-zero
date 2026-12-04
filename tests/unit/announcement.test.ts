import { describe, expect, it } from "vitest";
import { announcementText, pickVoice, spokenNumber, type VoiceLike } from "@/lib/queue/announcement";

describe("spoken announcements", () => {
  it("spells the ticket number character by character", () => {
    expect(spokenNumber("A042")).toBe("A 0 4 2");
    expect(spokenNumber("B7")).toBe("B 7");
  });
  it("announces the number and the service point", () => {
    expect(announcementText("A042", "Counter 3")).toBe("Number A 0 4 2. Please proceed to Counter 3.");
  });
  it("falls back to a generic destination without a service name", () => {
    expect(announcementText("A042", null)).toBe("Number A 0 4 2. Please proceed to the service area.");
    expect(announcementText("A042", "  ")).toBe("Number A 0 4 2. Please proceed to the service area.");
  });
});

describe("voice selection", () => {
  const voice = (lang: string, extra: Partial<VoiceLike> = {}): VoiceLike => ({ lang, name: lang, ...extra });
  it("prefers a local language over English", () => {
    const voices = [voice("en-US"), voice("en-NG"), voice("yo-NG")];
    expect(pickVoice(voices)?.lang).toBe("yo-NG");
  });
  it("prefers Nigerian English over other English", () => {
    const voices = [voice("en-US"), voice("en-GB"), voice("en-NG")];
    expect(pickVoice(voices)?.lang).toBe("en-NG");
  });
  it("falls back to any English, then the default voice", () => {
    expect(pickVoice([voice("fr-FR"), voice("en-US")])?.lang).toBe("en-US");
    expect(pickVoice([voice("fr-FR"), voice("de-DE", { default: true })])?.lang).toBe("de-DE");
  });
  it("returns null for an empty voice list", () => {
    expect(pickVoice([])).toBeNull();
  });
});
