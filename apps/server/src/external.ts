import { setTimeout as wait } from "node:timers/promises";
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
export const publicFetch: typeof fetch = (input, init) => checkedFetch(input, init, "error");
export async function redirectLocation(url: string, signal: AbortSignal) {
  const response = await checkedFetch(url, { signal }, "manual");
  await response.body?.cancel();
  const location = response.headers.get("location");
  if (![301, 302, 303, 307, 308].includes(response.status) || !location)
    throw invalid("未收到官方发布包下载地址。");
  return location;
}
async function checkedFetch(
  input: Parameters<typeof fetch>[0],
  init: RequestInit | undefined,
  redirect: "error" | "manual",
) {
  const url = new URL(input instanceof Request ? input.url : input);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    isIP(url.hostname.replace(/^\[|\]$/g, ""))
  )
    throw invalid("请使用不含凭据的公网 HTTPS 域名。");
  const opts = { ...init, redirect, dispatcher: external };
  return fetch(input, opts);
}
export async function boundedDownload(
  url: string,
  max: number,
  cancel?: AbortSignal,
  headers?: Record<string, string>,
) {
  return (await boundedResponse(url, max, cancel, headers)).bytes;
}
// Only public web GETs may retry. Never apply this to MCP, downloads or mutations.
async function webGet(
  url: string,
  headers: Record<string, string> | undefined,
  signal: AbortSignal,
) {
  let current = new URL(url);
  let retried = false;
  for (let redirects = 0; redirects <= 3;) {
    signal.throwIfAborted();
    let res: Response;
    try {
      res = await checkedFetch(
        current,
        { headers, signal: AbortSignal.any([signal, AbortSignal.timeout(9500)]) },
        "manual",
      );
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof HarnessError) throw error;
      const code = (error as { cause?: { code?: string } }).cause?.code;
      if (
        !retried &&
        ((error instanceof Error && error.name === "TimeoutError") ||
          [
            "UND_ERR_CONNECT_TIMEOUT",
            "UND_ERR_SOCKET",
            "ECONNRESET",
            "EAI_AGAIN",
            "ETIMEDOUT",
          ].includes(code ?? ""))
      ) {
        retried = true;
        await wait(200, undefined, { signal });
        continue;
      }
      throw invalid("暂时无法连接该网站。");
    }
    if (res.ok) return res;
    await res.body?.cancel();
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const location = res.headers.get("location");
      const next = location && URL.parse(location, current.href);
      if (!next || next.origin !== current.origin || next.username || next.password)
        throw invalid("页面跳转至其他站点，未继续访问。");
      current = next;
      redirects++;
      continue;
    }
    if (!retried && [502, 503, 504].includes(res.status)) {
      retried = true;
      await wait(250, undefined, { signal });
      continue;
    }
    if ([401, 403, 429].includes(res.status)) throw invalid("网站限制访问。");
    if (res.status === 404) throw invalid("页面不存在。");
    throw invalid("网站暂时无法提供内容。");
  }
  throw invalid("页面跳转次数过多。");
}

export async function boundedResponse(
  url: string,
  max: number,
  cancel?: AbortSignal,
  headers?: Record<string, string>,
  types?: readonly string[],
  web = false,
  timeoutMs = 20000,
) {
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = cancel ? AbortSignal.any([cancel, timeout]) : timeout;
  const res = web
    ? await webGet(url, headers, signal)
    : await publicFetch(url, { headers, signal });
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
