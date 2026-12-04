import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ rpc: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db/join-server", () => ({ createJoinSupabaseClient: () => ({ rpc: mocks.rpc }) }));
vi.mock("@/lib/notifications/schedule", () => ({ scheduleNotifications: vi.fn() }));

import { DELETE, POST } from "@/app/api/notifications/subscribe/route";

// vitest.config.mts pins NEXT_PUBLIC_APP_URL to this origin for every test.
const ORIGIN = "http://localhost:3000";
const TOKEN = "9b2f2072-8f6d-4c1e-9a3b-2f6d8c1e5a70";
const ENDPOINT = "https://fcm.googleapis.com/fcm/send/route-test";
const validBody = { token: TOKEN, endpoint: ENDPOINT, keys: { p256dh: "A".repeat(87), auth: "A".repeat(22) } };

function request(method: string, body: unknown, origin = ORIGIN) {
  return new Request("http://localhost:3000/api/notifications/subscribe", {
    method,
    headers: { "Content-Type": "application/json", Origin: origin, "User-Agent": "RouteTest/1.0" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

beforeEach(() => {
  mocks.rpc.mockResolvedValue({ error: null });
});

describe("push subscribe route", () => {
  it("rejects a foreign origin without touching the database", async () => {
    const response = await POST(request("POST", validBody, "https://evil.test"));
    expect(response.status).toBe(403);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it.each([
    ["malformed JSON", "{not json"],
    ["a token that is not a uuid", { ...validBody, token: "not-a-uuid" }],
    ["an http endpoint", { ...validBody, endpoint: "http://fcm.googleapis.com/fcm/send/x" }],
    ["an untrusted push host", { ...validBody, endpoint: "https://evil.test/push" }],
    ["a too short p256dh key", { ...validBody, keys: { ...validBody.keys, p256dh: "short" } }],
    ["a too short auth secret", { ...validBody, keys: { ...validBody.keys, auth: "short" } }],
    ["an unexpected extra field", { ...validBody, admin: true }],
  ])("rejects %s with 400 and stores nothing", async (_label, body) => {
    const response = await POST(request("POST", body));
    expect(response.status).toBe(400);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("registers a valid subscription against the caller's ticket only", async () => {
    const response = await POST(request("POST", validBody));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(mocks.rpc).toHaveBeenCalledOnce();
    expect(mocks.rpc).toHaveBeenCalledWith("register_ticket_push", {
      p_token: TOKEN,
      p_endpoint: ENDPOINT,
      p_p256dh: validBody.keys.p256dh,
      p_auth: validBody.keys.auth,
      p_user_agent: "RouteTest/1.0",
    });
  });

  it("reports a database failure as 400, never as success", async () => {
    mocks.rpc.mockResolvedValue({ error: new Error("rpc failed") });
    const response = await POST(request("POST", validBody));
    expect(response.status).toBe(400);
  });
});

describe("push unsubscribe route", () => {
  it("rejects a foreign origin without touching the database", async () => {
    const response = await DELETE(request("DELETE", { token: TOKEN, endpoint: ENDPOINT }, "https://evil.test"));
    expect(response.status).toBe(403);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("rejects an invalid body with 400 and deletes nothing", async () => {
    const response = await DELETE(request("DELETE", { token: TOKEN, endpoint: "http://fcm.googleapis.com/x" }));
    expect(response.status).toBe(400);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("removes only the caller's own subscription", async () => {
    const response = await DELETE(request("DELETE", { token: TOKEN, endpoint: ENDPOINT }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(mocks.rpc).toHaveBeenCalledOnce();
    expect(mocks.rpc).toHaveBeenCalledWith("unregister_ticket_push", { p_token: TOKEN, p_endpoint: ENDPOINT });
  });
});
