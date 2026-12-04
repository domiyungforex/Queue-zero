import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ sendNotification: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("web-push", () => ({ default: { sendNotification: mocks.sendNotification } }));

import { WebPushProvider, type Notice, type PushTarget } from "@/lib/notifications/provider";

const target: PushTarget = { endpoint: "https://fcm.googleapis.com/fcm/send/provider-test", p256dh: "p256dh-key", auth: "auth-key" };
const notice: Notice = { title: "Wema Bank", body: "Your turn, ticket A042. Please go to Counter 3 now.", url: "/ticket/9b2f2072-8f6d-4c1e-9a3b-2f6d8c1e5a70", tag: "ticket-id-1" };

beforeEach(() => {
  mocks.sendNotification.mockResolvedValue({ statusCode: 201 });
  vi.stubEnv("NEXT_PUBLIC_VAPID_PUBLIC_KEY", "public-key");
  vi.stubEnv("VAPID_PRIVATE_KEY", "private-key");
  vi.stubEnv("VAPID_SUBJECT", "mailto:turnmarkhq@gmail.com");
});

afterEach(() => { vi.unstubAllEnvs(); });

describe("WebPushProvider", () => {
  it("sends the notice as JSON with the configured VAPID identity", async () => {
    await new WebPushProvider().sendCalledNotification(target, notice);
    expect(mocks.sendNotification).toHaveBeenCalledOnce();
    const [subscription, payload, options] = mocks.sendNotification.mock.calls[0] as [
      { endpoint: string; keys: { p256dh: string; auth: string } },
      string,
      { TTL: number; vapidDetails: { subject: string; publicKey: string; privateKey: string } },
    ];
    expect(subscription).toEqual({ endpoint: target.endpoint, keys: { p256dh: target.p256dh, auth: target.auth } });
    expect(JSON.parse(payload)).toEqual(notice);
    expect(options.TTL).toBe(300);
    expect(options.vapidDetails).toEqual({ subject: "mailto:turnmarkhq@gmail.com", publicKey: "public-key", privateKey: "private-key" });
  });

  it("refuses to send when VAPID is not configured", async () => {
    vi.stubEnv("VAPID_PRIVATE_KEY", "");
    await expect(new WebPushProvider().sendCalledNotification(target, notice)).rejects.toThrow("Web push is not configured");
    expect(mocks.sendNotification).not.toHaveBeenCalled();
  });

  it("refuses endpoints outside the known push services", async () => {
    await expect(new WebPushProvider().sendCalledNotification({ ...target, endpoint: "https://evil.test/push" }, notice))
      .rejects.toThrow("Unsupported push provider");
    expect(mocks.sendNotification).not.toHaveBeenCalled();
  });

  it("propagates the push service status code so dead subscriptions can be cleaned up", async () => {
    const gone = Object.assign(new Error("Gone"), { statusCode: 410 });
    mocks.sendNotification.mockRejectedValue(gone);
    await expect(new WebPushProvider().sendCalledNotification(target, notice)).rejects.toBe(gone);
  });
});
