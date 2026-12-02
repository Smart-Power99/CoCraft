import { lookup } from "node:dns";
import { BlockList, isIP } from "node:net";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { Agent, fetch, Headers } from "undici";
import { parseGatewayURL } from "../shared/litellm.mjs";
import { fail } from "./http.mjs";

// Exclude IANA special-use ranges, including local networks and multicast.
const blockedV4 = new BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
]) blockedV4.addSubnet(address, prefix);

const publicV6 = new BlockList();
publicV6.addSubnet("2000::", 3, "ipv6");
const mappedV6 = new BlockList();
mappedV6.addSubnet("::ffff:0:0", 96, "ipv6");
const blockedV6 = new BlockList();
for (const [address, prefix] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]]) {
  blockedV6.addSubnet(address, prefix, "ipv6");
}

export function isPublicAddress(address) {
  const family = isIP(address);
  if (family === 4) return !blockedV4.check(address);
  if (family !== 6 || address.includes("%")) return false;
  if (mappedV6.check(address, "ipv6")) return !blockedV4.check(address, "ipv6");
  return publicV6.check(address, "ipv6") && !blockedV6.check(address, "ipv6");
}

export function createPublicLookup(resolve = lookup) {
  return (hostname, options, callback) => {
    resolve(hostname, { ...options, all: true }, (error, addresses) => {
      if (error) return callback(error);
      // Give the socket exactly the addresses that were checked. Resolving again
      // here would let a hostname change from a public address to a private one.
      if (!addresses.length || addresses.some(({ address }) => !isPublicAddress(address))) {
        return callback(new Error("网关域名未解析到允许的公网地址"));
      }
      if (options.all) return callback(null, addresses);
      const [{ address, family }] = addresses;
      callback(null, address, family);
    });
  };
}

function verifyURL(value) {
  if (!/^https:\/\/[^/?#\\]+/i.test(value) || /[?#\\]/.test(value) || /^https:\/\/[^/]*@/i.test(value)) {
    fail("gateway_url_invalid");
  }
  let url;
  try { url = new URL(value); }
  catch { fail("gateway_url_invalid"); }
  const hostname = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (hostname === "localhost" || hostname.endsWith(".localhost")
    || (isIP(hostname) && !isPublicAddress(hostname))) fail("gateway_url_invalid");
}

export function ownGatewayURL(value, { keepPath = false } = {}) {
  verifyURL(value);
  const url = new URL(value);
  if (keepPath && url.pathname !== "/") return url.href.replace(/\/+$/, "");
  return parseGatewayURL(value, { allowHTTP: () => false });
}

export function createChatModel({ baseURL, apiKey, chatModel, fetch: gatewayFetch = globalThis.fetch }) {
  return createOpenAICompatible({
    name: "litellm", baseURL, apiKey, includeUsage: true,
    fetch: (url, init) => gatewayFetch(url, { ...init, redirect: "error" }),
  }).chatModel(chatModel);
}

export function createUserGateway() {
  const dispatcher = new Agent({ connect: { lookup: createPublicLookup() } });
  return {
    fetch(url, init) {
      // IP literals skip Node's lookup hook, so validate the URL as well.
      verifyURL(String(url));
      const headers = new Headers(init?.headers);
      // The OpenAI SDK represents a deliberately empty key as "Bearer ".
      if (headers.get("authorization") === "Bearer") headers.delete("authorization");
      return fetch(url, { ...init, headers, dispatcher, redirect: "error" });
    },
    close: () => dispatcher.destroy(),
  };
}
