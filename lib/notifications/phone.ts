import "server-only";

/**
 * Phone alerts (SMS + flash call) for tickets that carry a phone number.
 *
 * Provider-agnostic: delivery code depends on PhoneAlertProvider only.
 * Termii is the one concrete implementation. Configuration comes from
 * environment variables only — TERMII_API_KEY and TERMII_SENDER_ID are
 * required; TERMII_BASE_URL is optional because Termii issues
 * account-specific base URLs (default https://api.ng.termii.com).
 */

export type PhoneAlertOutcome = { reference: string | null };

export interface PhoneAlertProvider {
  sendSms(to: string, message: string): Promise<PhoneAlertOutcome>;
  /** Ring the phone as an alert. No message is spoken unless the provider's
   *  call product reads the ticket's digits after an answer — see Termii note. */
  sendFlashCall(to: string, code: string): Promise<PhoneAlertOutcome>;
}

export type PhoneAlertConfig = { apiKey: string; senderId: string; baseUrl: string };

export function phoneAlertConfig(env: NodeJS.ProcessEnv = process.env): PhoneAlertConfig | null {
  const apiKey = env.TERMII_API_KEY?.trim();
  const senderId = env.TERMII_SENDER_ID?.trim();
  if (!apiKey || !senderId) return null;
  const baseUrl = (env.TERMII_BASE_URL?.trim() || "https://api.ng.termii.com").replace(/\/+$/, "");
  return { apiKey, senderId, baseUrl };
}

export function isPhoneAlertsConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return phoneAlertConfig(env) !== null;
}

/** Termii wants international digits without the leading '+'. Stored ticket
 *  phones are already in +234… form; anything else is passed through digits-only. */
export function toProviderNumber(phone: string): string {
  return phone.replace(/\D/g, "");
}

export class PhoneAlertError extends Error {
  readonly safeMessage: string;
  constructor(safeMessage: string) {
    super(safeMessage);
    this.safeMessage = safeMessage;
  }
}

/** Staff-safe wording for a provider failure: the real reason, without raw
 *  provider payloads, keys or stack detail. */
export function describeProviderFailure(status: number | null, providerMessage: string | null): string {
  const message = (providerMessage ?? "").toLowerCase();
  if (status === 401 || status === 403 || message.includes("api key") || message.includes("unauthorized"))
    return "the messaging account key was rejected by the provider";
  if (message.includes("balance") || message.includes("insufficient") || message.includes("credit"))
    return "the messaging account is out of credit";
  if (message.includes("sender"))
    return "the messaging sender ID is not approved on the account";
  if (message.includes("dnd") || message.includes("do not disturb"))
    return "the number is on Do Not Disturb and the account route cannot reach it";
  if (status === 400 || message.includes("invalid") || message.includes("phone"))
    return "the phone number could not be reached";
  if (status !== null && status >= 500)
    return "the messaging provider is having problems right now";
  if (status === null)
    return "the messaging provider could not be reached";
  return "the messaging provider refused the request";
}

type TermiiResponse = { message_id?: string; message?: string; pinId?: string; code?: string };

export class TermiiProvider implements PhoneAlertProvider {
  constructor(private readonly config: PhoneAlertConfig) {}

  private async post(path: string, body: Record<string, unknown>): Promise<TermiiResponse> {
    let response: Response;
    try {
      response = await fetch(`${this.config.baseUrl}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new PhoneAlertError(describeProviderFailure(null, null));
    }
    const payload = (await response.json().catch(() => null)) as TermiiResponse | null;
    if (!response.ok || payload?.code === "error") {
      throw new PhoneAlertError(describeProviderFailure(response.status, payload?.message ?? null));
    }
    return payload ?? {};
  }

  async sendSms(to: string, message: string): Promise<PhoneAlertOutcome> {
    // 'dnd' is Termii's transactional route: it reaches numbers on Do Not
    // Disturb and is not subject to the generic route's night restrictions.
    const payload = await this.post("/api/sms/send", {
      api_key: this.config.apiKey,
      to: toProviderNumber(to),
      from: this.config.senderId,
      sms: message,
      type: "plain",
      channel: "dnd",
    });
    return { reference: payload.message_id ?? null };
  }

  /**
   * Termii has no pre-answer "flash" endpoint. The closest mechanism is its
   * Voice Call API (POST /api/sms/otp/call): the phone rings, and only if the
   * visitor answers does it read the numeric code aloud. We send the ticket's
   * number digits as that code. Termii bills this as a voice call — it is NOT
   * a free missed call — and the ring ends at the carrier's no-answer timeout
   * when unanswered; the API offers no forced early disconnect.
   */
  async sendFlashCall(to: string, code: string): Promise<PhoneAlertOutcome> {
    const digits = code.replace(/\D/g, "").slice(-8);
    const payload = await this.post("/api/sms/otp/call", {
      api_key: this.config.apiKey,
      phone_number: toProviderNumber(to),
      // Termii requires a 4–8 digit code; keep it a string so leading zeros
      // survive and the digit count is preserved.
      code: digits.padStart(4, "0"),
    });
    return { reference: payload.pinId ?? null };
  }
}

export function createPhoneAlertProvider(env: NodeJS.ProcessEnv = process.env): PhoneAlertProvider | null {
  const config = phoneAlertConfig(env);
  return config ? new TermiiProvider(config) : null;
}

/** The SMS a visitor receives when their ticket is called. */
export function calledSmsMessage(businessName: string, displayNumber: string, serviceName: string): string {
  return `${businessName}: It is your turn. Your number is ${displayNumber}. Please proceed to ${serviceName} now.`;
}
