/**
 * Client-side QR code decoder for browser / Electron UI.
 * Uses native BarcodeDetector when available and falls back to multi-pass jsQR
 * on an offscreen canvas so dense Google Authenticator export screenshots work
 * across macOS, Windows, Linux, and mobile browsers without uploading images.
 */
import jsQR from "jsqr";

type BarcodeDetectorCtor = new (options?: { formats?: string[] }) => {
  detect(source: ImageBitmap | HTMLImageElement | HTMLCanvasElement): Promise<Array<{ rawValue?: string }>>;
};

function loadHtmlImage(blob: Blob): Promise<{ source: HTMLImageElement; width: number; height: number; cleanup: () => void }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      resolve({
        source: img,
        width: img.naturalWidth || img.width,
        height: img.naturalHeight || img.height,
        cleanup: () => URL.revokeObjectURL(url),
      });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Could not read image file"));
    };
    img.src = url;
  });
}

async function loadImageSource(
  blob: Blob,
): Promise<{ source: ImageBitmap | HTMLImageElement; width: number; height: number; cleanup: () => void }> {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(blob);
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        cleanup: () => bitmap.close(),
      };
    } catch {
      // Fall back to HTMLImageElement for formats createImageBitmap rejects.
    }
  }
  return loadHtmlImage(blob);
}

function scanCanvas(
  source: ImageBitmap | HTMLImageElement,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  maxDim: number,
  highContrast = false,
): string | null {
  const scale = Math.min(1, maxDim / Math.max(sw, sh));
  const width = Math.max(1, Math.round(sw * scale));
  const height = Math.max(1, Math.round(sh * scale));

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;

  // Fill white first so transparent PNG QR codes keep crisp finder contrast.
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(source, sx, sy, sw, sh, 0, 0, width, height);

  const imageData = ctx.getImageData(0, 0, width, height);
  if (highContrast) {
    const d = imageData.data;
    let sum = 0;
    for (let i = 0; i < d.length; i += 4) {
      sum += (d[i]! * 77 + d[i + 1]! * 150 + d[i + 2]! * 29) >> 8;
    }
    const mean = sum / (d.length / 4);
    for (let i = 0; i < d.length; i += 4) {
      const lum = (d[i]! * 77 + d[i + 1]! * 150 + d[i + 2]! * 29) >> 8;
      const v = lum >= mean ? 255 : 0;
      d[i] = v;
      d[i + 1] = v;
      d[i + 2] = v;
      d[i + 3] = 255;
    }
  }

  const decoded = jsQR(imageData.data, width, height, { inversionAttempts: "attemptBoth" });
  return decoded?.data?.trim() || null;
}

/** Decode the first QR code payload from an uploaded or pasted image blob. */
export async function decodeQrFromBlob(blob: Blob): Promise<string> {
  const loaded = await loadImageSource(blob);
  try {
    const { source, width, height } = loaded;
    if (width <= 0 || height <= 0) {
      throw new Error("Image has zero dimensions");
    }

    // 1. Hardware / OS-native BarcodeDetector when supported by the browser.
    const Detector = (globalThis as { BarcodeDetector?: BarcodeDetectorCtor }).BarcodeDetector;
    if (typeof Detector === "function") {
      try {
        const detector = new Detector({ formats: ["qr_code"] });
        const found = await detector.detect(source);
        const value = found.find((item) => item.rawValue && item.rawValue.trim())?.rawValue?.trim();
        if (value) return value;
      } catch {
        // Fall through to pure-JS jsQR decoding.
      }
    }

    // 2. Multi-pass jsQR over full image and center crops (handles phone screenshots & dense export QRs).
    const cx = Math.round(width * 0.1);
    const cy = Math.round(height * 0.15);
    const cw = Math.max(1, Math.round(width * 0.8));
    const ch = Math.max(1, Math.round(height * 0.7));

    const passes: Array<() => string | null> = [
      () => scanCanvas(source, 0, 0, width, height, 1400, false),
      () => scanCanvas(source, 0, 0, width, height, 850, false),
      () => scanCanvas(source, cx, cy, cw, ch, 1000, false),
      () => scanCanvas(source, 0, 0, width, height, 1000, true),
      () => scanCanvas(source, cx, cy, cw, ch, 900, true),
    ];

    for (const runPass of passes) {
      const result = runPass();
      if (result) return result;
    }

    throw new Error("No QR code found in this image");
  } finally {
    loaded.cleanup();
  }
}
