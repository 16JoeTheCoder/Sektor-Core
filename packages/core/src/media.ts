/** Reads image type and size straight from file headers. No native code, no decoding. */
import { MEDIA_LIMITS, type MEDIA_MIMES } from "./contracts";

export type MediaMime = (typeof MEDIA_MIMES)[number];
export interface ImageInfo { mime: MediaMime; width: number; height: number }

export const MEDIA_EXTENSIONS: Record<MediaMime, string> = {
  "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif", "image/avif": "avif", "image/svg+xml": "svg",
};
const MEDIA_KEY = /^[a-f0-9]{32}\.(?:png|jpg|webp|gif|avif|svg)$/;

export function mediaKey(contentHash: string, mime: MediaMime): string {
  return `${contentHash.slice(0, 32)}.${MEDIA_EXTENSIONS[mime]}`;
}
/** True only for keys `mediaKey` can produce. */
export function isMediaKey(key: string): boolean {
  return MEDIA_KEY.test(key);
}
export function mimeFromKey(key: string): MediaMime {
  const extension = key.slice(key.lastIndexOf(".") + 1);
  const entry = (Object.entries(MEDIA_EXTENSIONS) as [MediaMime, string][]).find(([, ext]) => ext === extension);
  return entry ? entry[0] : "image/png";
}
export function exceedsMediaLimit(bytes: number): boolean {
  return bytes > MEDIA_LIMITS.maxBytes;
}

const ascii = (bytes: Uint8Array, start: number, length: number) => String.fromCharCode(...bytes.subarray(start, start + length));
const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

function parsePng(bytes: Uint8Array): ImageInfo | null {
  if (bytes.length < 24 || ascii(bytes, 1, 3) !== "PNG" || ascii(bytes, 12, 4) !== "IHDR") return null;
  const view = viewOf(bytes);
  return { mime: "image/png", width: view.getUint32(16), height: view.getUint32(20) };
}

function parseGif(bytes: Uint8Array): ImageInfo | null {
  if (bytes.length < 10 || !/^GIF8[79]a$/.test(ascii(bytes, 0, 6))) return null;
  const view = viewOf(bytes);
  return { mime: "image/gif", width: view.getUint16(6, true), height: view.getUint16(8, true) };
}

/** EXIF orientations 5 to 8 turn the picture on its side when it is displayed. */
function exifSwapsAxes(bytes: Uint8Array, start: number, end: number): boolean {
  if (end - start < 14 || ascii(bytes, start, 4) !== "Exif") return false;
  const view = viewOf(bytes);
  const tiff = start + 6;
  const little = ascii(bytes, tiff, 2) === "II";
  const ifd = tiff + view.getUint32(tiff + 4, little);
  if (ifd + 2 > end) return false;
  const count = view.getUint16(ifd, little);
  for (let i = 0; i < count; i++) {
    const entry = ifd + 2 + i * 12;
    if (entry + 12 > end) return false;
    if (view.getUint16(entry, little) === 0x0112) return view.getUint16(entry + 8, little) >= 5;
  }
  return false;
}

function parseJpeg(bytes: Uint8Array): ImageInfo | null {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const view = viewOf(bytes);
  let offset = 2;
  let swap = false;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) return null;
    const marker = bytes[offset + 1] ?? 0;
    if (marker === 0xff) { offset++; continue; }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { offset += 2; continue; }
    if (marker === 0xd9 || marker === 0xda) return null;
    const length = view.getUint16(offset + 2);
    if (length < 2) return null;
    if (marker === 0xe1) swap ||= exifSwapsAxes(bytes, offset + 4, Math.min(bytes.length, offset + 2 + length));
    const isFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isFrame) {
      if (offset + 9 > bytes.length) return null;
      const height = view.getUint16(offset + 5);
      const width = view.getUint16(offset + 7);
      return { mime: "image/jpeg", width: swap ? height : width, height: swap ? width : height };
    }
    offset += 2 + length;
  }
  return null;
}

