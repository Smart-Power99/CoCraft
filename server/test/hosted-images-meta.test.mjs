import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { crc32 } from "node:zlib";
import { sanitizeImage } from "../src/hosted/image-meta.mjs";

const fixture = name => readFile(new URL(`./fixtures/hosted-images/${name}`, import.meta.url));

test("按文件头读取 JPEG、PNG、GIF 和两种基本 WebP 格式的宽高", async () => {
  for (const [name, type, width, height] of [
    ["photo.jpg", "jpeg", 19, 7],
    ["picture.png", "png", 17, 11],
    ["frame.gif", "gif", 5, 23],
    ["lossy.webp", "webp", 21, 13],
    ["lossless.webp", "webp", 9, 14],
  ]) {
    const bytes = await fixture(name);
    const image = sanitizeImage(bytes, "image/" + type);
    assert.deepEqual(image, { width, height, bytes });
  }
});

test("不接受伪造类型、截断文件和超出限制的图片宽高", async () => {
  const png = await fixture("picture.png");
  assert.throws(() => sanitizeImage(png, "image/jpeg"), { code: "unsupported_media_type" });
  assert.throws(() => sanitizeImage(png.subarray(0, 30), "image/png"), { code: "invalid_input" });
  png.writeUInt32BE(16_385, 16);
  assert.throws(() => sanitizeImage(png, "image/png"), { code: "invalid_input", message: /16384/ });
  const jpeg = await fixture("photo.jpg");
  assert.throws(() => sanitizeImage(jpeg.subarray(0, -1), "image/jpeg"), { code: "invalid_input" });
});

function jpegSegment(marker, value) {
  const payload = Buffer.from(value);
  const header = Buffer.from([0xff, marker, 0, 0]);
  header.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([header, payload]);
}

test("清除 JPEG 的 APP1、APP13、COM，包括扫描后的元数据", async () => {
  const photo = await fixture("photo.jpg");
  const bytes = Buffer.concat([
    photo.subarray(0, 2),
    jpegSegment(0xe1, "Exif\0\0example GPS data"),
    jpegSegment(0xe1, "http://ns.adobe.com/xap/1.0/\0example XMP"),
    jpegSegment(0xed, "Photoshop 3.0\0example IPTC"),
    photo.subarray(2, -2),
    jpegSegment(0xfe, "example description"),
    photo.subarray(-2),
  ]);
  const cleaned = sanitizeImage(bytes, "image/jpeg");
  assert.deepEqual(cleaned.bytes, photo);
  assert.deepEqual(sanitizeImage(cleaned.bytes, "image/jpeg"), { width: 19, height: 7, bytes: photo });
});

function pngChunk(type, value) {
  const data = Buffer.from(type + value);
  const chunk = Buffer.alloc(8 + data.length);
  chunk.writeUInt32BE(data.length - 4);
  data.copy(chunk, 4);
  chunk.writeUInt32BE(crc32(data), 4 + data.length);
  return chunk;
}

test("清除 PNG 的 Exif 和三种文本块，保留其余块", async () => {
  const picture = await fixture("picture.png");
  const bytes = Buffer.concat([
    picture.subarray(0, 33),
    ...["eXIf", "tEXt", "iTXt", "zTXt"].map(type => pngChunk(type, "Comment\0example metadata")),
    picture.subarray(33),
  ]);
  const cleaned = sanitizeImage(bytes, "image/png");
  assert.deepEqual(cleaned.bytes, picture);
  assert.deepEqual(sanitizeImage(cleaned.bytes, "image/png"), { width: 17, height: 11, bytes: picture });
});

function riffChunk(type, payload) {
  const chunk = Buffer.alloc(8 + payload.length + payload.length % 2);
  chunk.write(type, 0, 4, "ascii");
  chunk.writeUInt32LE(payload.length, 4);
  payload.copy(chunk, 8);
  return chunk;
}

test("清除扩展 WebP 的 EXIF 和 XMP，修正 VP8X 标志和 RIFF 大小", async () => {
  const basic = await fixture("lossless.webp");
  const vp8x = Buffer.alloc(10);
  vp8x[0] = 0x0c;
  vp8x.writeUIntLE(8, 4, 3);
  vp8x.writeUIntLE(13, 7, 3);
  const bytes = Buffer.concat([
    basic.subarray(0, 12), riffChunk("VP8X", vp8x), basic.subarray(12),
    riffChunk("EXIF", Buffer.from("exif!")), riffChunk("XMP ", Buffer.from("xmp!")),
  ]);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  const cleaned = sanitizeImage(bytes, "image/webp");
  assert.equal(cleaned.width, 9);
  assert.equal(cleaned.height, 14);
  assert.equal(cleaned.bytes[20], 0);
  assert.equal(cleaned.bytes.readUInt32LE(4), cleaned.bytes.length - 8);
  assert.deepEqual(cleaned.bytes.subarray(30), basic.subarray(12));
  assert.deepEqual(sanitizeImage(cleaned.bytes, "image/webp"), cleaned);
});
