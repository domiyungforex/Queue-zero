import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), devices: [] as Array<Record<string, unknown>> }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db/join-server", () => ({
  createJoinSupabaseClient: () => ({
    rpc: mocks.rpc,
    from: () => ({
      select: () => ({
        is: () => ({
          order: () => ({ limit: async () => ({ data: mocks.devices }) }),
        }),
      }),
    }),
  }),
}));

import { POST } from "@/app/gateway/inbound/route";

const SECRET = "tgw_sig_testsecret0123456789abcdef";
const DEVICE = { id: "gwd_abcdefghijklmnop", business_id: "biz-1", name: "Front desk phone", signing_secret: SECRET };
const BODY = {
  sender: "+2348012345678",
  message: "On my way",
  receivedAt: "2026-12-04T12:00:00.000Z",
  idempotencyKey: "sms-42",
};

function signedRequest(rawBody: string, secret = SECRET, t = Math.floor(Date.now() / 1000)) {
  const v1 = createHmac("sha256", secret).update(`${t}.${rawBody}`, "utf8").digest("hex");
  return new Request("http://localhost:3000/gateway/inbound", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Turnmark-Signature": `t=${t},v1=${v1}` },
    body: rawBody,
  });
}

beforeEach(() => {
  mocks.rpc.mockReset();
  mocks.rpc.mockResolvedValue({ data: true, error: null });
  mocks.devices = [{ ...DEVICE }];
});

describe("POST /gateway/inbound", () => {
  it("stores a correctly signed message against the signing device", async () => {
    const response = await POST(signedRequest(JSON.stringify(BODY)));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(mocks.rpc).toHaveBeenCalledOnce();
    expect(mocks.rpc).toHaveBeenCalledWith("gateway_record_inbound", {
      p_device_id: DEVICE.id,
      p_sender: BODY.sender,
      p_message: BODY.message,
      p_received_at: "2026-12-04T12:00:00.000Z",
      p_idempotency_key: BODY.idempotencyKey,
    });
  });

  it("answers 200 for a duplicate idempotency key without a second record", async () => {
    mocks.rpc.mockResolvedValue({ data: false, error: null });
    const response = await POST(signedRequest(JSON.stringify(BODY)));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
  });

  it("rejects a signature made with the wrong secret", async () => {
    const response = await POST(signedRequest(JSON.stringify(BODY), "tgw_sig_wrongsecret0123456789abcde"));
    expect(response.status).toBe(401);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("rejects a signature from a device that is no longer live", async () => {
    mocks.devices = [];
    const response = await POST(signedRequest(JSON.stringify(BODY)));
    expect(response.status).toBe(401);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("rejects a stale timestamp even with a valid signature", async () => {
    const stale = Math.floor(Date.now() / 1000) - 1000;
    const response = await POST(signedRequest(JSON.stringify(BODY), SECRET, stale));
    expect(response.status).toBe(401);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("rejects a malformed signature header", async () => {
    const request = new Request("http://localhost:3000/gateway/inbound", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Turnmark-Signature": "v1=abc" },
      body: JSON.stringify(BODY),
    });
    const response = await POST(request);
    expect(response.status).toBe(401);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("rejects a missing signature header", async () => {
    const request = new Request("http://localhost:3000/gateway/inbound", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(BODY),
    });
    const response = await POST(request);
    expect(response.status).toBe(401);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("verifies the signature before parsing: a signed but malformed body is a 400", async () => {
    const response = await POST(signedRequest("{not json"));
    expect(response.status).toBe(400);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("rejects a signed body with an unexpected field", async () => {
    const response = await POST(signedRequest(JSON.stringify({ ...BODY, deviceId: "gwd_other" })));
    expect(response.status).toBe(400);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});
