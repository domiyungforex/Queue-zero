"use client";

import { useState, useTransition } from "react";
import { grantPilotAction, verifyOrganisationAction } from "./actions";
import { DEFAULT_PILOT_PLAN, PILOT_DURATION_DAYS, PILOT_PLANS, type PilotPlan } from "@/lib/admin/pilot";
import { StatusBadge } from "../../ui";
import styles from "../../admin.module.css";

/**
 * Platform admin controls on the organisation detail page: workspace
 * verification and pilot grants. Every control shows its pending, failure
 * and success states; the page itself revalidates after a successful
 * action, so the status shown here always comes from the server.
 */
export function AdminActions({
  businessId,
  hasWorkspaceProfile,
  verificationStatus,
  legalName,
  subscription,
  storedTier,
}: {
  businessId: string;
  hasWorkspaceProfile: boolean;
  verificationStatus: string | null;
  legalName: string | null;
  subscription: { plan: string | null; status: string | null; periodEnd: string | null } | null;
  storedTier: string | null;
}) {
  const [verifyPending, startVerifyTransition] = useTransition();
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [verifyDone, setVerifyDone] = useState(false);
  const [pilotPending, startPilotTransition] = useTransition();
  const [pilotPlan, setPilotPlan] = useState<PilotPlan>(DEFAULT_PILOT_PLAN);
  const [pilotError, setPilotError] = useState<string | null>(null);
  const [pilotDone, setPilotDone] = useState(false);

  const verified = verificationStatus === "VERIFIED" || verifyDone;

  function onVerify(event: React.FormEvent) {
    event.preventDefault();
    setVerifyError(null);
    startVerifyTransition(async () => {
      const result = await verifyOrganisationAction(businessId);
      if ("error" in result) {
        setVerifyError(result.error);
      } else {
        setVerifyDone(true);
      }
    });
  }

  function onGrantPilot(event: React.FormEvent) {
    event.preventDefault();
    setPilotError(null);
    setPilotDone(false);
    startPilotTransition(async () => {
      const result = await grantPilotAction(businessId, pilotPlan);
      if ("error" in result) {
        setPilotError(result.error);
      } else {
        setPilotDone(true);
      }
    });
  }

  return (
    <div>
      <p className={styles.feedLabel}>Workspace verification</p>
      {!hasWorkspaceProfile ? (
        <p className={styles.empty}>
          No workspace profile is on file for this organisation, so there is nothing to verify.
        </p>
      ) : (
        <>
          <p className={styles.feedDetail}>
            {legalName ? `${legalName} · ` : ""}Status: <StatusBadge value={verificationStatus} />
          </p>
          {verified ? (
            <p className={styles.empty} role="status">
              This organisation is verified. Its queues can open.
            </p>
          ) : (
            <form onSubmit={onVerify} className={styles.searchRow}>
              <button type="submit" className={styles.searchButton} disabled={verifyPending}>
                {verifyPending ? "Verifying…" : "Verify organisation"}
              </button>
            </form>
          )}
          {verifyError ? (
            <p className={styles.noticeError} role="alert">
              {verifyError}
            </p>
          ) : null}
        </>
      )}

      <p className={styles.feedLabel}>Pilot grant</p>
      <p className={styles.feedDetail}>
        {subscription
          ? `Current subscription: ${subscription.plan ?? "—"} · ${subscription.status ?? "—"}${
              subscription.periodEnd ? ` · period ends ${subscription.periodEnd}` : ""
            }`
          : `No subscription record. Stored tier: ${storedTier ?? "FREE"}.`}
      </p>
      <form onSubmit={onGrantPilot} className={styles.searchRow}>
        <label>
          <span className={styles.feedDetail}>Pilot plan</span>
          <select
            className={styles.select}
            value={pilotPlan}
            onChange={(event) => setPilotPlan(event.target.value as PilotPlan)}
            disabled={pilotPending}
          >
            {PILOT_PLANS.map((plan) => (
              <option key={plan} value={plan}>
                {plan[0] + plan.slice(1).toLowerCase()}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" className={styles.searchButton} disabled={pilotPending}>
          {pilotPending ? "Granting…" : `Grant ${PILOT_DURATION_DAYS}-day pilot`}
        </button>
      </form>
      {pilotDone ? (
        <p className={styles.empty} role="status">
          Pilot granted. The subscription above now reflects the pilot.
        </p>
      ) : null}
      {pilotError ? (
        <p className={styles.noticeError} role="alert">
          {pilotError}
        </p>
      ) : null}
    </div>
  );
}
