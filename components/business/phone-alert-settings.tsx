"use client";
import { useActionState } from "react";
import { savePhoneAlerts, type FormResult } from "@/app/dashboard/settings/actions";

const initial: FormResult = { ok: false, message: "" };

/**
 * Org-level phone alert toggle. Alerts are sent by a paired Android phone
 * running the Turnmark Gateway app; until one is paired for this workspace,
 * nothing is sent and the console says so honestly on every called ticket.
 */
export function PhoneAlertSettingsForm({ smsOnCall, configured }: {
  smsOnCall: boolean;
  configured: boolean;
}) {
  const [state, action, pending] = useActionState(savePhoneAlerts, initial);
  return <form action={action} className="settings-form-stack">
    <p>Customers with a smartphone are alerted free on their ticket page the moment they are called. It rings, vibrates and flashes there. For customers on any phone, including button phones, SMS alerts are sent by a paired Android phone running the Turnmark Gateway app.</p>
    {!configured && <p role="status" className="notice warning">SMS alerts are not connected yet, because no gateway phone is paired for this workspace. You can save your choice now; SMS alerts start working once a phone is paired below, and the queue console will keep showing &ldquo;not sent&rdquo; until then.</p>}
    <label className="walk-in-check">
      <input type="checkbox" name="smsOnCall" defaultChecked={smsOnCall} />
      <span>Phone alerts (SMS) <small>When staff call a customer who gave a phone number, send them a text: it is your turn, with their number and where to go. Off until a gateway phone is paired.</small></span>
    </label>
    {state.message && <p role={state.ok ? "status" : "alert"} className={state.ok ? "notice success" : "notice warning"}>{state.message}</p>}
    <button type="submit" className="button-primary" disabled={pending}>{pending ? "Saving…" : "Save phone alert settings"}</button>
  </form>;
}
