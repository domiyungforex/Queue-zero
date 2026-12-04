"use client";
import { useActionState, useEffect, useState } from "react";
import QRCode from "qrcode";
import {
  issueGatewayPairingCode, revokeGatewayDevice,
  type FormResult, type GatewayPairingResult,
} from "@/app/dashboard/settings/actions";

export type GatewayDeviceView = {
  id: string;
  name: string;
  model: string | null;
  createdAt: string;
  lastSeenAt: string | null;
  revokedAt: string | null;
};

const pairingInitial: GatewayPairingResult = { ok: false, message: "" };
const revokeInitial: FormResult = { ok: false, message: "" };

function formatWhen(value: string) {
  return new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
}

function PairPhoneForm({ businessName, serverUrl }: { businessName: string; serverUrl: string }) {
  const [state, action, pending] = useActionState(issueGatewayPairingCode, pairingInitial);
  const [qr, setQr] = useState<{ forCode: string; image: string } | null>(null);
  const code = state.code;

  useEffect(() => {
    if (!code) return;
    const pairUrl = `turnmarkgateway://pair?server=${encodeURIComponent(serverUrl)}&code=${encodeURIComponent(code)}&name=${encodeURIComponent(businessName)}`;
    let stopped = false;
    QRCode.toDataURL(pairUrl, { width: 600, margin: 3, errorCorrectionLevel: "M", color: { dark: "#111318", light: "#ffffff" } })
      .then((image) => { if (!stopped) setQr({ forCode: code, image }); })
      .catch(() => { /* The typed code below still pairs the phone without the QR image. */ });
    return () => { stopped = true; };
  }, [code, businessName, serverUrl]);
  const qrImage = qr && code && qr.forCode === code ? qr.image : null;

  return <div className="settings-form-stack">
    <form action={action}>
      <button type="submit" className="button-primary" disabled={pending}>{pending ? "Creating code…" : "Pair a phone"}</button>
    </form>
    {state.message && <p role={state.ok ? "status" : "alert"} className={state.ok ? "notice success" : "notice warning"}>{state.message}</p>}
    {state.ok && state.code && <div>
      <p>Pairing code</p>
      <p><strong style={{ fontSize: "28px", letterSpacing: "2px" }}>{state.code}</strong></p>
      {state.expiresAt && <p>Expires at {formatWhen(state.expiresAt)}. Codes last 15 minutes and work once.</p>}
      {qrImage && <img src={qrImage} alt="QR code for pairing a gateway phone" width={220} height={220} />}
      <p>Point the phone camera at the QR code, or type the code into the Turnmark Gateway app.</p>
    </div>}
  </div>;
}

function RevokeDeviceButton({ deviceId }: { deviceId: string }) {
  const [state, action, pending] = useActionState(revokeGatewayDevice, revokeInitial);
  return <form action={action}>
    <input type="hidden" name="deviceId" value={deviceId} />
    <button type="submit" className="button-danger" disabled={pending}>{pending ? "Revoking…" : "Revoke"}</button>
    {state.message && <p role={state.ok ? "status" : "alert"} className={state.ok ? "notice success" : "notice warning"}>{state.message}</p>}
  </form>;
}

/**
 * SMS gateway pairing and device management. A paired Android phone sends
 * this workspace's SMS alerts through its own SIM. Pairing codes are shown
 * once, expire after 15 minutes and work once; revoking a device kills its
 * credentials immediately.
 */
export function GatewaySettings({ devices, businessName, serverUrl }: {
  devices: GatewayDeviceView[];
  businessName: string;
  serverUrl: string;
}) {
  return <div className="settings-form-stack">
    <h3>SMS gateway</h3>
    <p>SMS alerts are sent by an Android phone running the Turnmark Gateway app. Pair one phone for this workspace and it sends the text alerts through its own SIM. Customers need no app and no account.</p>
    <PairPhoneForm businessName={businessName} serverUrl={serverUrl} />
    {devices.length === 0
      ? <p role="status" className="notice">No phone paired yet. Pair a phone to start sending SMS alerts.</p>
      : <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
        {devices.map((device) => <li key={device.id} style={{ borderTop: "1px solid #e6e9df", padding: "14px 0" }}>
          <p><strong>{device.name}</strong>{" "}
            {device.revokedAt
              ? <span className="status-pill status-closed"><i />Revoked</span>
              : <span className="status-pill status-active"><i />Active</span>}
          </p>
          <p>{device.model ?? "Android phone"} · Paired {formatWhen(device.createdAt)}</p>
          <p>{device.revokedAt
            ? `Revoked ${formatWhen(device.revokedAt)}`
            : device.lastSeenAt
              ? `Last connected ${formatWhen(device.lastSeenAt)}`
              : "Waiting for the phone to connect"}</p>
          {!device.revokedAt && <RevokeDeviceButton deviceId={device.id} />}
        </li>)}
      </ul>}
    <p>Revoking a device stops its credentials at once. Any job it was holding returns to the queue for another phone.</p>
  </div>;
}
