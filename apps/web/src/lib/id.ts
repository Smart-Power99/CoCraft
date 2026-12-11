/**
 * Generates a 32-char lowercase hex clientId without using crypto.randomUUID
 * (which is unavailable in non-HTTPS contexts).
 */
export function generateClientId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i]!.toString(16).padStart(2, "0");
  }
  return hex;
}
