import "server-only";

/**
 * Phone alerts (SMS) for tickets that carry a phone number.
 *
 * Delivery code depends on the PhoneAlertProvider interface only. The one
 * future implementation is Turnmark's own gateway — it is not connected
 * yet, so no provider exists today: createPhoneAlertProvider() returns
 * null, isPhoneAlertsConfigured() is false, and the outbox worker records
 * every phone alert honestly as skipped ("not configured") instead of
 * pretending to send. When the gateway connects, it plugs in here and
 * nowhere else changes.
 */

export const PHONE_ALERT_GATEWAY_NAME = "Turnmark Gateway";

export type PhoneAlertOutcome = { reference: string | null };

export interface PhoneAlertProvider {
  sendSms(to: string, message: string): Promise<PhoneAlertOutcome>;
}

export function isPhoneAlertsConfigured(_env: NodeJS.ProcessEnv = process.env): boolean {
  void _env;
  // The Turnmark Gateway is not connected yet, so phone alerts are never
  // configured on any deployment today.
  return false;
}

export function createPhoneAlertProvider(_env: NodeJS.ProcessEnv = process.env): PhoneAlertProvider | null {
  void _env;
  return null;
}

/** Stored ticket phones are already in +234… international form; anything
 *  else is passed through digits-only for the gateway. */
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

/** Staff-safe wording for a gateway failure: the real reason, without raw
 *  provider payloads, keys or stack detail. Used by the outbox worker when
 *  the gateway reports a failed send. */
export function describeProviderFailure(status: number | null, providerMessage: string | null): string {
  const message = (providerMessage ?? "").toLowerCase();
  if (status === 401 || status === 403 || message.includes("api key") || message.includes("unauthorized"))
    return "the messaging account key was rejected by the gateway";
  if (message.includes("balance") || message.includes("insufficient") || message.includes("credit"))
    return "the messaging account is out of credit";
  if (message.includes("sender"))
    return "the messaging sender ID is not approved on the account";
  if (message.includes("dnd") || message.includes("do not disturb"))
    return "the number is on Do Not Disturb and the account route cannot reach it";
  if (status === 400 || message.includes("invalid") || message.includes("phone"))
    return "the phone number could not be reached";
  if (status !== null && status >= 500)
    return "the messaging gateway is having problems right now";
  if (status === null)
    return "the messaging gateway could not be reached";
  return "the messaging gateway refused the request";
}

/** The SMS a visitor receives when their ticket is called. */
export function calledSmsMessage(businessName: string, displayNumber: string, serviceName: string): string {
  return `${businessName}: It is your turn. Your number is ${displayNumber}. Please proceed to ${serviceName} now.`;
}
