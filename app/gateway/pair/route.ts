import { NextResponse } from "next/server";
import { z } from "zod";
import { readLimitedBody, RequestBodyTooLarge } from "@/lib/security/request-body";
import { createJoinSupabaseClient } from "@/lib/db/join-server";
import { generateGatewayCredentials, hashPairingCode, sha256Hex } from "@/lib/notifications/gateway";

const pairSchema = z.object({
  pairingCode: z.string().min(1).max(32),
  deviceName: z.string().trim().min(1).max(120),
  model: z.string().trim().max(120).optional(),
}).strict();

function error(status: number, message: string) {
  return NextResponse.json({ error: message }, { status });
}

/**
 * POST /gateway/pair — exchange a dashboard pairing code for permanent
 * device credentials. The plaintext token and signing secret are returned
 * once, in this response only; the server stores the token as a hash and
 * the secret server-side. Status codes follow the gateway contract:
 * 404 unknown code, 410 expired code, 409 code already used.
 */
export async function POST(request: Request) {
  let raw: string;
  try {
    raw = await readLimitedBody(request, 4096);
  } catch (caught) {
    if (caught instanceof RequestBodyTooLarge) return error(400, "Request too large");
    throw caught;
  }
  let body: z.infer<typeof pairSchema>;
  try {
    body = pairSchema.parse(JSON.parse(raw));
  } catch {
    return error(400, "Malformed request body");
  }
  const credentials = generateGatewayCredentials();
  const db = createJoinSupabaseClient();
  const { data: outcome, error: rpcError } = await db.rpc("gateway_exchange_pairing_code", {
    p_code_hash: hashPairingCode(body.pairingCode),
    p_device_id: credentials.deviceId,
    p_device_name: body.deviceName,
    p_model: body.model ?? null,
    p_token_hash: sha256Hex(credentials.deviceToken),
    p_signing_secret: credentials.signingSecret,
  });
  if (rpcError) return error(500, "Pairing failed on the server");
  switch (outcome) {
    case "ok":
      return NextResponse.json({
        deviceId: credentials.deviceId,
        deviceToken: credentials.deviceToken,
        signingSecret: credentials.signingSecret,
      }, { status: 201 });
    case "not_found":
      return error(404, "Unknown pairing code");
    case "used":
      return error(409, "Pairing code already used");
    case "expired":
      return error(410, "Pairing code expired");
    default:
      return error(500, "Pairing failed on the server");
  }
}
