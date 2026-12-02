/**
 * Avatar initial per UI spec 4.2:
 * - Last character of nickname (e.g. 小林 -> 林, 阿周 -> 周)
 * - For Latin names, first letter uppercased (e.g. alice -> A)
 */
export function getAvatarLabel(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "?";
  if (/^[A-Za-z]/.test(trimmed)) {
    return trimmed[0]!.toUpperCase();
  }
  const chars = Array.from(trimmed);
  return chars[chars.length - 1] ?? "?";
}

/**
 * Room initial for collapsed rail avatars:
 * - First character of room name (uppercased if Latin)
 */
export function getRoomInitial(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "房";
  const first = Array.from(trimmed)[0];
  if (!first) return "房";
  return /^[a-z]$/.test(first) ? first.toUpperCase() : first;
}

/**
 * Deterministic 1..5 color bucket hashed from user id (or fallback string).
 */
export function getAvatarBucket(key: string): 1 | 2 | 3 | 4 | 5 {
  let hash = 2166136261;
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const index = (hash >>> 0) % 5;
  return (index + 1) as 1 | 2 | 3 | 4 | 5;
}

/**
 * Deterministic 0..mod-1 bucket for CSS irregular bubble radius or subtle slip tilt.
 */
export function hashBucket(key: string, mod: number): number {
  let hash = 2166136261;
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % mod;
}
