"use server";
import { addWalkIn } from "@/lib/queue/walk-in";
import type { WalkInResult } from "@/lib/validation/walk-in";
import { scheduleNotifications } from "@/lib/notifications/schedule";

export async function addWalkInTicket(input: unknown): Promise<WalkInResult> {
  const result = await addWalkIn(input);
  if (result.ok) scheduleNotifications();
  return result;
}
