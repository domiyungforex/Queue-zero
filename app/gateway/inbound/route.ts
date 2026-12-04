import { NextResponse } from "next/server";
import { z } from "zod";
import { readLimitedBody, RequestBodyTooLarge } from "@/lib/security/request-body";
import { createJoinSupabaseClient } from "@/lib/db/join-server";
import { verifyInboundSignature } from "@/lib/notifications/gateway";

const inboundSchema = z.object({
  sender: z.string().min(1).max(32),
  message: z.string().min(1).max(4096),
  receivedAt: z.iso.datetime(),
  idempotencyKey: z.string().min(1).max(255),
}).strict();

function error(status: number, message: string) {
  return NextResponse.json({ error: message }, { status });
}

/**
 * POST /gateway/inbound — a paired phone forwards a customer reply. The
 * HMAC signature is verified over the raw body before the body is parsed,
 * exactly as the gateway contract requires; a bad signature, a stale
 * timestamp or a secret matching no live device is a 401 with no state
 * change. A repeated idempotency key is a 200 with no second record, so
 * phone-side retries are safe.
 */
export async function POST(request: Request) {
  let raw: string;
  try {
    raw = await readLimitedBody(request, 16384);
  } catch (caught) {
    if (caught instanceof RequestBodyTooLarge) return error(400, "Request too large");
    throw caught;
  }
  const db = createJoinSupabaseClient();
  const device = await verifyInboundSignature(db, request.headers.get("x-turnmark-signature"), raw);
  if (!device) return error(401, "Invalid signature");
  let body: z.infer<typeof inboundSchema>;
  try {
    body = inboundSchema.parse(JSON.parse(raw));
  } catch {
    return error(400, "Malformed request body");
  }
  const { error: rpcError } = await db.rpc("gateway_record_inbound", {
    p_device_id: device.id,
    p_sender: body.sender,
    p_message: body.message,
    p_received_at: new Date(body.receivedAt).toISOString(),
    p_idempotency_key: body.idempotencyKey,
  });
  if (rpcError) return error(500, "Could not store the message on the server");
  return NextResponse.json({ ok: true });
}
