import QRCode from "qrcode";

/**
 * Branded, print-ready QR poster templates.
 *
 * A poster is built as a self-contained SVG string (pure and unit-testable);
 * the browser rasterises it to a PNG at print resolution on download
 * (see lib/queue/qr-poster-client.ts). The QR always encodes the queue's real
 * public join URL at error correction level H, so the centred brand mark,
 * kept to about 20 percent of the QR width, never blocks a scan. A clean
 * four-module quiet zone is drawn inside the QR box on every template.
 */

export const QR_POSTER_WIDTH = 1748;
export const QR_POSTER_HEIGHT = 2480;

/** Width of the centre brand patch as a fraction of the QR box width. */
export const QR_POSTER_LOGO_FRACTION = 0.2;

const QUIET_MODULES = 4;
const FONT_STACK = "'Sora Variable', Sora, Arial, sans-serif";

export const QR_POSTER_COLORS = {
  orange: "#ff6b2b",
  coral: "#ff4765",
  cream: "#fffaf7",
  ink: "#111318",
  peach: "#ffe9df",
  white: "#ffffff",
} as const;

export type QrPosterDesignId = "clean-card" | "bold-poster" | "premium-minimal";

export type QrPosterDesign = { id: QrPosterDesignId; name: string; description: string };

export const QR_POSTER_DESIGNS: QrPosterDesign[] = [
  { id: "clean-card", name: "Clean card", description: "Cream card for counters and desks." },
  { id: "bold-poster", name: "Bold poster", description: "Dark poster for walls and entrances." },
  { id: "premium-minimal", name: "Premium minimal", description: "Quiet white design for offices and clinics." },
];

export const QR_POSTER_DEFAULT_DESIGN: QrPosterDesignId = "clean-card";

export type QrPosterInput = { businessName: string; queueName: string; publicUrl: string };

export type PosterQrMatrix = { size: number; data: Uint8Array };

/** The exact QR the posters draw: the real join URL, error correction level H. */
export function createPosterQrMatrix(publicUrl: string): PosterQrMatrix {
  const qr = QRCode.create(publicUrl, { errorCorrectionLevel: "H" });
  return { size: qr.modules.size, data: qr.modules.data };
}

