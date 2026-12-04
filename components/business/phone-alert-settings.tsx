"use client";
import { useActionState } from "react";
import { savePhoneAlerts, type FormResult } from "@/app/dashboard/settings/actions";

const initial: FormResult = { ok: false, message: "" };

/** Org-level phone alert toggles: a branch controls its own messaging cost. */
export function PhoneAlertSettingsForm({ smsOnCall, flashOnCall, configured }: {
  smsOnCall: boolean;
  flashOnCall: boolean;
  configured: boolean;
}) {
  const [state, action, pending] = useActionState(savePhoneAlerts, initial);
  return <form action={action} className="settings-form-stack">
    <p>When staff call a customer who gave a phone number, TuRnMaRk can alert their phone automatically — including feature phones.</p>
    {!configured && <p role="status" className="notice warning">Phone alerts are not configured on this deployment yet. You can save these choices now; alerts start working once the messaging provider is connected.</p>}
    <label className="walk-in-check">
      <input type="checkbox" name="smsOnCall" defaultChecked={smsOnCall} />
      <span>SMS when called <small>The customer receives a text: it is your turn, with their number and where to go. On by default.</small></span>
    </label>
    <label className="walk-in-check">
      <input type="checkbox" name="flashOnCall" defaultChecked={flashOnCall} />
      <span>Flash call when called <small>The customer’s phone rings briefly as a missed-call alert. Placed through the provider’s voice call service, so each flash is billed as a voice call. Off by default.</small></span>
    </label>
    {state.message && <p role={state.ok ? "status" : "alert"} className={state.ok ? "notice success" : "notice warning"}>{state.message}</p>}
    <button type="submit" className="button-primary" disabled={pending}>{pending ? "Saving…" : "Save phone alert settings"}</button>
  </form>;
}
