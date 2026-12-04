import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import {
  PHONE_ALERT_GATEWAY_NAME, createPhoneAlertProvider, describeProviderFailure,
  isPhoneAlertsConfigured, toProviderNumber, calledSmsMessage,
} from "@/lib/notifications/phone";

describe("Turnmark Gateway slot", () => {
  it("names the future provider as Turnmark's own gateway", () => {
    expect(PHONE_ALERT_GATEWAY_NAME).toBe("Turnmark Gateway");
  });
  it("is never configured today, whatever env vars are set", () => {
    expect(isPhoneAlertsConfigured({} as NodeJS.ProcessEnv)).toBe(false);
    expect(isPhoneAlertsConfigured({ SOME_LEGACY_SMS_API_KEY: "k", SOME_SMS_SENDER_ID: "s" } as unknown as NodeJS.ProcessEnv)).toBe(false);
    expect(createPhoneAlertProvider({} as NodeJS.ProcessEnv)).toBeNull();
    expect(createPhoneAlertProvider({ SOME_LEGACY_SMS_API_KEY: "k" } as unknown as NodeJS.ProcessEnv)).toBeNull();
  });
  it("converts stored +234 numbers to gateway digits", () => {
    expect(toProviderNumber("+2348012345678")).toBe("2348012345678");
  });
});

describe("message copy", () => {
  it("tells the customer their number and where to go", () => {
    expect(calledSmsMessage("Wema Bank", "A042", "Counter 3")).toBe(
      "Wema Bank: It is your turn. Your number is A042. Please proceed to Counter 3 now.",
    );
  });
});

describe("failure wording", () => {
  it("maps gateway failures to staff-safe reasons", () => {
    expect(describeProviderFailure(401, "Invalid API key")).toContain("key was rejected");
    expect(describeProviderFailure(400, "Insufficient balance")).toContain("out of credit");
    expect(describeProviderFailure(400, "Sender ID not approved")).toContain("sender ID is not approved");
    expect(describeProviderFailure(400, "Number on DND")).toContain("Do Not Disturb");
    expect(describeProviderFailure(400, "Invalid phone number")).toContain("could not be reached");
    expect(describeProviderFailure(503, null)).toContain("having problems");
    expect(describeProviderFailure(null, null)).toContain("could not be reached");
  });
});
