// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SectorDemos } from "@/components/marketing/sector-demos";

function stubMatchMedia({ reduced = false } = {}) {
  vi.stubGlobal(
    "matchMedia",
    (query: string) =>
      ({
        matches: reduced && query.includes("prefers-reduced-motion"),
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList,
  );
}

beforeEach(() => {
  stubMatchMedia();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("SectorDemos", () => {
  it("renders all six sector tabs with Bank active by default", () => {
    render(<SectorDemos />);
    for (const label of ["Bank", "Clinic", "School", "Government", "Events", "Business"]) {
      expect(screen.getByRole("tab", { name: new RegExp(label) })).toBeTruthy();
    }
    expect(screen.getByRole("tab", { name: /Bank/ }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText("The old way")).toBeTruthy();
    expect(screen.getByText("Every customer in order — including the ones without smartphones.")).toBeTruthy();
    expect(screen.getByRole("link", { name: /Bring TuRnMaRk to your branch/ }).getAttribute("href")).toBe("/sign-up");
  });

  it("switches the whole demo when another sector tab is clicked", () => {
    render(<SectorDemos />);
    fireEvent.click(screen.getByRole("tab", { name: /Clinic/ }));
    expect(screen.getByRole("tab", { name: /Clinic/ }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText("Patients rest. The queue moves itself.")).toBeTruthy();
    expect(screen.getByText(/never collects medical records/)).toBeTruthy();
    expect(screen.queryByText("Every customer in order — including the ones without smartphones.")).toBeNull();
  });

  it("jumps straight to the call beat from the step controls", () => {
    render(<SectorDemos />);
    fireEvent.click(screen.getByRole("button", { name: "Step 5: The call reaches everyone" }));
    expect(screen.getByText("The call reaches everyone")).toBeTruthy();
    expect(screen.getByText("Call Next")).toBeTruthy();
    expect(screen.getByText(/SMS:/)).toBeTruthy();
    expect(screen.getByText("NOW SERVING")).toBeTruthy();
  });

  it("renders the flashing phone as an icon, not an empty box", () => {
    render(<SectorDemos />);
    fireEvent.click(screen.getByRole("button", { name: "Step 5: The call reaches everyone" }));
    const item = screen.getByText((_, el) => el?.tagName === "LI" && !!el.textContent?.includes("The small phone flashes"));
    expect(item.querySelectorAll("svg").length).toBeGreaterThanOrEqual(2);
    expect(item.querySelector("span:empty")).toBeNull();
  });

  it("autoplays through beats and stops when paused", () => {
    vi.useFakeTimers();
    render(<SectorDemos />);
    expect(screen.getByText("The old way")).toBeTruthy();
    act(() => { vi.advanceTimersByTime(3000); });
    expect(screen.getByText("Join from anywhere")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Pause demo" }));
    act(() => { vi.advanceTimersByTime(9000); });
    expect(screen.getByText("Join from anywhere")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Restart demo" }));
    expect(screen.getByText("The old way")).toBeTruthy();
  });

  it("does not autoplay when the user prefers reduced motion", () => {
    stubMatchMedia({ reduced: true });
    vi.useFakeTimers();
    render(<SectorDemos />);
    act(() => { vi.advanceTimersByTime(12000); });
    expect(screen.getByText("The old way")).toBeTruthy();
  });

  it("school tab runs the queue, then attendance and assignment beats, with the OOU usage note", () => {
    render(<SectorDemos />);
    fireEvent.click(screen.getByRole("tab", { name: /School/ }));
    expect(screen.getByText(/In daily use by lecturers at OOU — 1,172 attendance check-ins recorded so far/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Step 6: Same class, same system" }));
    expect(screen.getByText("Class session is open")).toBeTruthy();
    expect(screen.getAllByText("checked in")).toHaveLength(5);
    fireEvent.click(screen.getByRole("button", { name: "Step 7: And after class" }));
    expect(screen.getByText("Week 4 assignment")).toBeTruthy();
    expect(screen.getByText("Attendance, assignments and queues — one system.")).toBeTruthy();
  });

  it("government tab leads with the assisted desk door before the phone door", () => {
    render(<SectorDemos />);
    fireEvent.click(screen.getByRole("tab", { name: /Government/ }));
    fireEvent.click(screen.getByRole("button", { name: "Step 2: The desk door, first" }));
    expect(screen.getByText("Add walk-in")).toBeTruthy();
    expect(screen.getByText("No tout, no connection — just your number.")).toBeTruthy();
  });
});
