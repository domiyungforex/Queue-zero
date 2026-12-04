import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ rpc: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db/join-server", () => ({ createJoinSupabaseClient: () => ({ rpc: mocks.rpc }) }));

import { POST } from "@/app/gateway/pair/route";
import {
  generateGatewayCredentials, generatePairingCode, hashPairingCode, sha256Hex, toE164Number,
} from "@/lib/notifications/gateway";

function request(body: unknown) {
  return new Request("http://localhost:3000/gateway/pair", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

const validBody = { pairingCode: "8F3K-29QX", deviceName: "Front desk phone", model: "TECNO Spark 20" };

beforeEach(() => {
  mocks.rpc.mockReset();
  mocks.rpc.mockResolvedValue({ data: "ok", error: null });
});

describe("POST /gateway/pair", () => {
  it("exchanges a valid code for credentials, storing only the token hash", async () => {
    const response = await POST(request(validBody));
    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.deviceId).toMatch(/^gwd_[A-Za-z0-9_-]{16,}$/);
    expect(body.deviceToken).toMatch(/^tgw_dev_[A-Za-z0-9_-]+$/);
    expect(body.signingSecret).toMatch(/^tgw_sig_[A-Za-z0-9_-]+$/);
    expect(mocks.rpc).toHaveBeenCalledOnce();
    const [fn, args] = mocks.rpc.mock.calls[0];
    expect(fn).toBe("gateway_exchange_pairing_code");
    expect(args.p_device_id).toBe(body.deviceId);
    expect(args.p_device_name).toBe("Front desk phone");
    expect(args.p_model).toBe("TECNO Spark 20");
    expect(args.p_code_hash).toBe(hashPairingCode("8F3K29QX"));
    expect(args.p_token_hash).toBe(sha256Hex(body.deviceToken));
    expect(args.p_token_hash).not.toBe(body.deviceToken);
    expect(args.p_signing_secret).toBe(body.signingSecret);
  });

  it("accepts a code typed without the grouping dash or in lower case", async () => {
    const response = await POST(request({ ...validBody, pairingCode: "8f3k29qx" }));
    expect(response.status).toBe(201);
    expect(mocks.rpc.mock.calls[0][1].p_code_hash).toBe(hashPairingCode("8F3K29QX"));
  });

  it("maps an unknown code to 404", async () => {
    mocks.rpc.mockResolvedValue({ data: "not_found", error: null });
    const response = await POST(request(validBody));
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Unknown pairing code" });
  });

  it("maps an expired code to 410", async () => {
    mocks.rpc.mockResolvedValue({ data: "expired", error: null });
    const response = await POST(request(validBody));
    expect(response.status).toBe(410);
    expect(await response.json()).toEqual({ error: "Pairing code expired" });
  });

  it("maps an already used code to 409", async () => {
    mocks.rpc.mockResolvedValue({ data: "used", error: null });
    const response = await POST(request(validBody));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "Pairing code already used" });
  });

  it.each([
    ["malformed JSON", "{not json"],
    ["a missing device name", { pairingCode: "8F3K29QX" }],
    ["a missing pairing code", { deviceName: "Front desk phone" }],
    ["an unexpected extra field", { ...validBody, admin: true }],
  ])("rejects %s with 400 and stores nothing", async (_label, body) => {
    const response = await POST(request(body));
    expect(response.status).toBe(400);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("reports a database failure as 500, never as success", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: new Error("rpc failed") });
    const response = await POST(request(validBody));
    expect(response.status).toBe(500);
  });
});

describe("gateway credential helpers", () => {
  it("generates 8 character codes from the unambiguous alphabet", () => {
    for (let i = 0; i < 50; i++) {
      const code = generatePairingCode();
      expect(code).toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/);
    }
  });

  it("hashes codes independently of grouping and case", () => {
    expect(hashPairingCode("8F3K-29QX")).toBe(hashPairingCode("8f3k29qx"));
    expect(hashPairingCode("8F3K29QX")).toMatch(/^[0-9a-f]{64}$/);
  });

  it("generates unique credentials with the contract prefixes", () => {
    const a = generateGatewayCredentials();
    const b = generateGatewayCredentials();
    expect(a.deviceId).not.toBe(b.deviceId);
    expect(a.deviceToken).not.toBe(b.deviceToken);
    expect(a.signingSecret).not.toBe(b.signingSecret);
    expect(a.deviceToken.startsWith("tgw_dev_")).toBe(true);
    expect(a.signingSecret.startsWith("tgw_sig_")).toBe(true);
  });

  it("normalises stored phones to E.164 for the phone", () => {
    expect(toE164Number("+2348012345678")).toBe("+2348012345678");
    expect(toE164Number("2348012345678")).toBe("+2348012345678");
  });
});
