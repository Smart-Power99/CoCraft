import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";

export const randomToken = () => randomBytes(32).toString("base64url");
export const tokenHash = token => createHash("sha256").update(token).digest("hex");
export const tokenPattern = /^[A-Za-z0-9_-]{43}$/;

export function encryption(secret, info) {
  const key = hkdfSync("sha256", secret, "", info, 32);
  return {
    encrypt(value) {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
      return ["v1", ...[iv, cipher.getAuthTag(), ciphertext].map(bytes => bytes.toString("base64url"))].join(".");
    },
    decrypt(value) {
      const [version, iv, tag, ciphertext, ...rest] = value.split(".");
      if (version !== "v1" || !iv || !tag || !ciphertext || rest.length) throw new Error("密文格式无效");
      const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"), { authTagLength: 16 });
      decipher.setAuthTag(Buffer.from(tag, "base64url"));
      return Buffer.concat([decipher.update(Buffer.from(ciphertext, "base64url")), decipher.final()]).toString("utf8");
    },
  };
}
