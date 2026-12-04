import "server-only";
import { createJoinSupabaseClient } from "@/lib/db/join-server";
import { WebPushProvider } from "./provider";
import { orgHasLiveGatewayDevice } from "./gateway";

type Db = ReturnType<typeof createJoinSupabaseClient>;
type Job = {
  id: string; ticket_id: string; channel: string; type: string;
  attempts: number; lease_token: string | null;
};

function backoff(attempts: number) {
  return new Date(Date.now() + Math.min(3600, 60 * 2 ** attempts) * 1000).toISOString();
}

/** Outbox leases isolate delivery from committed queue operations. */
export async function deliverNotifications() {
  const db = createJoinSupabaseClient();
  const { data: jobs, error } = await db.rpc("claim_notifications", { p_limit: 8 });
  if (error || !jobs) return { processed: 0 };
  const claimed = jobs as unknown as Job[];
  const pushJobs = claimed.filter((job) => job.channel === "web_push");
  const phoneJobs = claimed.filter((job) => job.channel === "sms");
  if (pushJobs.length && process.env.VAPID_PRIVATE_KEY) await deliverPushJobs(db, pushJobs);
  if (phoneJobs.length) await deliverPhoneJobs(db, phoneJobs);
  return { processed: claimed.length };
}

async function deliverPushJobs(db: Db, jobs: Job[]) {
  const provider = new WebPushProvider();
  await Promise.all(jobs.map(async (job) => {
    const { data: t } = await db.from("tickets").select("public_token,status,display_number,queues(name,status,businesses(name))").eq("id", job.ticket_id).single();
    const { data: targets } = await db.from("push_subscriptions").select("id,endpoint,p256dh,auth").eq("ticket_id", job.ticket_id);
    const relevant = t && (job.type === "your_turn" ? t.status === "serving" : job.type === "almost_your_turn" ? t.status === "waiting" : t.queues?.status === "paused" && ["waiting", "serving"].includes(t.status));
    if (!relevant || !targets?.length) { await db.from("notifications").update({ status: "skipped", lease_until: null, lease_token: null }).eq("id", job.id).eq("lease_token", job.lease_token!); return; }
    let successes = 0; let failed = 0;
    await Promise.all(targets.map(async (target) => {
      const businessName = t.queues?.businesses?.name ?? "TuRnMaRk";
      const queueName = t.queues?.name ?? "the service area";
      const notice = { title: businessName, body: job.type === "your_turn" ? `Your turn, ticket ${t.display_number}. Please go to ${queueName} now.` : job.type === "almost_your_turn" ? `Ticket ${t.display_number} is almost up at ${queueName}. Please start returning.` : `The queue at ${queueName} is paused. Check your ticket for updates.`, url: `/ticket/${t.public_token}`, tag: job.ticket_id };
      try { if (job.type === "your_turn") await provider.sendCalledNotification(target, notice); else if (job.type === "almost_your_turn") await provider.sendAlmostTurnNotification(target, notice); else await provider.sendQueuePausedNotification(target, notice); successes++; }
      catch (error) { failed++; if (typeof error === "object" && error !== null && "statusCode" in error && [404, 410].includes(Number(error.statusCode))) await db.from("push_subscriptions").delete().eq("id", target.id); }
    }));
    await db.from("notifications").update({ status: successes ? "sent" : job.attempts >= 5 ? "failed" : "pending", sent_at: successes ? new Date().toISOString() : null, error_message: failed ? "Some push delivery attempts failed." : null, lease_token: null, lease_until: null, next_attempt_at: backoff(job.attempts) }).eq("id", job.id).eq("lease_token", job.lease_token!);
  }));
}

/**
 * SMS triage for the Turnmark Gateway. The server never sends an SMS and
 * never marks one sent: a paired phone polls for queued jobs, sends them
 * through its own SIM and reports the real result back. This worker only
 * decides what a claimed phone alert becomes:
 *   - ticket no longer being served, or alert type is not a call: skipped.
 *   - no phone number on the ticket: skipped, with the reason recorded.
 *   - no live gateway phone paired for the organisation: skipped, with the
 *     reason recorded (the console shows this honestly as "not sent").
 *   - a live gateway phone exists: the row becomes "queued" and waits for
 *     the phone to poll it. Nothing here marks it sent or failed.
 */
async function deliverPhoneJobs(db: Db, jobs: Job[]) {
  await Promise.all(jobs.map(async (job) => {
    const finish = (patch: Record<string, unknown>) =>
      db.from("notifications").update({ lease_token: null, lease_until: null, ...patch }).eq("id", job.id).eq("lease_token", job.lease_token!);
    const { data: t } = await db.from("tickets")
      .select("phone,display_number,sequence_number,status,queues(business_id,name,service_name,businesses(name))")
      .eq("id", job.ticket_id).single();
    if (!t || job.type !== "your_turn" || t.status !== "serving") {
      await finish({ status: "skipped", error_message: null });
      return;
    }
    if (!t.phone) {
      await finish({ status: "skipped", error_message: "No phone number on this ticket." });
      return;
    }
    const businessId = t.queues?.business_id;
    const paired = businessId ? await orgHasLiveGatewayDevice(db, businessId) : false;
    if (!paired) {
      await finish({ status: "skipped", error_message: "No Turnmark Gateway phone is paired for this organisation." });
      return;
    }
    await finish({ status: "queued", error_message: null });
  }));
}
