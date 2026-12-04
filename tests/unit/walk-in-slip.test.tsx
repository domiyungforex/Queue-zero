import { describe, expect, it, vi } from "vitest";
import { renderToString } from "react-dom/server";
import { WalkInSlip } from "@/components/queue/walk-in-slip";
import { AnalyticsView } from "@/components/dashboard/analytics-view";
import type { WalkInTicket } from "@/lib/validation/walk-in";
import type { BusinessMetrics } from "@/lib/validation/operations";

const ticket: WalkInTicket = {
  ticket_id: "f1000000-0000-4000-8000-000000000003",
  public_token: "f1000000-0000-4000-8000-000000000004",
  display_number: "A042",
  customer_name: null,
  business_name: "Wema Bank — Ifo",
  queue_name: "Customer Service",
  service_name: "Account Enquiries",
  joined_at: "2026-12-04T10:15:00.000Z",
  people_ahead: 3,
};

describe("walk-in slip", () => {
  it("shows the number very large with organisation, service and time", () => {
    const html = renderToString(<WalkInSlip ticket={ticket} onAddAnother={vi.fn()} onDone={vi.fn()} />);
    expect(html).toContain("slip-number");
    expect(html).toContain("A042");
    expect(html).toContain("Wema Bank — Ifo");
    expect(html).toContain("Account Enquiries");
    expect(html).toContain("3 ahead");
    expect(html).toContain("Print slip");
    expect(html).toContain("listen for your number");
  });
  it("shows the visitor name when staff entered one", () => {
    const html = renderToString(<WalkInSlip ticket={{ ...ticket, customer_name: "Mama Ngozi", people_ahead: 0 }} onAddAnother={vi.fn()} onDone={vi.fn()} />);
    expect(html).toContain("Mama Ngozi");
    expect(html).not.toContain("ahead");
  });
});

describe("analytics customer mix", () => {
  const metrics: BusinessMetrics = {
    timezone: "Africa/Lagos", days: 7, waiting: 1, serving: 1,
    joins: 10, joins_today: 4, self_serve_joins: 7, assisted_joins: 3,
    completed: 6, completed_today: 2, no_shows: 1, cancelled: 0,
    average_wait_seconds: 600, average_service_seconds: 300,
    daily: [{ date: "2026-12-04", joins: 4, average_wait_seconds: 600 }],
    hourly: [{ hour: 9, joins: 4 }],
  };
  it("splits joins into self-serve and assisted counts", () => {
    const html = renderToString(<AnalyticsView metrics={metrics} />);
    expect(html).toContain("Self-serve joins");
    expect(html).toContain("Assisted joins (staff-added)");
    expect(html).toContain(">7<");
    expect(html).toContain(">3<");
  });
});
