import { readFile } from "node:fs/promises";
import { createHash, verify } from "node:crypto";
import { boundedResponse, invalid, redirectLocation } from "./external.ts";

// pbakaus/impeccable scripts/bundle-signing-keys.json and crates/skills/src/bundle_signature.rs
const publicKey = "7433133bb92da2c0da4186925f36dbd36219c11192451df56f25fd6a23dd7db9";
export function verifyBundle(bytes: Buffer, metadata: Buffer, version: string) {
  const sig = JSON.parse(metadata.toString());
  const digest = createHash("sha256").update(bytes).digest("hex");
  const message = [
    "impeccable-skill-bundle-v1",
    "release-2026-09",
    "skill-v" + version,
    "universal.zip",
    bytes.length,
    digest,
    "",
  ].join("\n");
  if (
    sig.schema !== 1 ||
    sig.version !== version ||
    sig.keyId !== "release-2026-09" ||
    sig.artifact !== "universal.zip" ||
    sig.size !== bytes.length ||
    sig.sha256 !== digest ||
    !/^[a-f0-9]{128}$/.test(sig.signature) ||
    !verify(
      null,
      Buffer.from(message),
      {
        key: Buffer.from("302a300506032b6570032100" + publicKey, "hex"),
        format: "der",
        type: "spki",
      },
      Buffer.from(sig.signature, "hex"),
    )
  )
    throw invalid("官方技能包签名校验失败，未导入。");
}
export async function impeccableBundle() {
  const signal = AbortSignal.timeout(120000);
  const release = await redirectLocation(
    "https://impeccable.style/api/download/bundle/universal",
    signal,
  );
  const version =
    /^https:\/\/github\.com\/pbakaus\/impeccable\/releases\/download\/skill-v(\d+\.\d+\.\d+)\/universal\.zip$/.exec(
      release,
    )?.[1];
  if (!version) throw invalid("无法识别 Impeccable 官方发布版本。");
  // Optional read-only mirror. Only a current, signed release may be used.
  const cache = "/app/skill-cache/" + version + "/universal.zip";
  try {
    const metadata = await readFile(cache + ".sig.json");
    const bytes = await readFile(cache);
    verifyBundle(bytes, metadata, version);
    return { bytes, version };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  async function asset(url: string, limit: number) {
    const target = new URL(await redirectLocation(url, signal));
    if (target.origin !== "https://release-assets.githubusercontent.com")
      throw invalid("无法识别发布包下载地址。");
    return (await boundedResponse(target.href, limit, signal, undefined, undefined, false, 120000))
      .bytes;
  }
  const metadata = await asset(release + ".sig.json", 16384);
  const bytes = await asset(release, 64 * 1024 * 1024);
  verifyBundle(bytes, metadata, version);
  return { bytes, version };
}
