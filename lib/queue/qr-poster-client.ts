import {
  buildQrPosterSvg,
  qrPosterFilename,
  QR_POSTER_HEIGHT,
  QR_POSTER_WIDTH,
  type QrPosterDesignId,
  type QrPosterInput,
} from "@/lib/queue/qr-poster";

/**
 * Rasterise the chosen poster design to a print-resolution PNG and hand it
 * to the browser as a download. Runs entirely on the client, matching the
 * existing plain QR download, which is also delivered straight to the browser.
 */
export async function downloadQrPosterPng(
  designId: QrPosterDesignId,
  input: QrPosterInput & { baseFilename: string },
): Promise<void> {
  const svg = buildQrPosterSvg(designId, input);
  const svgUrl = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml;charset=utf-8" }));
  try {
    const image = new Image();
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error("Poster preview failed to load"));
      image.src = svgUrl;
    });
    const canvas = document.createElement("canvas");
    canvas.width = QR_POSTER_WIDTH;
    canvas.height = QR_POSTER_HEIGHT;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas is unavailable in this browser");
    context.drawImage(image, 0, 0, QR_POSTER_WIDTH, QR_POSTER_HEIGHT);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) throw new Error("Poster PNG could not be prepared");
    const blobUrl = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = blobUrl;
    anchor.download = qrPosterFilename(designId, input.baseFilename);
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(blobUrl), 4000);
  } finally {
    URL.revokeObjectURL(svgUrl);
  }
}