/** Download filename for a poster, derived from the plain QR artifact filename. */
export function qrPosterFilename(designId: QrPosterDesignId, baseFilename: string): string {
  return `${baseFilename.replace(/\.png$/i, "")}-poster-${designId}.png`;
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Estimated rendered width of a line of Sora at the given size and weight. */
function estimateWidth(text: string, size: number, factor: number, letterSpacing = 0): number {
  return text.length * factor * size + Math.max(0, text.length - 1) * letterSpacing;
}

/** Shrink a font size until the line fits the available width. */
function fitSize(text: string, baseSize: number, maxWidth: number, factor: number, letterSpacing = 0, minSize = 38): number {
  const width = estimateWidth(text, baseSize, factor, letterSpacing);
  if (width <= maxWidth) return baseSize;
  return Math.max(minSize, Math.floor(baseSize * (maxWidth / width)));
}

type TextOptions = {
  size: number;
  weight: number;
  fill: string;
  anchor?: "middle" | "start";
  letterSpacing?: number;
  factor?: number;
  maxWidth?: number;
};

function text(x: number, y: number, value: string, options: TextOptions): string {
  const size = options.maxWidth
    ? fitSize(value, options.size, options.maxWidth, options.factor ?? 0.58, options.letterSpacing ?? 0)
    : options.size;
  const spacing = options.letterSpacing ? ` letter-spacing="${options.letterSpacing}"` : "";
  return `<text x="${round(x)}" y="${round(y)}" text-anchor="${options.anchor ?? "middle"}" font-family="${FONT_STACK}" font-size="${size}" font-weight="${options.weight}" fill="${options.fill}"${spacing}>${escapeXml(value)}</text>`;
}

/** QR modules as one filled path, including the quiet zone inside the box. */
function qrPath(matrix: PosterQrMatrix, x: number, y: number, size: number, fill: string): string {
  const total = matrix.size + QUIET_MODULES * 2;
  const unit = size / total;
  let d = "";
  for (let row = 0; row < matrix.size; row++) {
    for (let col = 0; col < matrix.size; col++) {
      if (!matrix.data[row * matrix.size + col]) continue;
      const px = x + (col + QUIET_MODULES) * unit;
      const py = y + (row + QUIET_MODULES) * unit;
      d += `M${round(px)} ${round(py)}h${round(unit)}v${round(unit)}h${round(-unit)}Z`;
    }
  }
  return `<path d="${d}" fill="${fill}"/>`;
}

/** A white ticket glyph path inside a box of the given width and height. */
function ticketPath(width: number, height: number): string {
  const r = height * 0.2;
  const notch = height * 0.17;
  const mid = height / 2;
  return [
    `M${round(r)} 0`,
    `H${round(width - r)}`,
    `Q${width} 0 ${width} ${round(r)}`,
    `V${round(mid - notch)}`,
    `A${round(notch)} ${round(notch)} 0 0 0 ${width} ${round(mid + notch)}`,
    `V${round(height - r)}`,
    `Q${width} ${height} ${round(width - r)} ${height}`,
    `H${round(r)}`,
    `Q0 ${height} 0 ${round(height - r)}`,
    `V${round(mid + notch)}`,
    `A${round(notch)} ${round(notch)} 0 0 0 0 ${round(mid - notch)}`,
    `V${round(r)}`,
    `Q0 0 ${round(r)} 0`,
    "Z",
  ].join("");
}

/**
 * The Turnmark app mark: a rounded square in brand colours with a white
 * ticket inside. Drawn centred on (cx, cy) at the given square size.
 */
function brandMark(cx: number, cy: number, size: number, variant: "gradient" | "solid"): string {
  const fill = variant === "gradient" ? "url(#tm-gradient)" : QR_POSTER_COLORS.orange;
  const ticketWidth = size * 0.64;
  const ticketHeight = size * 0.42;
  const perforationX = ticketWidth * 0.68;
  return `<g>
    <rect x="${round(cx - size / 2)}" y="${round(cy - size / 2)}" width="${round(size)}" height="${round(size)}" rx="${round(size * 0.24)}" fill="${fill}"/>
    <g transform="translate(${round(cx - ticketWidth / 2)} ${round(cy - ticketHeight / 2)}) rotate(-16 ${round(ticketWidth / 2)} ${round(ticketHeight / 2)})">
      <path d="${ticketPath(ticketWidth, ticketHeight)}" fill="${QR_POSTER_COLORS.white}"/>
      <line x1="${round(perforationX)}" y1="${round(ticketHeight * 0.14)}" x2="${round(perforationX)}" y2="${round(ticketHeight * 0.86)}" stroke="${QR_POSTER_COLORS.orange}" stroke-width="${round(ticketHeight * 0.07)}" stroke-dasharray="${round(ticketHeight * 0.1)} ${round(ticketHeight * 0.09)}"/>
    </g>
  </g>`;
}

/**
 * The centre brand patch over the QR: a clean backing at
 * QR_POSTER_LOGO_FRACTION of the QR width with the mark inside.
 */
function centreMark(cx: number, cy: number, qrSize: number, backing: string, variant: "gradient" | "solid"): string {
  const patch = qrSize * QR_POSTER_LOGO_FRACTION;
  const mark = patch * 0.82;
  return `<g>
    <rect x="${round(cx - patch / 2)}" y="${round(cy - patch / 2)}" width="${round(patch)}" height="${round(patch)}" rx="${round(patch * 0.22)}" fill="${backing}"/>
    ${brandMark(cx, cy, mark, variant)}
  </g>`;
}

function gradientDefs(): string {
  return `<defs>
    <linearGradient id="tm-gradient" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${QR_POSTER_COLORS.orange}"/>
      <stop offset="1" stop-color="${QR_POSTER_COLORS.coral}"/>
    </linearGradient>
    <linearGradient id="tm-band" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="${QR_POSTER_COLORS.orange}"/>
      <stop offset="1" stop-color="${QR_POSTER_COLORS.coral}"/>
    </linearGradient>
  </defs>`;
}

function posterShell(body: string, input: QrPosterInput): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${QR_POSTER_WIDTH}" height="${QR_POSTER_HEIGHT}" viewBox="0 0 ${QR_POSTER_WIDTH} ${QR_POSTER_HEIGHT}">
  <title>TuRnMaRk queue poster</title>
  <desc>QR code linking to ${escapeXml(input.publicUrl)}</desc>
  ${gradientDefs()}
  ${body}
</svg>`;
}

function cleanCard(input: QrPosterInput, matrix: PosterQrMatrix): string {
  const ink = QR_POSTER_COLORS.ink;
  const muted = "#6f6966";
  const center = QR_POSTER_WIDTH / 2;
  const qrSize = 920;
  const qrX = center - qrSize / 2;
  const qrY = 870;

  const steps = [
    { n: "1", label: "Scan" },
    { n: "2", label: "Join" },
    { n: "3", label: "Leave the line" },
  ];
  const stepSize = 66;
  const circleR = 46;
  const labelGap = 26;
  const groupGap = 96;
  const widths = steps.map((step) => circleR * 2 + labelGap + estimateWidth(step.label, stepSize, 0.54));
  const totalWidth = widths.reduce((sum, width) => sum + width, 0) + groupGap * (steps.length - 1);
  let cursor = center - totalWidth / 2;
  const stepsY = 2280;
  const stepsSvg = steps.map((step, index) => {
    const circleCx = cursor + circleR;
    const labelX = cursor + circleR * 2 + labelGap;
    const svg = `<circle cx="${round(circleCx)}" cy="${stepsY}" r="${circleR}" fill="url(#tm-gradient)"/>`
      + text(circleCx, stepsY + 19, step.n, { size: 54, weight: 800, fill: QR_POSTER_COLORS.white })
      + text(labelX, stepsY + 23, step.label, { size: stepSize, weight: 600, fill: ink, anchor: "start" });
    cursor += widths[index] + groupGap;
    return svg;
  }).join("");

  // Header group: mark plus wordmark, centred as one unit.
  const wordmarkSize = 148;
  const wordmarkWidth = estimateWidth("TuRnMaRk", wordmarkSize, 0.63);
  const headerWidth = 150 + 40 + wordmarkWidth;
  const headerX = center - headerWidth / 2;

  return posterShell(`
  <rect width="${QR_POSTER_WIDTH}" height="${QR_POSTER_HEIGHT}" fill="${QR_POSTER_COLORS.cream}"/>
  ${brandMark(headerX + 75, 215, 150, "gradient")}
  ${text(headerX + 190, 252, "TuRnMaRk", { size: wordmarkSize, weight: 800, fill: ink, anchor: "start", factor: 0.63 })}
  ${text(center, 545, "Skip the line.", { size: 185, weight: 800, fill: ink, factor: 0.6, maxWidth: 1600 })}
  ${text(center, 665, "Scan to join the queue", { size: 82, weight: 500, fill: muted, factor: 0.52, maxWidth: 1500 })}
  <rect x="344" y="806" width="1080" height="1080" rx="52" fill="${ink}" opacity="0.07"/>
  <rect x="334" y="790" width="1080" height="1080" rx="52" fill="${QR_POSTER_COLORS.white}"/>
  ${qrPath(matrix, qrX, qrY, qrSize, ink)}
  ${centreMark(center, qrY + qrSize / 2, qrSize, QR_POSTER_COLORS.white, "gradient")}
  ${text(center, 2035, input.businessName, { size: 118, weight: 800, fill: ink, factor: 0.6, maxWidth: 1560 })}
  ${text(center, 2145, input.queueName, { size: 74, weight: 500, fill: muted, factor: 0.52, maxWidth: 1560 })}
  ${stepsSvg}
  <line x1="120" y1="2388" x2="1628" y2="2388" stroke="#e9ded4" stroke-width="2"/>
  ${text(center, 2448, "People flow better with TuRnMaRk", { size: 54, weight: 500, fill: "#57534c", factor: 0.52, maxWidth: 1560 })}
`, input);
}

function boldPoster(input: QrPosterInput, matrix: PosterQrMatrix): string {
  const ink = QR_POSTER_COLORS.ink;
  const center = QR_POSTER_WIDTH / 2;
  const qrSize = 800;
  const qrX = center - qrSize / 2;
  const qrY = 920;

  const steps = ["Scan the code", "Join from your phone", "We alert you when it is your turn"];
  const stepSize = 56;
  const circleR = 38;
  const textGap = 104;
  const longest = Math.max(...steps.map((step) => estimateWidth(step, stepSize, 0.52)));
  const columnX = center - (textGap + longest) / 2;
  const stepsSvg = steps.map((step, index) => {
    const cy = 2130 + index * 116;
    return `<circle cx="${round(columnX + circleR)}" cy="${cy}" r="${circleR}" fill="${QR_POSTER_COLORS.coral}"/>`
      + text(columnX + circleR, cy + 20, String(index + 1), { size: 50, weight: 800, fill: QR_POSTER_COLORS.white })
      + text(columnX + textGap, cy + 20, step, { size: stepSize, weight: 650, fill: QR_POSTER_COLORS.white, anchor: "start", factor: 0.52 });
  }).join("");

  return posterShell(`
  <rect width="${QR_POSTER_WIDTH}" height="${QR_POSTER_HEIGHT}" fill="${ink}"/>
  <polygon points="0,120 1748,10 1748,320 0,452" fill="url(#tm-band)"/>
  ${text(center, 300, "TuRnMaRk", { size: 150, weight: 850, fill: QR_POSTER_COLORS.white, factor: 0.63, maxWidth: 1560 })}
  ${text(center, 600, "DON’T WAIT IN LINE.", { size: 150, weight: 850, fill: QR_POSTER_COLORS.white, factor: 0.62, maxWidth: 1580 })}
  ${text(center, 770, "SCAN.", { size: 175, weight: 850, fill: QR_POSTER_COLORS.coral, factor: 0.62 })}
  <rect x="394" y="840" width="960" height="960" rx="48" fill="${QR_POSTER_COLORS.white}"/>
  ${qrPath(matrix, qrX, qrY, qrSize, ink)}
  ${centreMark(center, qrY + qrSize / 2, qrSize, QR_POSTER_COLORS.white, "gradient")}
  ${text(center, 1932, input.businessName, { size: 104, weight: 800, fill: QR_POSTER_COLORS.white, factor: 0.6, maxWidth: 1560 })}
  ${text(center, 2018, input.queueName, { size: 64, weight: 500, fill: "#a8a29a", factor: 0.52, maxWidth: 1560 })}
  ${stepsSvg}
  ${text(center, 2452, "People flow better with TuRnMaRk · turnmark.conchportal.com", { size: 40, weight: 500, fill: "#8f8a94", factor: 0.5, maxWidth: 1600 })}
`, input);
}

function premiumMinimal(input: QrPosterInput, matrix: PosterQrMatrix): string {
  const ink = QR_POSTER_COLORS.ink;
  const muted = "#7a756e";
  const center = QR_POSTER_WIDTH / 2;
  const qrSize = 560;
  const qrX = center - qrSize / 2;
  const qrY = 1090;
  const qrCx = center;
  const qrCy = qrY + qrSize / 2;
  const dotR = (qrSize * QR_POSTER_LOGO_FRACTION) / 2;
  const miniTicketWidth = dotR * 1.14;
  const miniTicketHeight = dotR * 0.72;

  return posterShell(`
  <rect width="${QR_POSTER_WIDTH}" height="${QR_POSTER_HEIGHT}" fill="${QR_POSTER_COLORS.white}"/>
  <rect x="72" y="72" width="1604" height="2336" fill="none" stroke="#d9d9d9" stroke-width="2"/>
  ${brandMark(center, 274, 168, "solid")}
  ${text(center, 545, "TuRnMaRk", { size: 118, weight: 600, fill: ink, factor: 0.6, letterSpacing: 16, maxWidth: 1560 })}
  ${text(center, 720, "Your time matters.", { size: 94, weight: 500, fill: ink, factor: 0.55, maxWidth: 1500 })}
  ${text(center, 812, "Scan to join the queue, wait anywhere.", { size: 52, weight: 500, fill: muted, factor: 0.5, maxWidth: 1500 })}
  <rect x="424" y="920" width="900" height="900" rx="96" fill="${QR_POSTER_COLORS.peach}"/>
  ${qrPath(matrix, qrX, qrY, qrSize, ink)}
  <circle cx="${qrCx}" cy="${qrCy}" r="${round(dotR)}" fill="${QR_POSTER_COLORS.orange}"/>
  <g transform="translate(${round(qrCx - miniTicketWidth / 2)} ${round(qrCy - miniTicketHeight / 2)})">
    <path d="${ticketPath(miniTicketWidth, miniTicketHeight)}" fill="${QR_POSTER_COLORS.white}"/>
  </g>
  ${text(center, 1985, input.businessName.toUpperCase(), { size: 88, weight: 600, fill: ink, factor: 0.6, letterSpacing: 20, maxWidth: 1560 })}
  ${text(center, 2075, input.queueName, { size: 52, weight: 500, fill: muted, factor: 0.5, maxWidth: 1560 })}
  <line x1="724" y1="2165" x2="1024" y2="2165" stroke="#d9d9d9" stroke-width="2"/>
  ${text(center, 2262, "Scan · Join · Return when called", { size: 50, weight: 500, fill: ink, factor: 0.5, maxWidth: 1500 })}
  ${text(center, 2360, "People flow better with TuRnMaRk", { size: 40, weight: 500, fill: "#9a958c", factor: 0.5, maxWidth: 1500 })}
`, input);
}

/** Build the full poster SVG for one design, filled with the queue's real data. */
export function buildQrPosterSvg(designId: QrPosterDesignId, input: QrPosterInput): string {
  const matrix = createPosterQrMatrix(input.publicUrl);
  switch (designId) {
    case "clean-card":
      return cleanCard(input, matrix);
    case "bold-poster":
      return boldPoster(input, matrix);
    case "premium-minimal":
      return premiumMinimal(input, matrix);
  }
}
