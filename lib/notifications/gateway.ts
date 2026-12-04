import "server-only";
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { createJoinSupabaseClient } from "@/lib/db/join-server";

type ServiceDb = ReturnType<typeof createJoinSupabaseClient>;

/**
 * Turnmark Gateway: the server side of the paired-phone SMS channel.
 *
 * An organisation pairs an Android phone running the Gateway app. The phone
 * polls for SMS jobs (rows of the notifications outbox), sends them through
 * its own SIM and reports the carrier's real result back. This module owns
 * credential generation, device authentication and the inbound signature
 * check. The transactional work (pairing exchange, job leasing, result
 * recording, inbound storage) lives in security-definer RPCs; see
 * supabase/migrations/20261207000000_turnmark_gateway.sql.
 *
 * Credential handling: the device token is stored only as a SHA-256 hash.
 * The signing secret is stored server-side (HMAC verification needs it) and
 * is returned exactly once, by the pairing exchange.
 */

export type GatewayDevice = {
  id: string;
  business_id: string;
  name: string;
};

export type GatewayCredentials = {
  deviceId: string;
  deviceToken: string;
  signingSecret: string;
};

const PAIRING_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no 0/O/1/I

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

/** A fresh 8 character pairing code, ungrouped (the dashboard groups it). */
export function generatePairingCode(): string {
  let code = "";
  for (let i = 0; i < 8; i++) code += PAIRING_ALPHABET[randomInt(PAIRING_ALPHABET.length)];
  return code;
}

/** Codes are hashed after normalising what a human might type: the stored
 *  hash never depends on grouping dashes, spaces or letter case. */
export function normalizePairingCode(code: string): string {
  return code.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
}

export function hashPairingCode(code: string): string {
  return sha256Hex(normalizePairingCode(code));
}

export function generateGatewayCredentials(): GatewayCredentials {
  return {
    deviceId: `gwd_${randomBytes(16).toString("base64url")}`,
    deviceToken: `tgw_dev_${randomBytes(32).toString("base64url")}`,
    signingSecret: `tgw_sig_${randomBytes(32).toString("base64url")}`,
  };
}

/** Resolve the device behind a Bearer token. Unknown or revoked devices
 *  resolve to null, which every gateway route turns into a 401. */
export async function resolveGatewayDevice(
  db: ServiceDb,
  authorization: string | null,
): Promise<GatewayDevice | null> {
  if (!authorization?.startsWith("Bearer ")) return null;
  const token = authorization.slice("Bearer ".length).trim();
  if (!token) return null;
  const { data } = await db
    .from("gateway_devices")
    .select("id,business_id,name,revoked_at")
    .eq("token_hash", sha256Hex(token))
    .maybeSingle();
  if (!data || data.revoked_at) return null;
  return { id: data.id, business_id: data.business_id, name: data.name };
}

/** Best-effort presence stamp so the dashboard can show a phone as active. */
export async function touchGatewayDevice(db: ServiceDb, deviceId: string): Promise<void> {
  await db.from("gateway_devices").update({ last_seen_at: new Date().toISOString() }).eq("id", deviceId);
}

export type InboundSignature = { t: number; v1: string };

/** Parse `t=<unixSeconds>,v1=<hex>`; anything malformed is not a signature. */
export function parseInboundSignature(header: string | null): InboundSignature | null {
  if (!header) return null;
  const match = /^t=(\d{1,12}),v1=([0-9a-f]{64})$/.exec(header.trim());
  if (!match) return null;
  return { t: Number(match[1]), v1: match[2] };
}

/**
 * Verify an inbound signature per the gateway contract: the timestamp must
 * be within 300 seconds, and v1 must equal HMAC-SHA256 over
 * "<t>.<raw body>" keyed with a live device's signing secret (the secret
 * string's own UTF-8 bytes, exactly as the phone computes it). The phone
 * does not name its device in the inbound body, so each live device's
 * secret is tried in turn and the first constant-time match owns the
 * message. Returns the owning device, or null when nothing verifies.
 */
export async function verifyInboundSignature(
  db: ServiceDb,
  header: string | null,
  rawBody: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<GatewayDevice | null> {
  const signature = parseInboundSignature(header);
  if (!signature) return null;
  if (Math.abs(nowSeconds - signature.t) > 300) return null;
  const { data: devices } = await db
    .from("gateway_devices")
    .select("id,business_id,name,signing_secret")
    .is("revoked_at", null)
    .order("created_at", { ascending: true })
    .limit(500);
  if (!devices?.length) return null;
  const presented = Buffer.from(signature.v1, "hex");
  for (const device of devices) {
    const expected = createHmac("sha256", device.signing_secret)
      .update(`${signature.t}.${rawBody}`, "utf8")
      .digest();
    if (expected.length === presented.length && timingSafeEqual(expected, presented)) {
      return { id: device.id, business_id: device.business_id, name: device.name };
    }
  }
  return null;
}

/** True when the organisation has at least one paired, non-revoked phone.
 *  This is the truthful per-organisation "phone alerts configured" state
 *  used by the settings page and the queue console banner. */
export async function orgHasLiveGatewayDevice(db: ServiceDb, businessId: string): Promise<boolean> {
  const { data } = await db
    .from("gateway_devices")
    .select("id")
    .eq("business_id", businessId)
    .is("revoked_at", null)
    .limit(1);
  return Boolean(data?.length);
}

/** Stored ticket phones are already in +234… form; normalise anything else
 *  to E.164 by prefixing the country digits with +. */
export function toE164Number(phone: string): string {
  const trimmed = phone.trim();
  if (trimmed.startsWith("+")) return `+${trimmed.slice(1).replace(/\D/g, "")}`;
  return `+${trimmed.replace(/\D/g, "")}`;
}
