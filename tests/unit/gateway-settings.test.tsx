// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/app/dashboard/settings/actions", () => ({
  issueGatewayPairingCode: vi.fn(async () => ({ ok: false, message: "" })),
  revokeGatewayDevice: vi.fn(async () => ({ ok: false, message: "" })),
}));

import { GatewaySettings, type GatewayDeviceView } from "@/components/business/gateway-settings";

const ACTIVE: GatewayDeviceView = {
  id: "gwd_abcdefghijklmnop",
  name: "Front desk phone",
  model: "TECNO Spark 20",
  createdAt: "2026-12-04T09:30:00.000Z",
  lastSeenAt: "2026-12-04T10:15:00.000Z",
  revokedAt: null,
};
const REVOKED: GatewayDeviceView = {
  ...ACTIVE,
  id: "gwd_qrstuvwxyzabcdef",
  name: "Old phone",
  revokedAt: "2026-12-04T11:00:00.000Z",
};

afterEach(() => cleanup());

describe("GatewaySettings", () => {
  it("shows the empty state and the pair action when nothing is paired", () => {
    render(<GatewaySettings devices={[]} businessName="Wema Bank" serverUrl="https://turnmark.conchportal.com" />);
    expect(screen.getByText(/No phone paired yet/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Pair a phone" })).toBeTruthy();
  });

  it("lists an active device with its status and a revoke action", () => {
    render(<GatewaySettings devices={[ACTIVE]} businessName="Wema Bank" serverUrl="https://turnmark.conchportal.com" />);
    expect(screen.getByText("Front desk phone")).toBeTruthy();
    expect(screen.getByText(/TECNO Spark 20/)).toBeTruthy();
    expect(screen.getByText("Active")).toBeTruthy();
    expect(screen.getByText(/Last connected/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Revoke" })).toBeTruthy();
  });

  it("shows a revoked device as revoked with no revoke action", () => {
    render(<GatewaySettings devices={[REVOKED]} businessName="Wema Bank" serverUrl="https://turnmark.conchportal.com" />);
    expect(screen.getByText("Old phone")).toBeTruthy();
    expect(screen.getByText("Revoked")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Revoke" })).toBeNull();
  });
});
