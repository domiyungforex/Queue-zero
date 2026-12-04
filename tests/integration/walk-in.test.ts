import { afterEach, beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ protect: vi.fn(), queue: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@clerk/nextjs/server", () => ({ auth: { protect: mocks.protect } }));
vi.mock("@/lib/queue/management", () => ({ getManagedQueue: mocks.queue }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ unstable_rethrow: (error: unknown) => { if (error instanceof Error && error.message.startsWith("NEXT_")) throw error; } }));
import { addWalkIn } from "@/lib/queue/walk-in";

const input = {
  queueId: "f1000000-0000-4000-8000-000000000001",
  requestId: "f1000000-0000-4000-8000-000000000002",
  assistancePriority: false,
};
const ticketRow = {
  ticket_id: "f1000000-0000-4000-8000-000000000003",
  public_token: "f1000000-0000-4000-8000-000000000004",
  display_number: "A042",
  customer_name: null,
  business_name: "Test Business",
  queue_name: "Test queue",
  service_name: "Customer Service",
  joined_at: "2026-12-04T10:15:00.000Z",
  people_ahead: 2,
};

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://database.example");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "sb_publishable_fixture");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "PRIVATE_SERVICE_KEY_MUST_NOT_BE_USED");
  mocks.protect.mockResolvedValue({ getToken: async () => "clerk_session_fixture" });
  mocks.queue.mockResolvedValue({ id: input.queueId });
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

it("creates the walk-in through the RPC with the staff session, never the service key", async () => {
  const fetch = vi.fn(async () => new Response(JSON.stringify([ticketRow]), { headers: { "content-type": "application/json" } }));
  vi.stubGlobal("fetch", fetch);
  const result = await addWalkIn({ ...input, customerName: "  ", phone: "+2348012345678", assistancePriority: true });
  expect(result).toEqual({ ok: true, ticket: ticketRow });
  const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toBe("https://database.example/rest/v1/rpc/add_walk_in_ticket");
  expect(new Headers(init.headers).get("authorization")).toBe("Bearer clerk_session_fixture");
  // A blank name is sent as null so the ticket is number-only.
  expect(JSON.parse(String(init.body))).toEqual({
    p_queue_id: input.queueId, p_request_id: input.requestId,
    p_customer_name: null, p_phone: "+2348012345678", p_assistance_priority: true,
  });
});

it("rejects invalid input without any database request", async () => {
  const fetch = vi.fn(); vi.stubGlobal("fetch", fetch);
  expect(await addWalkIn({ queueId: "not-a-uuid", requestId: input.requestId, assistancePriority: false }))
    .toMatchObject({ ok: false, code: "invalid_input" });
  expect(fetch).not.toHaveBeenCalled();
});

it.each([
  ["QZ002", "queue_closed", "not open"],
  ["QZ003", "invalid_phone", "phone number is not valid"],
  ["QZ004", "queue_full", "at capacity"],
  ["42501", "forbidden", "no longer have access"],
])("maps provider error %s to an honest %s result", async (code, expectedCode, messagePart) => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(
    JSON.stringify({ code, message: "sensitive provider detail", details: null, hint: null }),
    { status: 400, headers: { "content-type": "application/json" } },
  )));
  const result = await addWalkIn(input);
  expect(result).toMatchObject({ ok: false, code: expectedCode });
  if (!result.ok) {
    expect(result.message).toContain(messagePart);
    expect(result.message).not.toContain("sensitive provider detail");
  }
});
