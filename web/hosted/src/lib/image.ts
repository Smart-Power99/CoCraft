import type { ImageMediaType } from "../api/types";

export const MAX_ATTACHMENTS = 9;
export const MAX_IMAGE_EDGE = 2048;
export const MAX_IMAGE_DIMENSION = 16_384;
export const JPEG_QUALITY = 0.85;
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

export type PreparedImage = {
  blob: Blob;
  mediaType: ImageMediaType;
  width: number;
  height: number;
};

export function detectImageMagic(bytes: Uint8Array): ImageMediaType | null {
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  ) {
    return "image/jpeg";
  }

  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }

  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return "image/gif";
  }

  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }

  return null;
}

export function hasWebpAlpha(bytes: Uint8Array): boolean {
  if (detectImageMagic(bytes) !== "image/webp" || bytes.length < 21) {
    return false;
  }
  const fourCC = String.fromCharCode(
    bytes[12]!,
    bytes[13]!,
    bytes[14]!,
    bytes[15]!,
  );
  if (fourCC === "VP8X") {
    return (bytes[20]! & 0x10) !== 0;
  }
  if (fourCC === "VP8L" && bytes.length >= 25 && bytes[20] === 0x2f) {
    return (bytes[24]! & 0x10) !== 0;
  }
  return false;
}

export function readGifDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (detectImageMagic(bytes) !== "image/gif" || bytes.length < 10) {
    return null;
  }
  const width = bytes[6]! | (bytes[7]! << 8);
  const height = bytes[8]! | (bytes[9]! << 8);
  if (width <= 0 || height <= 0 || width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION) {
    return null;
  }
  return { width, height };
}

export function computeScaledDimensions(
  srcWidth: number,
  srcHeight: number,
  maxEdge = MAX_IMAGE_EDGE,
): { width: number; height: number } {
  const safeW = Math.max(1, Math.round(srcWidth));
  const safeH = Math.max(1, Math.round(srcHeight));
  const longest = Math.max(safeW, safeH);
  if (longest <= maxEdge) {
    return { width: safeW, height: safeH };
  }
  const scale = maxEdge / longest;
  return {
    width: Math.max(1, Math.round(safeW * scale)),
    height: Math.max(1, Math.round(safeH * scale)),
  };
}

function isSvgFile(file: File): boolean {
  const mime = file.type.toLowerCase();
  if (mime === "image/svg+xml") return true;
  if (file.name && /\.svgz?$/i.test(file.name)) return true;
  return false;
}

export function isSupportedImageCandidate(file: File): boolean {
  if (isSvgFile(file)) return false;
  if (file.type) {
    return file.type.toLowerCase().startsWith("image/");
  }
  return /\.(jpe?g|png|webp|gif|heic|heif|avif|bmp)$/i.test(file.name);
}

async function readHeaderBytes(blob: Blob, length = 32): Promise<Uint8Array> {
  const slice = blob.slice(0, length);
  const buffer = await slice.arrayBuffer();
  return new Uint8Array(buffer);
}

function checkAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }
}

type DecodedImage = {
  source: CanvasImageSource;
  width: number;
  height: number;
  cleanup: () => void;
};

async function decodeImage(file: Blob, signal?: AbortSignal): Promise<DecodedImage> {
  checkAborted(signal);
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file);
      if (signal?.aborted) {
        bitmap.close();
        throw new DOMException("Aborted", "AbortError");
      }
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        cleanup: () => bitmap.close(),
      };
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        throw err;
      }
      // Fall back to HTMLImageElement decoding below.
    }
  }

  return new Promise<DecodedImage>((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    let settled = false;

    const finishCleanup = () => {
      signal?.removeEventListener("abort", onAbort);
      URL.revokeObjectURL(objectUrl);
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      img.src = "";
      finishCleanup();
      reject(new DOMException("Aborted", "AbortError"));
    };

    signal?.addEventListener("abort", onAbort, { once: true });

    img.onload = () => {
      if (settled) return;
      settled = true;
      finishCleanup();
      resolve({
        source: img,
        width: img.naturalWidth,
        height: img.naturalHeight,
        cleanup: () => {},
      });
    };

    img.onerror = () => {
      if (settled) return;
      settled = true;
      finishCleanup();
      reject(new Error("无法读取这张图片，请换一张试试。"));
    };

    img.src = objectUrl;
  });
}

function encodeCanvas(
  canvas: HTMLCanvasElement,
  mimeType: ImageMediaType,
  quality?: number,
): Promise<Blob> {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) {
          resolve(blob);
        } else {
          reject(new Error("无法处理这张图片，请换一张试试。"));
        }
      },
      mimeType,
      quality,
    );
  });
}

