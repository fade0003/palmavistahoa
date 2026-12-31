// Recompress field photos for Word/ZIP export only. R2 originals stay unchanged.

import { decode as decodeJpeg, encode as encodeJpeg } from "jpeg-js";
import { applyOrientation, readJpegOrientation } from "./exif-orientation.ts";
import { decodePng } from "./png-decode.ts";

export const EXPORT_MAX_EDGE = 1600;
export const EXPORT_JPEG_QUALITY = 78;

export interface CompressedPhoto {
  bytes: Uint8Array;
  width: number;
  height: number;
  contentType: "image/jpeg";
}

interface RgbaImage {
  width: number;
  height: number;
  data: Uint8Array;
}

function ensureBuffer(): void {
  const g = globalThis as Record<string, unknown>;
  if (typeof g.Buffer !== "undefined") return;
  g.Buffer = {
    from(value: ArrayLike<number> | ArrayBuffer | Uint8Array) {
      if (value instanceof ArrayBuffer) return new Uint8Array(value);
      if (value instanceof Uint8Array) return value;
      return Uint8Array.from(value as ArrayLike<number>);
    },
    alloc(size: number) {
      return new Uint8Array(size);
    },
  };
}

export function isHeic(bytes: Uint8Array): boolean {
  if (bytes.length < 12) return false;
  const brand = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
  if (brand !== "heic" && brand !== "heif" && brand !== "mif1" && brand !== "msf1") {
    const ftyp = String.fromCharCode(bytes[4], bytes[5], bytes[6], bytes[7]);
    if (ftyp !== "ftyp") return false;
  }
  const head = String.fromCharCode(...bytes.subarray(4, Math.min(bytes.length, 32)));
  return /heic|heif|mif1|msf1|heix/i.test(head);
}

function resizeRgba(image: RgbaImage, maxEdge: number): RgbaImage {
  const edge = Math.max(image.width, image.height);
  if (edge <= maxEdge) return image;
  const scale = maxEdge / edge;
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    const srcY = Math.min(image.height - 1, (y + 0.5) / scale - 0.5);
    const y0 = Math.max(0, Math.floor(srcY));
    const y1 = Math.min(image.height - 1, y0 + 1);
    const fy = srcY - y0;
    for (let x = 0; x < width; x += 1) {
      const srcX = Math.min(image.width - 1, (x + 0.5) / scale - 0.5);
      const x0 = Math.max(0, Math.floor(srcX));
      const x1 = Math.min(image.width - 1, x0 + 1);
      const fx = srcX - x0;
      const dst = (y * width + x) * 4;
      for (let c = 0; c < 4; c += 1) {
        const p00 = image.data[(y0 * image.width + x0) * 4 + c];
        const p10 = image.data[(y0 * image.width + x1) * 4 + c];
        const p01 = image.data[(y1 * image.width + x0) * 4 + c];
        const p11 = image.data[(y1 * image.width + x1) * 4 + c];
        const top = p00 + (p10 - p00) * fx;
        const bottom = p01 + (p11 - p01) * fx;
        data[dst + c] = Math.round(top + (bottom - top) * fy);
      }
    }
  }
  return { width, height, data };
}

function flattenOnWhite(image: RgbaImage): RgbaImage {
  const data = new Uint8Array(image.data.length);
  for (let i = 0; i < image.data.length; i += 4) {
    const alpha = image.data[i + 3] / 255;
    data[i] = Math.round(image.data[i] * alpha + 255 * (1 - alpha));
    data[i + 1] = Math.round(image.data[i + 1] * alpha + 255 * (1 - alpha));
    data[i + 2] = Math.round(image.data[i + 2] * alpha + 255 * (1 - alpha));
    data[i + 3] = 255;
  }
  return { width: image.width, height: image.height, data };
}

async function decodeToRgba(bytes: Uint8Array): Promise<RgbaImage> {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    ensureBuffer();
    const decoded = decodeJpeg(bytes, {
      useTArray: true,
      formatAsRGBA: true,
      tolerantDecoding: true,
      maxResolutionInMP: 40,
      maxMemoryUsageInMB: 96,
    });
    const oriented = applyOrientation(decoded.data, decoded.width, decoded.height, readJpegOrientation(bytes));
    return oriented;
  }
  if (bytes[0] === 0x89 && bytes[1] === 0x50) {
    return decodePng(bytes);
  }
  if (isHeic(bytes)) {
    throw new Error("HEIC");
  }
  throw new Error("Unsupported image type.");
}

export async function compressPhotoForExport(bytes: Uint8Array): Promise<CompressedPhoto> {
  const decoded = flattenOnWhite(await decodeToRgba(bytes));
  const resized = resizeRgba(decoded, EXPORT_MAX_EDGE);
  ensureBuffer();
  const encoded = encodeJpeg(
    { data: resized.data, width: resized.width, height: resized.height },
    EXPORT_JPEG_QUALITY,
  );
  const out = encoded.data instanceof Uint8Array ? encoded.data : new Uint8Array(encoded.data);
  return {
    bytes: out,
    width: resized.width,
    height: resized.height,
    contentType: "image/jpeg",
  };
}

export async function compressPhotoForExportOrNull(bytes: Uint8Array): Promise<CompressedPhoto | null> {
  try {
    return await compressPhotoForExport(bytes);
  } catch (err) {
    console.error("export photo compress failed", err);
    return null;
  }
}
