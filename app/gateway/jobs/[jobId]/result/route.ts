import { NextResponse } from "next/server";
import { z } from "zod";
import { readLimitedBody, RequestBodyTooLarge } from "@/lib/security/request-body";
import { createJoinSupabaseClient } from "@/lib/db/join-server";
import { resolveGatewayDevice } from "@/lib/notifications/gateway";

const resultSchema = z.object({
  status: z.enum(["sent", "failed"]),
  error: z.string().trim().min(1).max(1000).optional(),
}).strict();

function error(status: number, message: string) {
  return NextResponse.json({ error: message }, { status });
}

/**
 * POST /gateway/jobs/{jobId}/result — the device holding a job reports the
 * carrier's real outcome. "sent" is recorded only from this report, never
 * assumed. A job this device does not hold is a 403, an unknown job a 404,
 * and repeating a result for a finished job is a 200 (idempotent).
 *
 * The contract asks for the phone's error text on failure. The app omits
 * the field when it has no text, so a missing error is accepted rather
 * than rejected: rejecting it would leave the job leased until expiry and
 * the phone would send the customer a duplicate SMS on the next poll.
 */
export async function POST(request: Request, { params }: { params: Promise<{ jobId: string }> }) {
  const db = createJoinSupabaseClient();
  const device = await resolveGatewayDevice(db, request.headers.get("authorization"));
  if (!device) return error(401, "Invalid device credentials");
  const { jobId } = await params;
  if (!z.uuid().safeParse(jobId).success) return error(404, "Unknown job");
  let raw: string;
  try {
    raw = await readLimitedBody(request, 4096);
  } catch (caught) {
    if (caught instanceof RequestBodyTooLarge) return error(400, "Request too large");
    throw caught;
  }
  let body: z.infer<typeof resultSchema>;
  try {
    body = resultSchema.parse(JSON.parse(raw));
  } catch {
    return error(400, "Malformed request body");
  }
  const { data: outcome, error: rpcError } = await db.rpc("gateway_report_result", {
    p_device_id: device.id,
    p_job_id: jobId,
    p_status: body.status,
    p_error: body.status === "failed" ? (body.error ?? null) : null,
  });
  if (rpcError) return error(500, "Could not record the result on the server");
  switch (outcome) {
    case "recorded":
    case "duplicate":
      return NextResponse.json({ ok: true });
    case "forbidden":
      return error(403, "This job is not held by this device");
    case "not_found":
      return error(404, "Unknown job");
    default:
      return error(500, "Could not record the result on the server");
  }
}
