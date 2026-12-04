import { NextResponse } from "next/server";
import { z } from "zod";
import { readLimitedBody, RequestBodyTooLarge } from "@/lib/security/request-body";
import { createJoinSupabaseClient } from "@/lib/db/join-server";
import { resolveGatewayDevice, toE164Number, touchGatewayDevice } from "@/lib/notifications/gateway";
import { calledSmsMessage } from "@/lib/notifications/phone";

const pollSchema = z.object({
  limit: z.number().int().min(1).max(50).optional(),
}).strict();

function error(status: number, message: string) {
  return NextResponse.json({ error: message }, { status });
}

/**
 * POST /gateway/jobs/poll — a paired phone claims queued SMS jobs for its
 * own organisation only, oldest first. Claiming leases each job to the
 * device for five minutes; a job with no result by then becomes claimable
 * again. Claiming never marks anything sent.
 */
export async function POST(request: Request) {
  const db = createJoinSupabaseClient();
  const device = await resolveGatewayDevice(db, request.headers.get("authorization"));
  if (!device) return error(401, "Invalid device credentials");
  let raw: string;
  try {
    raw = await readLimitedBody(request, 4096);
  } catch (caught) {
    if (caught instanceof RequestBodyTooLarge) return error(400, "Request too large");
    throw caught;
  }
  let body: z.infer<typeof pollSchema> = {};
  try {
    body = pollSchema.parse(raw.trim() ? JSON.parse(raw) : {});
  } catch {
    return error(400, "Malformed request body");
  }
  await touchGatewayDevice(db, device.id);
  const { data: claimed, error: rpcError } = await db.rpc("gateway_claim_jobs", {
    p_device_id: device.id,
    p_limit: body.limit ?? 12,
  });
  if (rpcError) return error(500, "Could not fetch jobs on the server");
  const jobs = (claimed ?? []).map((job) => ({
    jobId: job.job_id,
    recipient: toE164Number(job.phone),
    message: calledSmsMessage(job.business_name, job.display_number, job.service_name),
  }));
  return NextResponse.json({ jobs });
}
