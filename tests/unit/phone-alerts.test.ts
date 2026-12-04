import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import {
  TermiiProvider, createPhoneAlertProvider, describeProviderFailure,
  isPhoneAlertsConfigured, phoneAlertConfig, toProviderNumber, calledSmsMessage,
} from "@/lib/notifications/phone";

const config = { apiKey: "test-key", senderId: "TuRnMaRk", baseUrl: "https://api.ng.termii.com" };

afterEach(() => { vi.unstubAllGlobals(); });

describe("configuration", () => {
  it("requires both the API key and a sender ID", () => {
    expect(phoneAlertConfig({ TERMII_API_KEY: "k" } as unknown as NodeJS.ProcessEnv)).toBeNull();
    expect(phoneAlertConfig({ TERMII_SENDER_ID: "s" } as unknown as NodeJS.ProcessEnv)).toBeNull();
    expect(isPhoneAlertsConfigured({ TERMII_API_KEY: "k", TERMII_SENDER_ID: "s" } as unknown as NodeJS.ProcessEnv)).toBe(true);
    expect(createPhoneAlertProvider({} as unknown as NodeJS.ProcessEnv)).toBeNull();
  });
  it("uses the account base URL when provided, trimming trailing slashes", () => {
    expect(phoneAlertConfig({ TERMII_API_KEY: "k", TERMII_SENDER_ID: "s", TERMII_BASE_URL: "https://v3.api.termii.com/" } as unknown as NodeJS.ProcessEnv)?.baseUrl).toBe("https://v3.api.termii.com");
  });
  it("converts stored +234 numbers to provider digits", () => {
    expect(toProviderNumber("+2348012345678")).toBe("2348012345678");
  });
});

describe("Termii SMS", () => {
  it("posts the transactional SMS payload and returns the provider reference", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ message_id: "msg-1", message: "Successfully sent" }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetch);
    const provider = new TermiiProvider(config);
    await expect(provider.sendSms("+2348012345678", "It is your turn")).resolves.toEqual({ reference: "msg-1" });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.ng.termii.com/api/sms/send");
    expect(JSON.parse(String(init.body))).toEqual({
      api_key: "test-key", to: "2348012345678", from: "TuRnMaRk",
      sms: "It is your turn", type: "plain", channel: "dnd",
    });
  });
  it("surfaces an out-of-credit failure in staff-safe words", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ message: "Insufficient balance" }), { status: 400, headers: { "Content-Type": "application/json" } })));
    const provider = new TermiiProvider(config);
    await expect(provider.sendSms("+2348012345678", "x")).rejects.toThrow("the messaging account is out of credit");
  });
  it("surfaces a rejected key without leaking it", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ message: "Invalid API key" }), { status: 401, headers: { "Content-Type": "application/json" } })));
    const provider = new TermiiProvider(config);
    const error = await provider.sendSms("+2348012345678", "x").catch((e: unknown) => e);
    expect(String(error)).toContain("key was rejected");
    expect(String(error)).not.toContain("test-key");
  });
});

describe("Termii flash call", () => {
  it("places the voice call with the ticket digits as the code", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ pinId: "pin-1" }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetch);
    const provider = new TermiiProvider(config);
    await expect(provider.sendFlashCall("+2348012345678", "42")).resolves.toEqual({ reference: "pin-1" });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.ng.termii.com/api/sms/otp/call");
    expect(JSON.parse(String(init.body))).toEqual({ api_key: "test-key", phone_number: "2348012345678", code: "0042" });
  });
});

describe("failure wording and message copy", () => {
  it("maps common failures to plain reasons", () => {
    expect(describeProviderFailure(503, null)).toContain("provider is having problems");
    expect(describeProviderFailure(null, null)).toContain("could not be reached");
    expect(describeProviderFailure(400, "Sender ID not approved")).toContain("sender ID is not approved");
    expect(describeProviderFailure(400, "Number is on DND")).toContain("Do Not Disturb");
  });
  it("builds the called SMS with business, number and destination", () => {
    expect(calledSmsMessage("Wema Bank — Ifo", "A042", "Account Enquiries"))
      .toBe("Wema Bank — Ifo: It is your turn. Your number is A042. Please proceed to Account Enquiries now.");
  });
});
