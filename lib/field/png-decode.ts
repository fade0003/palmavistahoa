// Minimal PNG decoder for export recompression. Supports 8-bit RGB/RGBA, no interlace.

export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8Array;
}

function u32(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
}

async function inflate(bytes: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === "function") {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream("deflate"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  throw new Error("PNG inflate is not available.");
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

export async function decodePng(bytes: Uint8Array): Promise<RgbaImage> {
  if (bytes.length < 24 || bytes[0] !== 0x89 || bytes[1] !== 0x50) {
    throw new Error("Not a PNG.");
  }
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idat: Uint8Array[] = [];
  while (offset + 12 <= bytes.length) {
    const length = u32(bytes, offset);
    const type = String.fromCharCode(bytes[offset + 4], bytes[offset + 5], bytes[offset + 6], bytes[offset + 7]);
    const data = bytes.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = u32(data, 0);
      height = u32(data, 4);
      bitDepth = data[8];
      colorType = data[9];
      if (data[12] !== 0) throw new Error("Interlaced PNG is not supported.");
    } else if (type === "IDAT") {
      idat.push(data);
    } else if (type === "IEND") {
      break;
    }
    offset += 12 + length;
  }
  if (!width || !height || bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) {
    throw new Error("PNG must be 8-bit RGB or RGBA.");
  }
  const packed = new Uint8Array(idat.reduce((sum, part) => sum + part.length, 0));
  let cursor = 0;
  for (const part of idat) {
    packed.set(part, cursor);
    cursor += part.length;
  }
  const raw = await inflate(packed);
  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const rgba = new Uint8Array(width * height * 4);
  let src = 0;
  let prev = new Uint8Array(stride);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[src];
    src += 1;
    const row = raw.subarray(src, src + stride);
    src += stride;
    const recon = new Uint8Array(stride);
    for (let i = 0; i < stride; i += 1) {
      const left = i >= bpp ? recon[i - bpp] : 0;
      const up = prev[i];
      const upLeft = i >= bpp ? prev[i - bpp] : 0;
      const value = row[i];
      if (filter === 0) recon[i] = value;
      else if (filter === 1) recon[i] = (value + left) & 0xff;
      else if (filter === 2) recon[i] = (value + up) & 0xff;
      else if (filter === 3) recon[i] = (value + Math.floor((left + up) / 2)) & 0xff;
      else if (filter === 4) recon[i] = (value + paeth(left, up, upLeft)) & 0xff;
      else throw new Error("Unknown PNG filter.");
    }
    for (let x = 0; x < width; x += 1) {
      const i = x * bpp;
      const o = (y * width + x) * 4;
      rgba[o] = recon[i];
      rgba[o + 1] = recon[i + 1];
      rgba[o + 2] = recon[i + 2];
      rgba[o + 3] = bpp === 4 ? recon[i + 3] : 255;
    }
    prev = recon;
  }
  return { width, height, data: rgba };
}
