/**
 * Spoken announcements for the public waiting-room display.
 * Pure helpers so voice choice and wording are testable without a browser.
 */

/** "A042" is clearer spoken as separate characters: "A 0 4 2". */
export function spokenNumber(displayNumber: string): string {
  return displayNumber.trim().split("").join(" ");
}

export function announcementText(displayNumber: string, serviceName: string | null | undefined): string {
  const destination = serviceName?.trim() ? serviceName.trim() : "the service area";
  return `Number ${spokenNumber(displayNumber)}. Please proceed to ${destination}.`;
}

export type VoiceLike = { lang: string; name: string; default?: boolean };

/**
 * Prefer a local voice so numbers are announced the way the room speaks:
 * Yoruba, Hausa or Igbo first, then Nigerian English, then any English,
 * then the browser default. Returns null when no voice list is available.
 */
export function pickVoice<T extends VoiceLike>(voices: readonly T[]): T | null {
  if (!voices.length) return null;
  const byLang = (prefix: string) => voices.find((v) => v.lang.toLowerCase().replace("_", "-").startsWith(prefix));
  return (
    byLang("yo") ?? byLang("ha") ?? byLang("ig") ??
    byLang("en-ng") ?? byLang("en") ??
    voices.find((v) => v.default) ?? voices[0]
  );
}
