import { createHash, createHmac } from "node:crypto";
import { Readable } from "node:stream";
import { HttpError } from "../shared/http.mjs";

const algorithm = "AWS4-HMAC-SHA256";
const requestTimeout = 30_000;
const sha256 = value => createHash("sha256").update(value).digest("hex");
const hmac = (key, value) => createHmac("sha256", key).update(value).digest();
const encodeSegment = value => encodeURIComponent(value).replace(/[!'()*]/g, char => "%" + char.charCodeAt(0).toString(16).toUpperCase());

// The path is URI-encoded exactly as it will be sent. These four S3
// operations have no query parameters.
export function signS3Request({ method, host, path, headers = {}, body = "", accessKey, secretKey, region, time = new Date() }) {
  const timestamp = time.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const day = timestamp.slice(0, 8);
  const payloadHash = sha256(body);
  const signed = {
    ...Object.fromEntries(Object.entries(headers).map(([name, value]) => [
      name.toLowerCase(), value.trim().replace(/\s+/g, " "),
    ])),
    host, "x-amz-date": timestamp, "x-amz-content-sha256": payloadHash,
  };
  const names = Object.keys(signed).sort();
  const signedHeaders = names.join(";");
  const canonicalHeaders = names.map(name => `${name}:${signed[name]}\n`).join("");
  const canonicalRequest = [method, path, "", canonicalHeaders, signedHeaders, payloadHash].join("\n");
  const scope = `${day}/${region}/s3/aws4_request`;
  const stringToSign = [algorithm, timestamp, scope, sha256(canonicalRequest)].join("\n");
  const signingKey = [day, region, "s3", "aws4_request"].reduce(hmac, `AWS4${secretKey}`);
  const signature = hmac(signingKey, stringToSign).toString("hex");
  return {
    ...signed,
    authorization: `${algorithm} Credential=${accessKey}/${scope},SignedHeaders=${signedHeaders},Signature=${signature}`,
  };
}

export function createS3Storage({ endpoint, bucket, accessKey, secretKey, region }) {
  const { origin, host } = new URL(endpoint);
  const bucketPath = "/" + encodeSegment(bucket);

  async function request(method, path, { body, headers, signal } = {}) {
    const timeout = AbortSignal.timeout(requestTimeout);
    const signed = signS3Request({ method, host, path, body, headers, accessKey, secretKey, region });
    const response = await fetch(origin + path, {
      method, body, headers: signed, redirect: "manual",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (response.ok) return response;
    await response.body?.cancel();
    if (method === "GET" && response.status === 404) throw new HttpError(404, "没有找到这张图片", "not_found");
    if (method === "DELETE" && response.status === 404) return response;
    throw Object.assign(new Error("S3 存储请求失败"), { status: response.status });
  }

  function objectPath(key) {
    return bucketPath + "/" + key.split("/").map(encodeSegment).join("/");
  }

  return {
    async checkBucket() {
      await request("HEAD", bucketPath);
    },
    async put(key, bytes, mediaType) {
      const response = await request("PUT", objectPath(key), { body: bytes, headers: { "content-type": mediaType } });
      await response.body?.cancel();
    },
    async get(key, { signal } = {}) {
      const response = await request("GET", objectPath(key), { signal });
      const length = response.headers.get("content-length");
      const size = Number(length);
      if (!response.body || !length || !Number.isSafeInteger(size) || size < 0) {
        await response.body?.cancel();
        throw new Error("S3 存储返回了无效的对象");
      }
      return {
        stream: Readable.fromWeb(response.body), size,
        mediaType: response.headers.get("content-type") ?? "application/octet-stream",
      };
    },
    async delete(key, { signal } = {}) {
      const response = await request("DELETE", objectPath(key), { signal });
      await response.body?.cancel();
    },
  };
}
