import { describe, expect, it } from "vitest";
import { assessAttendanceLocation, geolocationFailureMessage, haversineMeters } from "@/lib/school/location";

describe("attendance location", () => {
  it("measures a zero distance for the same point", () => {
    expect(haversineMeters(6.5244, 3.3792, 6.5244, 3.3792)).toBe(0);
  });

  it("accepts a reading inside the configured radius", () => {
    const result = assessAttendanceLocation({
      sessionLatitude: 6.5244,
      sessionLongitude: 3.3792,
      radiusMeters: 100,
      latitude: 6.52445,
      longitude: 3.3792,
      accuracyMeters: 20,
    });
    expect(result.status).toBe("WITHIN_RADIUS");
    expect(result.verified).toBe(true);
    expect(result.distanceMeters).toBeLessThan(100);
  });

  it("rejects a reading outside the radius without calling it verified", () => {
    const result = assessAttendanceLocation({
      sessionLatitude: 6.5244,
      sessionLongitude: 3.3792,
      radiusMeters: 100,
      latitude: 6.54,
      longitude: 3.3792,
      accuracyMeters: 15,
    });
    expect(result.status).toBe("OUTSIDE_RADIUS");
    expect(result.verified).toBe(false);
  });

  it("does not invent coordinates when capture fails", () => {
    const result = assessAttendanceLocation({ sessionLatitude: 6.5, sessionLongitude: 3.3, radiusMeters: 80 });
    expect(result.status).toBe("UNAVAILABLE");
    expect(result.verified).toBe(false);
    expect(result.distanceMeters).toBeNull();
  });

  it("labels an optional session instead of pretending it was verified", () => {
    expect(assessAttendanceLocation({}).status).toBe("NOT_REQUIRED");
  });

  it("refuses a reading that is too inaccurate to trust", () => {
    const result = assessAttendanceLocation({
      sessionLatitude: 6.5244,
      sessionLongitude: 3.3792,
      radiusMeters: 100,
      latitude: 6.5244,
      longitude: 3.3792,
      accuracyMeters: 2500,
    });
    expect(result.status).toBe("INACCURATE");
    expect(result.verified).toBe(false);
  });

  it("credits the fix accuracy when a drifting fix at the pin reads just outside", () => {
    // Fix point is about 130 m from the session pin with ±120 m accuracy, so the
    // student may be as close as 10 m away. The raw point alone would fail.
    const result = assessAttendanceLocation({
      sessionLatitude: 6.5244,
      sessionLongitude: 3.3792,
      radiusMeters: 100,
      latitude: 6.525568,
      longitude: 3.3792,
      accuracyMeters: 120,
    });
    expect(result.status).toBe("WITHIN_RADIUS");
    expect(result.verified).toBe(true);
    expect(result.distanceMeters).toBeGreaterThan(100);
  });

  it("still rejects a genuinely remote reading with a precise fix", () => {
    const result = assessAttendanceLocation({
      sessionLatitude: 6.5244,
      sessionLongitude: 3.3792,
      radiusMeters: 100,
      latitude: 6.5694,
      longitude: 3.3792,
      accuracyMeters: 15,
    });
    expect(result.status).toBe("OUTSIDE_RADIUS");
    expect(result.verified).toBe(false);
  });

  it("calls a far fix with huge accuracy inaccurate instead of inside", () => {
    const result = assessAttendanceLocation({
      sessionLatitude: 6.5244,
      sessionLongitude: 3.3792,
      radiusMeters: 100,
      latitude: 6.5424,
      longitude: 3.3792,
      accuracyMeters: 2500,
    });
    expect(result.status).toBe("INACCURATE");
    expect(result.verified).toBe(false);
  });

  it("does not place a student outside when the accuracy is wider than the zone", () => {
    // About 500 m away with ±150 m accuracy: the accuracy circle cannot reach
    // the 100 m zone, but the reading is too imprecise to call it outside.
    const result = assessAttendanceLocation({
      sessionLatitude: 6.5244,
      sessionLongitude: 3.3792,
      radiusMeters: 100,
      latitude: 6.5289,
      longitude: 3.3792,
      accuracyMeters: 150,
    });
    expect(result.status).toBe("INACCURATE");
    expect(result.verified).toBe(false);
  });

  it("accepts a reading whose nearest possible position is exactly on the radius", () => {
    const result = assessAttendanceLocation({
      sessionLatitude: 6.5244,
      sessionLongitude: 3.3792,
      radiusMeters: 100,
      latitude: 6.525748,
      longitude: 3.3792,
      accuracyMeters: 50,
    });
    expect(result.status).toBe("WITHIN_RADIUS");
    expect(result.verified).toBe(true);
  });

  it("explains a denied permission", () => {
    expect(geolocationFailureMessage(1)).toMatch(/denied/i);
  });
});
