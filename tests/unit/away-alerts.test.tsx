// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TurnAlarm } from "@/components/customer/turn-alarm";

const token = "9b2f2072-8f6d-4c1e-9a3b-2f6d8c1e5a70";
const props = { status: "waiting" as const, displayNumber: "A042", queueName: "Counter 3", businessName: "Wema Bank", token };
const endpoint = "https://fcm.googleapis.com/fcm/send/away-alerts-test";

function fakeSubscription(subEndpoint: string) {
  return {
    endpoint: subEndpoint,
    toJSON: () => ({ endpoint: subEndpoint, keys: { p256dh: "p256dh-key", auth: "auth-key" } }),
    unsubscribe: vi.fn(async () => true),
  };
}

function stubPushBrowser({ existing = null as ReturnType<typeof fakeSubscription> | null, permission = "granted" as NotificationPermission, requestResult = "granted" as NotificationPermission } = {}) {
  const created = fakeSubscription(endpoint);
  const registration = {
    pushManager: {
      getSubscription: vi.fn(async () => existing),
      subscribe: vi.fn(async (options: { userVisibleOnly: boolean; applicationServerKey: Uint8Array }) => { void options; return created; }),
    },
  };
  Object.defineProperty(window, "PushManager", { value: function PushManager() {}, configurable: true, writable: true });
  vi.stubGlobal("Notification", { permission, requestPermission: vi.fn(async () => requestResult) });
  Object.defineProperty(navigator, "serviceWorker", { value: { ready: Promise.resolve(registration) }, configurable: true });
  const fetchMock = vi.fn(async () => ({ ok: true }));
  vi.stubGlobal("fetch", fetchMock);
  return { registration, created, fetchMock };
}

beforeEach(() => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false, media: query, onchange: null,
    addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(),
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  Reflect.deleteProperty(window, "PushManager");
  Reflect.deleteProperty(navigator, "serviceWorker");
});

describe("TurnAlarm away alerts", () => {
  it("renders nothing extra when web push is not configured", () => {
    render(<TurnAlarm {...props} />);
    expect(screen.queryByText("Away alerts")).toBeNull();
    expect(screen.queryByRole("button", { name: /Alert me even if I leave this page/ })).toBeNull();
  });

  it("subscribes on click and reports that the customer can leave the page", async () => {
    vi.stubEnv("NEXT_PUBLIC_VAPID_PUBLIC_KEY", "A".repeat(87));
    const { registration, fetchMock } = stubPushBrowser();
    render(<TurnAlarm {...props} />);
    const button = await screen.findByRole("button", { name: /Alert me even if I leave this page/ });
    fireEvent.click(button);
    await waitFor(() => expect(screen.getByText(/Away alerts on\. You can leave this page/)).toBeTruthy());
    expect(registration.pushManager.subscribe).toHaveBeenCalledOnce();
    const options = registration.pushManager.subscribe.mock.calls[0][0] as { userVisibleOnly: boolean; applicationServerKey: Uint8Array };
    expect(options.userVisibleOnly).toBe(true);
    expect(options.applicationServerKey).toBeInstanceOf(Uint8Array);
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, { method: string; body: string }];
    expect(url).toBe("/api/notifications/subscribe");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual({ token, endpoint, keys: { p256dh: "p256dh-key", auth: "auth-key" } });
  });

  it("shows an existing subscription as on and turns it off again", async () => {
    vi.stubEnv("NEXT_PUBLIC_VAPID_PUBLIC_KEY", "A".repeat(87));
    const existing = fakeSubscription("https://fcm.googleapis.com/fcm/send/existing");
    const { fetchMock } = stubPushBrowser({ existing });
    render(<TurnAlarm {...props} />);
    await waitFor(() => expect(screen.getByText(/Away alerts on\. You can leave this page/)).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: /Turn off away alerts/ }));
    await waitFor(() => expect(screen.getByRole("button", { name: /Alert me even if I leave this page/ })).toBeTruthy());
    expect(existing.unsubscribe).toHaveBeenCalledOnce();
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, { method: string; body: string }];
    expect(init.method).toBe("DELETE");
    expect(JSON.parse(init.body)).toEqual({ token, endpoint: existing.endpoint });
  });

  it("explains a denied notification permission instead of claiming alerts are on", async () => {
    vi.stubEnv("NEXT_PUBLIC_VAPID_PUBLIC_KEY", "A".repeat(87));
    const { registration, fetchMock } = stubPushBrowser({ permission: "default", requestResult: "denied" });
    render(<TurnAlarm {...props} />);
    const button = await screen.findByRole("button", { name: /Alert me even if I leave this page/ });
    fireEvent.click(button);
    await waitFor(() => expect(screen.getByText(/Notifications are off for this browser/)).toBeTruthy());
    expect(screen.queryByText(/Away alerts on/)).toBeNull();
    expect(registration.pushManager.subscribe).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("gives Add to Home Screen guidance on an iPhone that is not running standalone", async () => {
    vi.stubEnv("NEXT_PUBLIC_VAPID_PUBLIC_KEY", "A".repeat(87));
    Object.defineProperty(navigator, "userAgent", {
      value: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1",
      configurable: true,
    });
    render(<TurnAlarm {...props} />);
    await waitFor(() => expect(screen.getByText(/Add to Home Screen/)).toBeTruthy());
    expect(screen.queryByRole("button", { name: /Alert me even if I leave this page/ })).toBeNull();
  });
});
