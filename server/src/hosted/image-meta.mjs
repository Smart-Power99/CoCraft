import { detectMediaType } from "@ai-sdk/provider-utils";
import { HttpError } from "../shared/http.mjs";

const maxSide = 16_384;

function invalidImage() {
  throw new HttpError(400, "无法解析图片，或图片文件不完整", "invalid_input");
}

function dimensions(width, height) {
  if (!width || !height) invalidImage();
  if (width > maxSide || height > maxSide) {
    throw new HttpError(400, "图片宽高均不能超过 16384 像素", "invalid_input");
  }
  return { width, height };
}

function stripper(bytes) {
  let output, written = 0, retainedFrom = 0;
  return {
    drop(start, end) {
      output ??= Buffer.allocUnsafe(bytes.length);
      written += bytes.copy(output, written, retainedFrom, start);
      retainedFrom = end;
    },
    finish(end = bytes.length) {
      if (!output) return end === bytes.length ? bytes : bytes.subarray(0, end);
      written += bytes.copy(output, written, retainedFrom, end);
      return output.subarray(0, written);
    },
  };
}

const jpegMetadata = new Set([0xe1, 0xed, 0xfe]); // APP1, APP13, COM
const isSof = marker => marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);

function jpeg(bytes) {
  const clean = stripper(bytes);
  let offset = 2, size, inScan = false, hasScan = false;
  while (offset < bytes.length) {
    const start = inScan ? bytes.indexOf(0xff, offset) : offset;
    if (start < 0 || bytes[start] !== 0xff) invalidImage();
    offset = start + 1;
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    const restart = marker >= 0xd0 && marker <= 0xd7;
    // Byte stuffing and restart markers are part of the entropy-coded scan.
    if ((inScan && (marker === 0 || restart)) || marker === 0x01) continue;
    inScan = false;
    if (marker === 0xd9) {
      if (!size || !hasScan) invalidImage();
      return { ...size, bytes: clean.finish(offset) };
    }
    if (!marker || restart || marker === 0xd8 || offset + 2 > bytes.length) invalidImage();
    const length = bytes.readUInt16BE(offset);
    const end = offset + length;
    if (length < 2 || end > bytes.length) invalidImage();
    if (isSof(marker)) {
      if (length < 8 || !bytes[offset + 7] || length !== 8 + 3 * bytes[offset + 7]) invalidImage();
      size = dimensions(bytes.readUInt16BE(offset + 5), bytes.readUInt16BE(offset + 3));
    }
    if (marker === 0xda) {
      if (!size || length < 6 || !bytes[offset + 2] || length !== 6 + 2 * bytes[offset + 2]) invalidImage();
      inScan = true;
      hasScan = true;
    }
    if (jpegMetadata.has(marker)) clean.drop(start, end);
    offset = end;
  }
  invalidImage();
}

const pngMetadata = new Set(["eXIf", "tEXt", "iTXt", "zTXt"]);

function png(bytes) {
  const clean = stripper(bytes);
  let size, hasImage = false;
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(offset);
    const end = offset + 12 + length;
    if (end > bytes.length) invalidImage();
    const type = bytes.toString("latin1", offset + 4, offset + 8);
    if (offset === 8) {
      if (type !== "IHDR" || length !== 13) invalidImage();
      size = dimensions(bytes.readUInt32BE(offset + 8), bytes.readUInt32BE(offset + 12));
    }
    if (type === "IDAT") hasImage = true;
    if (type === "IEND") {
      if (!hasImage || length !== 0) invalidImage();
      return { ...size, bytes: clean.finish(end) };
    }
    if (pngMetadata.has(type)) clean.drop(offset, end);
    offset = end;
  }
  invalidImage();
}

function webpDimensions(bytes, type, offset, length) {
  if (type === "VP8 ") {
    if (length < 10 || (bytes[offset] & 1) || !bytes.subarray(offset + 3, offset + 6).equals(vp8Start)) invalidImage();
    return dimensions(bytes.readUInt16LE(offset + 6) & 0x3fff, bytes.readUInt16LE(offset + 8) & 0x3fff);
  }
  if (type === "VP8L") {
    if (length < 5 || bytes[offset] !== 0x2f) invalidImage();
    const header = bytes.readUInt32LE(offset + 1);
    return dimensions((header & 0x3fff) + 1, ((header >>> 14) & 0x3fff) + 1);
  }
  if (type !== "VP8X" || length !== 10) invalidImage();
  return dimensions(bytes.readUIntLE(offset + 4, 3) + 1, bytes.readUIntLE(offset + 7, 3) + 1);
}

const vp8Start = Buffer.from([0x9d, 0x01, 0x2a]);
const webpMetadataFlags = 0x0c; // VP8X EXIF and XMP

function webp(bytes) {
  if (bytes.length < 20 || bytes.readUInt32LE(4) + 8 !== bytes.length) invalidImage();
  const clean = stripper(bytes);
  const extended = bytes.toString("latin1", 12, 16) === "VP8X";
  let size, hasImage = false;
  for (let offset = 12; offset < bytes.length;) {
    if (offset + 8 > bytes.length) invalidImage();
    const type = bytes.toString("latin1", offset, offset + 4);
    const length = bytes.readUInt32LE(offset + 4);
    const end = offset + 8 + length + (length % 2);
    if (end > bytes.length) invalidImage();
    if (offset === 12) size = webpDimensions(bytes, type, offset + 8, length);
    if (type === "VP8 " || type === "VP8L" || (extended && type === "ANMF" && length >= 16)) hasImage = true;
    if (type === "EXIF" || type === "XMP ") clean.drop(offset, end);
    offset = end;
  }
  if (!hasImage) invalidImage();
  let result = clean.finish();
  if (extended && (result[20] & webpMetadataFlags)) {
    if (result === bytes) result = Buffer.from(bytes);
    result[20] &= ~webpMetadataFlags;
  }
  if (result.length !== bytes.length) result.writeUInt32LE(result.length - 8, 4);
  return { ...size, bytes: result };
}

function gif(bytes) {
  if (bytes.length < 13) invalidImage();
  return { ...dimensions(bytes.readUInt16LE(6), bytes.readUInt16LE(8)), bytes };
}

const parsers = new Map([
  ["image/jpeg", jpeg], ["image/png", png], ["image/webp", webp], ["image/gif", gif],
]);

export function requireImageType(header) {
  const mediaType = header?.split(";")[0].trim().toLowerCase();
  if (!parsers.has(mediaType)) {
    throw new HttpError(415, "仅支持 JPEG、PNG、WebP 和 GIF 图片", "unsupported_media_type");
  }
  return mediaType;
}

export function sanitizeImage(bytes, mediaType) {
  if (detectMediaType({ data: bytes.subarray(0, 18), topLevelType: "image" }) !== mediaType) {
    throw new HttpError(415, "图片内容与声明的类型不一致", "unsupported_media_type");
  }
  return parsers.get(mediaType)(bytes);
}
