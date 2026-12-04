import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { PHONE_ALERT_GATEWAY_NAME, toProviderNumber, calledSmsMessage } from "@/lib/notifications/phone";

describe("Turnmark Gateway naming", () => {
  it("names the SMS channel as Turnmark's own gateway", () => {
    expect(PHONE_ALERT_GATEWAY_NAME).toBe("Turnmark Gateway");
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
  it("contains no em or en dashes", () => {
    expect(calledSmsMessage("Wema Bank", "A042", "Counter 3")).not.toMatch(/[—–]/);
  });
});