export async function prepareImageForUpload(
  file: File,
  signal?: AbortSignal,
): Promise<PreparedImage> {
  checkAborted(signal);
  if (isSvgFile(file)) {
    throw new Error("仅支持 JPEG、PNG、WebP 和 GIF 图片。");
  }

  const header = await readHeaderBytes(file, 32);
  checkAborted(signal);
  const magic = detectImageMagic(header);

  if (magic === "image/gif") {
    if (file.size > MAX_UPLOAD_BYTES) {
      throw new Error("GIF 图片超过 10 MB，请换一张小一点的图片。");
    }
    const dims = readGifDimensions(header);
    if (!dims) {
      throw new Error("无法解析这张 GIF 图片。");
    }
    return {
      blob: file,
      mediaType: "image/gif",
      width: dims.width,
      height: dims.height,
    };
  }

  let targetType: ImageMediaType = "image/jpeg";
  if (magic === "image/png") {
    targetType = "image/png";
  } else if (magic === "image/webp" && hasWebpAlpha(header)) {
    targetType = "image/webp";
  }

  const decoded = await decodeImage(file, signal);
  const canvas = document.createElement("canvas");
  try {
    checkAborted(signal);
    if (decoded.width <= 0 || decoded.height <= 0) {
      throw new Error("无法解析图片尺寸。");
    }
    const { width, height } = computeScaledDimensions(
      decoded.width,
      decoded.height,
      MAX_IMAGE_EDGE,
    );
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("当前浏览器无法处理图片。");
    }

    if (targetType === "image/jpeg") {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, width, height);
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(decoded.source, 0, 0, width, height);

    let blob = await encodeCanvas(
      canvas,
      targetType,
      targetType === "image/png" ? undefined : JPEG_QUALITY,
    );
    checkAborted(signal);

    let encodedMagic = detectImageMagic(await readHeaderBytes(blob, 16));
    checkAborted(signal);

    // Some browsers (e.g. Safari) fall back to PNG when canvas.toBlob("image/webp") is unsupported.
    if (!encodedMagic) {
      blob = await encodeCanvas(canvas, "image/jpeg", JPEG_QUALITY);
      checkAborted(signal);
      encodedMagic = detectImageMagic(await readHeaderBytes(blob, 16));
    }

    if (!encodedMagic || blob.size === 0) {
      throw new Error("图片重新编码失败，请换一张试试。");
    }

    if (blob.size > MAX_UPLOAD_BYTES) {
      throw new Error("压缩后图片仍超过 10 MB，请换一张小一点的图片。");
    }

    return {
      blob,
      mediaType: encodedMagic,
      width,
      height,
    };
  } finally {
    decoded.cleanup();
    canvas.width = 0;
    canvas.height = 0;
  }
}

export function extractClipboardImages(data: DataTransfer | null): {
  files: File[];
  rejectedCount: number;
  shouldPreventDefault: boolean;
} {
  if (!data) {
    return { files: [], rejectedCount: 0, shouldPreventDefault: false };
  }

  const rawFiles: File[] = [];
  if (data.items && data.items.length > 0) {
    for (let i = 0; i < data.items.length; i++) {
      const item = data.items[i]!;
      if (item.kind === "file") {
        const file = item.getAsFile();
        if (file) rawFiles.push(file);
      }
    }
  } else if (data.files && data.files.length > 0) {
    for (let i = 0; i < data.files.length; i++) {
      const file = data.files[i];
      if (file) rawFiles.push(file);
    }
  }

  if (rawFiles.length === 0) {
    return { files: [], rejectedCount: 0, shouldPreventDefault: false };
  }

  const files: File[] = [];
  let rejectedCount = 0;
  for (const file of rawFiles) {
    if (isSupportedImageCandidate(file)) {
      files.push(file);
    } else {
      rejectedCount += 1;
    }
  }

  const plainText = data.getData("text/plain").trim();
  const names = new Set(rawFiles.map((f) => f.name.trim()).filter(Boolean));
  const textIsJustFilename =
    plainText.length === 0 ||
    names.has(plainText) ||
    plainText.split(/\r?\n/).every((line) => names.has(line.trim()));

  return {
    files,
    rejectedCount,
    shouldPreventDefault: files.length > 0 && textIsJustFilename,
  };
}

export function extractDropImages(data: DataTransfer | null): {
  files: File[];
  rejectedCount: number;
} {
  if (!data || !data.files || data.files.length === 0) {
    return { files: [], rejectedCount: 0 };
  }
  const files: File[] = [];
  let rejectedCount = 0;
  for (let i = 0; i < data.files.length; i++) {
    const file = data.files[i];
    if (!file) continue;
    if (isSupportedImageCandidate(file)) {
      files.push(file);
    } else {
      rejectedCount += 1;
    }
  }
  return { files, rejectedCount };
}

export function isWeChatBrowser(): boolean {
  if (typeof navigator === "undefined") return false;
  return /MicroMessenger/i.test(navigator.userAgent);
}
