import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { createJoinSupabaseClient } from "@/lib/db/join-server";
import { decodeAttendancePhoto } from "@/lib/school/photo-quality";
import { attendanceObjectKey } from "@/lib/storage/keys";
import { storePrivateImage } from "@/lib/storage/store-image";
import { attendanceSecret } from "@/lib/qr/secret";
import { validateAttendanceToken, ExpiredAttendanceQr } from "@/lib/qr/validation";
import { checkRateLimit, clientIpFromRequest } from "@/lib/security/rate-limit";

export const runtime = "nodejs";
export const maxDuration = 30;

const headers = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};

const bodySchema = z.object({
  token: z.string().min(10),
  nonce: z.string().uuid(),
  photo: z.string().min(100).max(3_000_000), // base64 data URL
  // Present when the photograph was captured on the device for an offline
  // check-in and is only being uploaded when the phone found a network.
  capturedAt: z.string().min(10).max(40).optional(),
});

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ classId: string }> }
) {
  try {
    // A whole class behind one school network shares a single public IP, so
    // a low per-IP cap blocked every student after the first few uploads.
    // The per-IP limit is now only a high safety ceiling; the real throttle
    // is the attendance device cookie, where 10 uploads a minute is far
    // above the one or two selfies a single student sends per check-in.
    const ip = clientIpFromRequest(request);
    const ipRate = checkRateLimit(`photo:ip:${ip}`, { limit: 600, windowMs: 60_000 });
    if (!ipRate.allowed) {
      return NextResponse.json(
        { error: "Too many upload attempts. Please wait a moment and try again." },
        { status: 429, headers: { ...headers, "Retry-After": String(ipRate.retryAfterSeconds) } },
      );
    }
    const deviceId = request.cookies.get("turnmark-attendance-device")?.value;
    if (deviceId) {
      const deviceRate = checkRateLimit(`photo:device:${deviceId}`, { limit: 10, windowMs: 60_000 });
      if (!deviceRate.allowed) {
        return NextResponse.json(
          { error: "Too many upload attempts from this device. Please wait a moment and try again." },
          { status: 429, headers: { ...headers, "Retry-After": String(deviceRate.retryAfterSeconds) } },
        );
      }
    }

    const { classId } = await params;
    if (!z.uuid().safeParse(classId).success) {
      return NextResponse.json({ error: "Invalid request" }, { status: 400, headers });
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: "Invalid request body" }, { status: 400, headers });
    }

    const parsed = bodySchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid upload data" }, { status: 400, headers });
    }

    // Validate the attendance token - ensures the class is real and open.
    // An upload for an offline-captured check-in arrives after the QR has
    // expired, so its signature is verified but the expiry is waived; the
    // attendance record call remains the authority on the capture window.
    const offlineCapture = Boolean(parsed.data.capturedAt);
    let orgId: string;
    let sessionId: string;
    try {
      const token = validateAttendanceToken(parsed.data.token, attendanceSecret(), { allowExpiredReplay: offlineCapture });
      orgId = token.organization_id;
      sessionId = token.session_id;
    } catch (err) {
      if (err instanceof ExpiredAttendanceQr) {
        return NextResponse.json({ error: "Attendance session is closed." }, { status: 410, headers });
      }
      return NextResponse.json({ error: "Invalid attendance token." }, { status: 401, headers });
    }

    if (sessionId !== classId) {
      return NextResponse.json({ error: "Token does not match this class." }, { status: 403, headers });
    }

    const photo = decodeAttendancePhoto(parsed.data.photo);
    if (!photo.ok) {
      const status = photo.message.includes("450") ? 413 : 400;
      return NextResponse.json({ error: photo.message }, { status, headers });
    }

    let fileName: string;
    try {
      // A fresh id per upload: the nonce is shared by every student who
      // scans this session's QR, so keying the object by it overwrote
      // each photograph with the next student's snap.
      fileName = attendanceObjectKey(orgId, classId, crypto.randomUUID(), photo.ext);
    } catch {
      return NextResponse.json({ error: "Invalid upload data" }, { status: 400, headers });
    }

    const db = createJoinSupabaseClient();

    // Verify the class is open and nonce is valid via the SECURITY DEFINER RPC
    // (direct SELECT on attendance_qr_nonces is revoked from service_role by RLS hardening).
    const { data: sessionInfo, error: sessionErr } = await db.rpc("school_public_class", {
      p_organization_id: orgId,
      p_class_id: classId,
      p_nonce: parsed.data.nonce,
    });

    if (sessionErr) {
      return NextResponse.json(
        { error: "Unable to verify attendance session right now. Please try again." },
        { status: 503, headers },
      );
    }

    const sessionOpen =
      sessionInfo &&
      typeof sessionInfo === "object" &&
      "open" in sessionInfo &&
      (sessionInfo as { open?: unknown }).open === true;

    if (!sessionOpen && !offlineCapture) {
      return NextResponse.json(
        { error: "Attendance session is closed or QR has expired." },
        { status: 410, headers },
      );
    }

    if (!sessionInfo && offlineCapture) {
      // The public class lookup joins on the QR nonce, so no row means the
      // session or nonce does not exist: there is nothing to attach the
      // photograph to, and retrying cannot change that.
      return NextResponse.json(
        { error: "This attendance session could not be found." },
        { status: 410, headers },
      );
    }

    const stored = await storePrivateImage(db, { key: fileName, body: photo.buffer, type: photo.mime });
    if (!stored.ok) {
      return NextResponse.json({ error: "Photo storage is unavailable. Attendance can still be recorded without a stored selfie." }, { status: 503, headers });
    }

    return NextResponse.json({ path: stored.key }, { status: 200, headers });
  } catch {
    return NextResponse.json({ error: "Photo upload failed." }, { status: 500, headers });
  }
}
