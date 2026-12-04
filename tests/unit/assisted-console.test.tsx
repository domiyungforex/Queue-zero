// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { QueueConsole } from "@/lib/validation/operations";
const mocks = vi.hoisted(() => ({ operation: vi.fn(), useLive: vi.fn(), addWalkIn: vi.fn() }));
vi.mock("@/app/dashboard/queues/[queueId]/actions", () => ({ runQueueOperation: mocks.operation }));
vi.mock("@/app/dashboard/queues/[queueId]/walk-in-actions", () => ({ addWalkInTicket: mocks.addWalkIn }));
vi.mock("@/lib/realtime/use-live", () => ({ useLive: mocks.useLive }));
import { StaffConsole } from "@/components/queue/staff-console";

const initial: QueueConsole = {
  queue_id: "ab000000-0000-4000-8000-000000000001", name: "Test queue", slug: "test-queue",
  status: "open", average_service_seconds: 300, warning_threshold: 3,
  business_name: "Test Business", service_name: "Customer Service",
  waiting: [], serving: null, served_today: 0, no_shows_today: 0,
};
const slipTicket = {
  ticket_id: "ab000000-0000-4000-8000-000000000009", public_token: "ab000000-0000-4000-8000-000000000010",
  display_number: "A007", customer_name: null, business_name: "Test Business",
  queue_name: "Test queue", service_name: "Customer Service",
  joined_at: "2026-12-04T10:15:00.000Z", people_ahead: 0,
};

beforeEach(() => { sessionStorage.clear(); localStorage.clear(); mocks.useLive.mockReturnValue(true); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("adds a number-only walk-in and shows the paper slip", async () => {
  mocks.addWalkIn.mockResolvedValue({ ok: true, ticket: slipTicket });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ ...initial, waiting: [{ id: slipTicket.ticket_id, display_number: "A007", customer_name: "Walk-in", status: "waiting", source: "assisted", assistance_priority: false }] }))));
  render(<StaffConsole initial={initial} manager phoneAlertsConfigured />);
  fireEvent.click(screen.getByRole("button", { name: /Add walk-in/ }));
  fireEvent.click(screen.getByRole("button", { name: "Add to queue" }));
  await waitFor(() => expect(screen.getByText("Your number")).toBeTruthy());
  expect(screen.getAllByText("A007").length).toBeGreaterThanOrEqual(1);
  expect(mocks.addWalkIn).toHaveBeenCalledWith(expect.objectContaining({
    queueId: initial.queue_id, customerName: undefined, phone: undefined, assistancePriority: false,
  }));
  expect(screen.getByText("Your number")).toBeTruthy();
  expect(screen.getByRole("button", { name: /Print slip/ })).toBeTruthy();
});

it("passes the name, phone and assistance marker through when staff enter them", async () => {
  mocks.addWalkIn.mockResolvedValue({ ok: true, ticket: { ...slipTicket, customer_name: "Mama Ngozi" } });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify(initial))));
  render(<StaffConsole initial={initial} manager phoneAlertsConfigured />);
  fireEvent.click(screen.getByRole("button", { name: /Add walk-in/ }));
  fireEvent.change(screen.getByLabelText(/First name/), { target: { value: "Mama Ngozi" } });
  fireEvent.change(screen.getByLabelText(/Phone number/), { target: { value: "+2348012345678" } });
  fireEvent.click(screen.getByLabelText(/Needs extra time or assistance/));
  fireEvent.click(screen.getByRole("button", { name: "Add to queue" }));
  await waitFor(() => expect(mocks.addWalkIn).toHaveBeenCalledWith(expect.objectContaining({
    customerName: "Mama Ngozi", phone: "+2348012345678", assistancePriority: true,
  })));
});

it("shows the honest reason when the walk-in is refused and keeps the form open", async () => {
  mocks.addWalkIn.mockResolvedValue({ ok: false, code: "queue_closed", message: "The queue is not open. Open the queue before adding a walk-in." });
  render(<StaffConsole initial={initial} manager phoneAlertsConfigured />);
  fireEvent.click(screen.getByRole("button", { name: /Add walk-in/ }));
  fireEvent.click(screen.getByRole("button", { name: "Add to queue" }));
  await waitFor(() => expect(screen.getByText(/queue is not open/i)).toBeTruthy());
  expect(screen.queryByText("Your number")).toBeNull();
});

it("warns once that phone alerts are not configured, and remembers the dismissal", async () => {
  render(<StaffConsole initial={initial} manager phoneAlertsConfigured={false} />);
  await waitFor(() => expect(screen.getByText(/SMS phone alerts are not connected for this workspace yet/)).toBeTruthy());
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
  expect(screen.queryByText(/SMS phone alerts are not connected for this workspace yet/)).toBeNull();
  cleanup();
  render(<StaffConsole initial={initial} manager phoneAlertsConfigured={false} />);
  expect(screen.queryByText(/SMS phone alerts are not connected for this workspace yet/)).toBeNull();
});