function parseWebp(bytes: Uint8Array): ImageInfo | null {
  if (bytes.length < 30 || ascii(bytes, 0, 4) !== "RIFF" || ascii(bytes, 8, 4) !== "WEBP") return null;
  const view = viewOf(bytes);
  const u24 = (at: number) => view.getUint16(at, true) | (view.getUint8(at + 2) << 16);
  switch (ascii(bytes, 12, 4)) {
    case "VP8X":
      return { mime: "image/webp", width: u24(24) + 1, height: u24(27) + 1 };
    case "VP8L": {
      if (bytes[20] !== 0x2f) return null;
      const bits = view.getUint32(21, true);
      return { mime: "image/webp", width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
    case "VP8 ":
      if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return null;
      return { mime: "image/webp", width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff };
    default:
      return null;
  }
}

interface Box { type: string; start: number; end: number }

function* boxes(bytes: Uint8Array, start: number, end: number): Generator<Box> {
  const view = viewOf(bytes);
  let offset = start;
  while (offset + 8 <= end) {
    const size32 = view.getUint32(offset);
    let header = 8;
    let size = size32;
    if (size32 === 1) {
      if (offset + 16 > end) return;
      size = view.getUint32(offset + 8) * 2 ** 32 + view.getUint32(offset + 12);
      header = 16;
    } else if (size32 === 0) size = end - offset;
    if (size < header || offset + size > end) return;
    yield { type: ascii(bytes, offset + 4, 4), start: offset + header, end: offset + size };
    offset += size;
  }
}

function findBox(bytes: Uint8Array, parent: Box, type: string): Box | undefined {
  for (const box of boxes(bytes, parent.start, parent.end)) if (box.type === type) return box;
  return undefined;
}

function parseAvif(bytes: Uint8Array): ImageInfo | null {
  if (bytes.length < 16 || ascii(bytes, 4, 4) !== "ftyp") return null;
  const file: Box = { type: "", start: 0, end: bytes.length };
  const ftyp = findBox(bytes, file, "ftyp");
  if (!ftyp) return null;
  const brands = ascii(bytes, ftyp.start, Math.min(256, ftyp.end - ftyp.start)).match(/.{4}/gs) ?? [];
  if (!brands.some((brand) => brand === "avif" || brand === "avis")) return null;
  const meta = findBox(bytes, file, "meta");
  // `meta` is a full box: four bytes of version and flags come before its children.
  const iprp = meta && findBox(bytes, { ...meta, start: meta.start + 4 }, "iprp");
  const ipco = iprp && findBox(bytes, iprp, "ipco");
  if (!ipco) return null;
  const view = viewOf(bytes);
  let best: ImageInfo | null = null;
  for (const box of boxes(bytes, ipco.start, ipco.end)) {
    if (box.type !== "ispe" || box.end - box.start < 12) continue;
    const width = view.getUint32(box.start + 4);
    const height = view.getUint32(box.start + 8);
    // Grid tiles and thumbnails carry their own ispe; the full image is the largest.
    if (!best || width * height > best.width * best.height) best = { mime: "image/avif", width, height };
  }
  return best;
}

function decodeSvg(bytes: Uint8Array): string | null {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (text.includes("\u0000")) return null;
    return text;
  } catch {
    return null;
  }
}

const svgRoot = (text: string) => /<svg(?=[\s>/])[^>]*>/i.exec(text.replace(/<!--[\s\S]*?-->/g, ""))?.[0] ?? null;

function parseSvg(bytes: Uint8Array): ImageInfo | null {
  if (!/^(?:\u00ef\u00bb\u00bf)?\s*</.test(ascii(bytes, 0, 64))) return null;
  const root = svgRoot(decodeSvg(bytes) ?? "");
  if (!root) return null;
  const attribute = (name: string) => new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`, "i").exec(root)?.[1]?.trim();
  const length = (value: string | undefined) => {
    const match = /^(\d*\.?\d+)(?:px)?$/.exec(value ?? "");
    return match ? Number(match[1]) : 0;
  };
  const box = attribute("viewBox")?.split(/[\s,]+/).map(Number) ?? [];
  const boxWidth = Number.isFinite(box[2]) ? (box[2] ?? 0) : 0;
  const boxHeight = Number.isFinite(box[3]) ? (box[3] ?? 0) : 0;
  let width = length(attribute("width"));
  let height = length(attribute("height"));
  if (!width && !height) [width, height] = [boxWidth, boxHeight];
  else if (!width && boxHeight) width = (height * boxWidth) / boxHeight;
  else if (!height && boxWidth) height = (width * boxHeight) / boxWidth;
  return { mime: "image/svg+xml", width: Math.max(0, Math.round(width)), height: Math.max(0, Math.round(height)) };
}

/** Identifies an image by its bytes, never by its name. Null when the format is not supported. */
export function parseImage(bytes: Uint8Array): ImageInfo | null {
  try {
    return parsePng(bytes) ?? parseJpeg(bytes) ?? parseGif(bytes) ?? parseWebp(bytes) ?? parseAvif(bytes) ?? parseSvg(bytes);
  } catch (error) {
    // A truncated header reads past the end of the buffer.
    if (error instanceof RangeError) return null;
    throw error;
  }
}

/** Why an SVG is refused, or null when it holds only inert drawing instructions. */
export function inspectSvg(bytes: Uint8Array): string | null {
  const text = decodeSvg(bytes);
  if (text === null) return "The SVG is not valid UTF-8.";
  if (/<!ENTITY|<!DOCTYPE[^>]*\[/i.test(text)) return "The SVG declares entities.";
  if (/<\?xml-stylesheet/i.test(text)) return "The SVG loads an external stylesheet.";
  const element = /<\s*(?:[\w-]+:)?(script|foreignObject|iframe|object|embed|audio|video|canvas|handler|listener)\b/i.exec(text);
  if (element) return `The SVG contains <${element[1]}>.`;
  if (/[\s"'/]on[a-z]+\s*=/i.test(text)) return "The SVG contains an event handler.";
  if (/attributeName\s*=\s*["']?\s*(?:[\w-]+:)?(?:href|on)/i.test(text)) return "The SVG animates a link.";
  for (const match of text.matchAll(/(?:[\w-]+:)?(?:href|src)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]*))/gi)) {
    const target = (match[1] ?? match[2] ?? match[3] ?? "").trim();
    if (target && !target.startsWith("#") && !/^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(target)) return "The SVG refers to something outside itself.";
  }
  if (/@import|\\[0-9a-f]/i.test(text) || /url\(\s*["']?\s*(?!#|data:image\/(?:png|jpeg|gif|webp);)[^)\s"']/i.test(text.replaceAll("&quot;", '"'))) {
    return "The SVG styles load something outside the file.";
  }
  return null;
}

export async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  const digest = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
