import "server-only";

/**
 * Phone alerts (SMS) for tickets that carry a phone number.
 *
 * Delivery runs through the Turnmark Gateway: an organisation pairs an
 * Android phone, and the phone polls the server for SMS jobs, sends them
 * through its own SIM and reports the carrier's real result back. The
 * server never sends an SMS itself and never marks one sent; it only
 * queues the alert on the notifications outbox for a paired phone to pick
 * up (see lib/notifications/gateway.ts and lib/notifications/deliver.ts).
 *
 * "Configured" is therefore a per-organisation fact, not an environment
 * one: an organisation is configured exactly when it has a live (paired,
 * non-revoked) gateway device. orgHasLiveGatewayDevice() in gateway.ts is
 * the single source of that truth for the settings page, the queue console
 * banner and the outbox worker.
 */

export const PHONE_ALERT_GATEWAY_NAME = "Turnmark Gateway";

/** Stored ticket phones are already in +234… international form; anything
 *  else is passed through digits-only for the gateway. */
export function toProviderNumber(phone: string): string {
  return phone.replace(/\D/g, "");
}

/** The SMS a visitor receives when their ticket is called. */
export function calledSmsMessage(businessName: string, displayNumber: string, serviceName: string): string {
  return `${businessName}: It is your turn. Your number is ${displayNumber}. Please proceed to ${serviceName} now.`;
}
