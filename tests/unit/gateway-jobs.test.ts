import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), deviceRow: null as null | Record<string, unknown> }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db/join-server", () => ({
  createJoinSupabaseClient: () => ({
    rpc: mocks.rpc,
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: mocks.deviceRow }) }) }),
      update: () => ({ eq: async () => ({ error: null }) }),
    }),
  }),
}));

import { POST as poll } from "@/app/gateway/jobs/poll/route";
import { POST as result } from "@/app/gateway/jobs/[jobId]/result/route";

const DEVICE = { id: "gwd_abcdefghijklmnop", business_id: "biz-1", name: "Front desk phone", revoked_at: null };
const JOB_ID = "9b2f2072-8f6d-4c1e-9a3b-2f6d8c1e5a70";

function authed(url: string, body: unknown, token = "tgw_dev_secret") {
  return new Request(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

beforeEach(() => {
  mocks.rpc.mockReset();
  mocks.deviceRow = { ...DEVICE };
});

describe("POST /gateway/jobs/poll", () => {
  it("rejects a missing token with 401 and claims nothing", async () => {
    const response = await poll(new Request("http://localhost:3000/gateway/jobs/poll", { method: "POST", body: "{}" }));
    expect(response.status).toBe(401);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("rejects an unknown token with 401", async () => {
    mocks.deviceRow = null;
    const response = await poll(authed("http://localhost:3000/gateway/jobs/poll", {}));
    expect(response.status).toBe(401);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("rejects a revoked device with 401", async () => {
    mocks.deviceRow = { ...DEVICE, revoked_at: "2026-12-04T10:00:00.000Z" };
    const response = await poll(authed("http://localhost:3000/gateway/jobs/poll", {}));
    expect(response.status).toBe(401);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("returns claimed jobs with the built message and an E.164 recipient", async () => {
    mocks.rpc.mockResolvedValue({
      data: [{ job_id: JOB_ID, phone: "2348012345678", display_number: "A042", service_name: "Counter 3", business_name: "Wema Bank" }],
      error: null,
    });
    const response = await poll(authed("http://localhost:3000/gateway/jobs/poll", {}));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      jobs: [{
        jobId: JOB_ID,
        recipient: "+2348012345678",
        message: "Wema Bank: It is your turn. Your number is A042. Please proceed to Counter 3 now.",
      }],
    });
    expect(mocks.rpc).toHaveBeenCalledWith("gateway_claim_jobs", { p_device_id: DEVICE.id, p_limit: 12 });
  });

  it("passes a requested limit through to the claim", async () => {
    mocks.rpc.mockResolvedValue({ data: [], error: null });
    const response = await poll(authed("http://localhost:3000/gateway/jobs/poll", { limit: 5 }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ jobs: [] });
    expect(mocks.rpc).toHaveBeenCalledWith("gateway_claim_jobs", { p_device_id: DEVICE.id, p_limit: 5 });
  });

  it.each([
    ["a limit of zero", { limit: 0 }],
    ["a limit above the maximum", { limit: 51 }],
    ["a non numeric limit", { limit: "five" }],
    ["malformed JSON", "{not json"],
  ])("rejects %s with 400", async (_label, body) => {
    const response = await poll(authed("http://localhost:3000/gateway/jobs/poll", body));
    expect(response.status).toBe(400);
    expect(mocks.rpc).not.toHaveBeenCalledWith("gateway_claim_jobs", expect.anything());
  });
});

describe("POST /gateway/jobs/{jobId}/result", () => {
  const params = (jobId: string) => ({ params: Promise.resolve({ jobId }) });

  it("records a sent report", async () => {
    mocks.rpc.mockResolvedValue({ data: "recorded", error: null });
    const response = await result(authed(`http://localhost:3000/gateway/jobs/${JOB_ID}/result`, { status: "sent" }), params(JOB_ID));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(mocks.rpc).toHaveBeenCalledWith("gateway_report_result", {
      p_device_id: DEVICE.id, p_job_id: JOB_ID, p_status: "sent", p_error: null,
    });
  });

  it("stores the phone's real error text on a failed report", async () => {
    mocks.rpc.mockResolvedValue({ data: "recorded", error: null });
    const response = await result(authed(`http://localhost:3000/gateway/jobs/${JOB_ID}/result`, { status: "failed", error: "SIM absent" }), params(JOB_ID));
    expect(response.status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith("gateway_report_result", {
      p_device_id: DEVICE.id, p_job_id: JOB_ID, p_status: "failed", p_error: "SIM absent",
    });
  });

  it("accepts a failed report without error text rather than risking a duplicate SMS", async () => {
    mocks.rpc.mockResolvedValue({ data: "recorded", error: null });
    const response = await result(authed(`http://localhost:3000/gateway/jobs/${JOB_ID}/result`, { status: "failed" }), params(JOB_ID));
    expect(response.status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith("gateway_report_result", {
      p_device_id: DEVICE.id, p_job_id: JOB_ID, p_status: "failed", p_error: null,
    });
  });

  it("returns 403 when another device holds the job", async () => {
    mocks.rpc.mockResolvedValue({ data: "forbidden", error: null });
    const response = await result(authed(`http://localhost:3000/gateway/jobs/${JOB_ID}/result`, { status: "sent" }), params(JOB_ID));
    expect(response.status).toBe(403);
  });

  it("returns 404 for an unknown job", async () => {
    mocks.rpc.mockResolvedValue({ data: "not_found", error: null });
    const response = await result(authed(`http://localhost:3000/gateway/jobs/${JOB_ID}/result`, { status: "sent" }), params(JOB_ID));
    expect(response.status).toBe(404);
  });

  it("treats a duplicate result for a finished job as success", async () => {
    mocks.rpc.mockResolvedValue({ data: "duplicate", error: null });
    const response = await result(authed(`http://localhost:3000/gateway/jobs/${JOB_ID}/result`, { status: "sent" }), params(JOB_ID));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
  });

  it("returns 404 for a job id that is not a uuid, without recording anything", async () => {
    const response = await result(authed("http://localhost:3000/gateway/jobs/not-a-job/result", { status: "sent" }), params("not-a-job"));
    expect(response.status).toBe(404);
    expect(mocks.rpc).not.toHaveBeenCalledWith("gateway_report_result", expect.anything());
  });

  it("rejects an unknown token with 401", async () => {
    mocks.deviceRow = null;
    const response = await result(authed(`http://localhost:3000/gateway/jobs/${JOB_ID}/result`, { status: "sent" }), params(JOB_ID));
    expect(response.status).toBe(401);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});
