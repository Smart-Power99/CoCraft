import { lookup } from "node:dns";
import { isIP } from "node:net";
import ipaddr from "ipaddr.js";
import { Agent } from "undici";
import { HarnessError } from "@cocraft/harness";

export const invalid = (message: string) => new HarnessError("invalid_extension", message);
const external = new Agent({
  connect: {
    lookup(host, options, callback) {
      lookup(host, { ...options, all: true }, (err, addresses) => {
        if (err) return callback(err, "", 4);
        if (
          !addresses.length ||
          addresses.some(({ address }) => ipaddr.process(address).range() !== "unicast")
        )
          return callback(new Error("需要公网地址"), "", 4);
        if (options.all) callback(null, addresses);
        else callback(null, addresses[0]!.address, addresses[0]!.family);
      });
    },
  },
});
export const publicFetch: typeof fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    isIP(url.hostname.replace(/^\[|\]$/g, ""))
  )
    throw invalid("请使用不含凭据的公网 HTTPS 域名。");
  const opts = { ...init, redirect: "error" as const, dispatcher: external };
  return fetch(input, opts);
};
export async function boundedDownload(
  url: string,
  max: number,
  cancel?: AbortSignal,
  headers?: Record<string, string>,
) {
  return (await boundedResponse(url, max, cancel, headers)).bytes;
}
export async function boundedResponse(
  url: string,
  max: number,
  cancel?: AbortSignal,
  headers?: Record<string, string>,
  types?: readonly string[],
) {
  const timeout = AbortSignal.timeout(20000);
  const res = await publicFetch(url, {
    headers,
    signal: cancel ? AbortSignal.any([cancel, timeout]) : timeout,
  });
  if (!res.ok || !res.body) {
    await res.body?.cancel();
    throw invalid("下载失败，请检查地址与访问权限。");
  }
  const type = res.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (types && !types.includes(type)) {
    await res.body.cancel();
    throw invalid("网页类型不支持，请提供 HTML 或纯文本页面。");
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of res.body) {
    total += chunk.byteLength;
    if (total > max) throw invalid("下载文件过大。");
    chunks.push(chunk);
  }
  return { bytes: Buffer.concat(chunks), type };
}
