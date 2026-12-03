export type CapturedLocationFix = {
  latitude: number;
  longitude: number;
  accuracy: number;
  capturedAt: string;
};

// A fix at or under this accuracy is good enough to stop sampling early.
const GOOD_ENOUGH_ACCURACY_METERS = 25;

/**
 * Samples the device location for up to `sampleMs` and resolves with the fix
 * that has the smallest accuracy reading. A single getCurrentPosition call
 * often returns the first, drifting fix a phone produces indoors; watching
 * briefly lets a sharper fix replace it. Rejects with the last
 * GeolocationPositionError when no fix arrives, so callers can keep mapping
 * error codes to guidance, or with a plain Error when location is unavailable
 * for a non-position reason (insecure context, no geolocation support).
 */
export function captureBestLocationFix(sampleMs = 6000): Promise<CapturedLocationFix> {
  return new Promise((resolve, reject) => {
    if (typeof window === "undefined" || !window.isSecureContext) {
      reject(new Error("Location can only be read on a secure connection. Open this page over HTTPS and try again."));
      return;
    }
    if (!navigator.geolocation) {
      reject(new Error("This browser does not support GPS location. Try Chrome or Safari on the phone you are attending with."));
      return;
    }
    if (typeof navigator.geolocation.watchPosition !== "function") {
      // No watch support (older browsers): a single fix is all we can take.
      // The raw error is passed through so callers still see its code.
      navigator.geolocation.getCurrentPosition(
        (pos) =>
          resolve({
            latitude: pos.coords.latitude,
            longitude: pos.coords.longitude,
            accuracy: pos.coords.accuracy,
            capturedAt: new Date(pos.timestamp || Date.now()).toISOString(),
          }),
        (error) => reject(error),
        { enableHighAccuracy: true, maximumAge: 0, timeout: sampleMs + 10000 },
      );
      return;
    }
    let best: CapturedLocationFix | null = null;
    let lastError: GeolocationPositionError | null = null;
    let settled = false;
    let watchId = -1;
    const finish = () => {
      if (settled) return;
      settled = true;
      if (watchId >= 0) navigator.geolocation.clearWatch(watchId);
      const chosen = best;
      if (chosen) resolve(chosen);
      else reject(lastError ?? new Error("This browser could not read a GPS location."));
    };
    watchId = navigator.geolocation.watchPosition(
      (pos) => {
        const fix: CapturedLocationFix = {
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
          accuracy: pos.coords.accuracy,
          capturedAt: new Date(pos.timestamp || Date.now()).toISOString(),
        };
        if (!best || fix.accuracy < best.accuracy) best = fix;
        if (fix.accuracy <= GOOD_ENOUGH_ACCURACY_METERS) finish();
      },
      (error) => {
        lastError = error;
        // Permission denied will not change while waiting; fail fast.
        if (error.code === 1) finish();
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: sampleMs + 10000 },
    );
    window.setTimeout(finish, sampleMs);
  });
}
