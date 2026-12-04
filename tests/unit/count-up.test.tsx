// @vitest-environment jsdom
import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CountUp } from "@/components/ui/count-up";

function stubMotion({ reduced = false } = {}) {
  const callbacks: FrameRequestCallback[] = [];
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    callbacks.push(callback);
    return callbacks.length;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {});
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
  return callbacks;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("CountUp", () => {
  it("renders the final value immediately, before any animation frame", () => {
    stubMotion();
    render(<CountUp value={1234} />);
    expect(screen.getByText("1,234")).toBeTruthy();
  });

  it("replays from zero and lands on the final value", () => {
    const callbacks = stubMotion();
    render(<CountUp value={100} duration={1000} />);
    expect(callbacks.length).toBeGreaterThan(0);
    const start = performance.now();
    act(() => callbacks[0](start));
    expect(screen.getByText("0")).toBeTruthy();
    act(() => callbacks[callbacks.length - 1](start + 1000));
    expect(screen.getByText("100")).toBeTruthy();
  });

  it("does not animate when the user prefers reduced motion", () => {
    const callbacks = stubMotion({ reduced: true });
    render(<CountUp value={42} />);
    expect(callbacks).toHaveLength(0);
    expect(screen.getByText("42")).toBeTruthy();
  });
});
