import { describe, expect, it, vi } from "vitest";
import QRCode from "qrcode";
import jsQR from "jsqr";
import {
  buildQrPosterSvg,
  createPosterQrMatrix,
  qrPosterFilename,
  QR_POSTER_DEFAULT_DESIGN,
  QR_POSTER_DESIGNS,
  QR_POSTER_HEIGHT,
  QR_POSTER_LOGO_FRACTION,
  QR_POSTER_WIDTH,
  type QrPosterDesignId,
} from "@/lib/queue/qr-poster";

const publicUrl = "https://queuezero.vercel.app/q/doctor-consultation-0123456789abcdef0123456789abcdef";
const input = { businessName: "WEMA", queueName: "General consultation", publicUrl };
const designIds = QR_POSTER_DESIGNS.map((design) => design.id) as QrPosterDesignId[];

describe("poster designs", () => {
  it("offers the three approved designs with Clean card as the default", () => {
    expect(designIds).toEqual(["clean-card", "bold-poster", "premium-minimal"]);
    expect(QR_POSTER_DESIGNS.map((design) => design.name)).toEqual(["Clean card", "Bold poster", "Premium minimal"]);
    expect(QR_POSTER_DEFAULT_DESIGN).toBe("clean-card");
    expect(QR_POSTER_WIDTH).toBeGreaterThanOrEqual(1748);
    expect(QR_POSTER_HEIGHT).toBeGreaterThanOrEqual(2480);
  });

  it("derives poster filenames from the plain QR filename", () => {
    expect(qrPosterFilename("bold-poster", "turnmark-abc.png")).toBe("turnmark-abc-poster-bold-poster.png");
    expect(qrPosterFilename("clean-card", "turnmark-abc.png")).toBe("turnmark-abc-poster-clean-card.png");
  });
});

describe("poster QR code", () => {
  it("builds the matrix at error correction level H", () => {
    const expected = QRCode.create(publicUrl, { errorCorrectionLevel: "H" });
    const matrix = createPosterQrMatrix(publicUrl);
    expect(matrix.size).toBe(expected.modules.size);
    expect([...matrix.data]).toEqual([...expected.modules.data]);
    const medium = QRCode.create(publicUrl, { errorCorrectionLevel: "M" });
    expect(matrix.size).not.toBe(medium.modules.size);
  });

  it("still decodes to the exact join URL with the centre brand patch applied", () => {
    const matrix = createPosterQrMatrix(publicUrl);
    const scale = 12;
    const quiet = 4;
    const side = (matrix.size + quiet * 2) * scale;
    const pixels = new Uint8ClampedArray(side * side * 4);
    const paint = (x: number, y: number, w: number, h: number, [r, g, b]: [number, number, number]) => {
      for (let py = y; py < y + h; py++) {
        for (let px = x; px < x + w; px++) {
          const offset = (py * side + px) * 4;
          pixels[offset] = r;
          pixels[offset + 1] = g;
          pixels[offset + 2] = b;
          pixels[offset + 3] = 255;
        }
      }
    };
    paint(0, 0, side, side, [255, 255, 255]);
    for (let row = 0; row < matrix.size; row++) {
      for (let col = 0; col < matrix.size; col++) {
        if (matrix.data[row * matrix.size + col]) {
          paint((col + quiet) * scale, (row + quiet) * scale, scale, scale, [17, 19, 24]);
        }
      }
    }
    // Reproduce the poster overlay: a white patch at the logo fraction of the
    // box, with the orange brand square inside it.
    const patch = Math.round(side * QR_POSTER_LOGO_FRACTION);
    const patchStart = Math.round((side - patch) / 2);
    paint(patchStart, patchStart, patch, patch, [255, 255, 255]);
    const mark = Math.round(patch * 0.82);
    const markStart = Math.round((side - mark) / 2);
    paint(markStart, markStart, mark, mark, [255, 107, 43]);
    const decoded = jsQR(pixels, side, side);
    expect(decoded?.data).toBe(publicUrl);
  });
});

describe("poster SVG output", () => {
  it.each(designIds)("embeds the exact join URL and the real names for %s", (designId) => {
    const create = vi.spyOn(QRCode, "create");
    const svg = buildQrPosterSvg(designId, input);
    expect(create).toHaveBeenCalledWith(publicUrl, { errorCorrectionLevel: "H" });
    expect(svg).toContain(publicUrl);
    expect(svg).toContain("WEMA");
    expect(svg).toContain("General consultation");
    expect(svg).toContain(`width="${QR_POSTER_WIDTH}"`);
    expect(svg).toContain(`height="${QR_POSTER_HEIGHT}"`);
    expect(svg).toContain("People flow better with TuRnMaRk");
  });

  it.each(designIds)("escapes business controlled text for %s", (designId) => {
    const svg = buildQrPosterSvg(designId, { ...input, businessName: 'A & B <Clinic "One">' });
    // Premium minimal renders the business name in uppercase by design.
    const expected = designId === "premium-minimal"
      ? "A &amp; B &lt;CLINIC &quot;ONE&quot;&gt;"
      : "A &amp; B &lt;Clinic &quot;One&quot;&gt;";
    expect(svg).toContain(expected);
    expect(svg).not.toContain("<Clinic");
    expect(svg).not.toContain("<CLINIC");
  });
});
