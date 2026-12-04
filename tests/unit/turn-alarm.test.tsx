// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TurnAlarm } from "@/components/customer/turn-alarm";

class FakeOscillator {
  type = "sine";
  frequency = { value: 0 };
  connect = vi.fn();
  start = vi.fn();
  stop = vi.fn();
}
class FakeGain {
  gain = { value: 0, setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() };
  connect = vi.fn();
}
class FakeAudioContext {
  static instances: FakeAudioContext[] = [];
  // Models the browser rule: resume() only unlocks sound after a user
  // gesture; tests set this flag as part of simulating the tap.
  static unlockAllowed = false;
  state: string = "suspended";
  currentTime = 0;
  destination = {};
  oscillators: FakeOscillator[] = [];
  constructor() { FakeAudioContext.instances.push(this); }
  resume = vi.fn(async () => { if (FakeAudioContext.unlockAllowed) this.state = "running"; });
  createOscillator() { const osc = new FakeOscillator(); this.oscillators.push(osc); return osc; }
  createGain() { return new FakeGain(); }
}

const vibrate = vi.fn(() => true);
const props = { displayNumber: "A042", queueName: "Counter 3", businessName: "Wema Bank" };

beforeEach(() => {
  FakeAudioContext.instances = [];
  FakeAudioContext.unlockAllowed = false;
  vibrate.mockClear();
  vi.stubGlobal("AudioContext", FakeAudioContext);
  Object.defineProperty(navigator, "vibrate", { value: vibrate, configurable: true });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("TurnAlarm", () => {
  it("shows the honest enable prompt while sound is locked, including the iPhone instruction", () => {
    render(<TurnAlarm status="waiting" {...props} />);
    expect(screen.getByRole("button", { name: /Enable turn alarm/ })).toBeTruthy();
    expect(screen.getByText(/Sound needs one tap on this page/)).toBeTruthy();
    expect(screen.getByText(/On iPhone, web pages cannot vibrate/)).toBeTruthy();
    expect(screen.queryByText(/Alarm on/)).toBeNull();
  });

  it("arms the alarm from the enable button once the browser allows sound", async () => {
    render(<TurnAlarm status="waiting" {...props} />);
    FakeAudioContext.unlockAllowed = true; // the click below is the gesture
    fireEvent.click(screen.getByRole("button", { name: /Enable turn alarm/ }));
    await waitFor(() => expect(screen.getByText(/Alarm on — keep this page open/)).toBeTruthy());
    expect(screen.queryByRole("button", { name: /Enable turn alarm/ })).toBeNull();
  });

  it("arms the alarm from any natural tap on the page (the join-flow tap pattern)", async () => {
    render(<TurnAlarm status="waiting" {...props} />);
    FakeAudioContext.unlockAllowed = true; // the tap below is the gesture
    await act(async () => { fireEvent.pointerDown(document.body); });
    await waitFor(() => expect(screen.getByText(/Alarm on — keep this page open/)).toBeTruthy());
  });

  it("rings, vibrates and flashes on CALLED, and stops when the customer acknowledges", async () => {
    const { rerender } = render(<TurnAlarm status="waiting" {...props} />);
    FakeAudioContext.unlockAllowed = true; // the click below is the gesture
    fireEvent.click(screen.getByRole("button", { name: /Enable turn alarm/ }));
    await waitFor(() => expect(screen.getByText(/Alarm on/)).toBeTruthy());
    vibrate.mockClear();
    rerender(<TurnAlarm status="serving" {...props} />);
    expect(screen.getByText("IT’S YOUR TURN")).toBeTruthy();
    expect(screen.getByText("A042")).toBeTruthy();
    expect(screen.getByText(/Please go to Counter 3 now/)).toBeTruthy();
    expect(vibrate).toHaveBeenCalledWith([500, 250, 500, 250, 500]);
    const context = FakeAudioContext.instances[0];
    expect(context.oscillators.length).toBeGreaterThan(0);
    expect(context.oscillators[0].start).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /I’m coming/ }));
    expect(screen.queryByText("IT’S YOUR TURN")).toBeNull();
    expect(vibrate).toHaveBeenCalledWith(0);
    expect(screen.getByText(/Alarm stopped — please proceed to Counter 3/)).toBeTruthy();
  });

  it("still flashes and vibrates when called with sound locked — never claims the alarm is armed", () => {
    render(<TurnAlarm status="serving" {...props} />);
    expect(screen.getByText("IT’S YOUR TURN")).toBeTruthy();
    expect(vibrate).toHaveBeenCalledWith([500, 250, 500, 250, 500]);
    expect(FakeAudioContext.instances.every((c) => c.oscillators.length === 0)).toBe(true);
    expect(screen.getByRole("button", { name: /Turn sound on/ })).toBeTruthy();
    expect(screen.queryByText(/Alarm on —/)).toBeNull();
  });

  it("stops ringing when the ticket leaves the called state", () => {
    const { rerender } = render(<TurnAlarm status="serving" {...props} />);
    expect(screen.getByText("IT’S YOUR TURN")).toBeTruthy();
    rerender(<TurnAlarm status="completed" {...props} />);
    expect(screen.queryByText("IT’S YOUR TURN")).toBeNull();
    expect(vibrate).toHaveBeenCalledWith(0);
  });

  it("re-rings on a fresh call after an earlier acknowledgement", async () => {
    const { rerender } = render(<TurnAlarm status="serving" {...props} />);
    fireEvent.click(screen.getByRole("button", { name: /I’m coming/ }));
    expect(screen.queryByText("IT’S YOUR TURN")).toBeNull();
    rerender(<TurnAlarm status="waiting" {...props} />);
    rerender(<TurnAlarm status="serving" {...props} />);
    expect(screen.getByText("IT’S YOUR TURN")).toBeTruthy();
  });
});
