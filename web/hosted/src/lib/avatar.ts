/**
 * Avatar initial per UI spec:
 * - User avatar: last character of nickname (e.g. 小林 -> 林, 阿周 -> 周), Latin uses uppercased first letter.
 * - Room avatar: first character of room name (e.g. 周末野餐 -> 周), Latin uses uppercased first letter.
 */
export function getAvatarLabel(name: string, mode: "user" | "room" = "user"): string {
  const trimmed = name.trim();
  if (!trimmed) return "?";
  if (/^[A-Za-z]/.test(trimmed)) {
    return trimmed[0]!.toUpperCase();
  }
  const chars = Array.from(trimmed);
  return mode === "room" ? (chars[0] ?? "?") : (chars[chars.length - 1] ?? "?");
}

/**
 * Deterministic 1..6 color bucket hashed from id (matching --av-1..--av-6).
 */
export function getAvatarBucket(key: string): 1 | 2 | 3 | 4 | 5 | 6 {
  let hash = 2166136261;
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const index = (hash >>> 0) % 6;
  return (index + 1) as 1 | 2 | 3 | 4 | 5 | 6;
}

/**
 * Deterministic 0..2 bucket for CSS irregular bubble radius or subtle slip tilt.
 */
export function hashBucket(key: string, mod: number): number {
  let hash = 2166136261;
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % mod;
}
