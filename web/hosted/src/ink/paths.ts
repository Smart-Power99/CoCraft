type Pt = [number, number];

function hashSeed(seed: string | number): number {
  let h = 0x811c9dc5;
  const s = String(seed);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0 || 0x9e3779b9;
}

export function createRng(seed: string | number) {
  let s = hashSeed(seed);
  const next = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    range: (a: number, b: number) => a + (b - a) * next(),
    jitter: (amp: number) => (next() + next() - 1) * amp,
  };
}

const f = (n: number) => String(Math.round(n * 10) / 10);

function smoothPath(pts: Pt[]): string {
  if (pts.length < 2) return "";
  let d = `M${f(pts[0]![0])} ${f(pts[0]![1])}`;
  if (pts.length === 2) return `${d}L${f(pts[1]![0])} ${f(pts[1]![1])}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i]!;
    const q = pts[i + 1]!;
    d += `Q${f(p[0])} ${f(p[1])} ${f((p[0] + q[0]) / 2)} ${f((p[1] + q[1]) / 2)}`;
  }
  const last = pts[pts.length - 1]!;
  return `${d}L${f(last[0])} ${f(last[1])}`;
}

function edgePoints(a: Pt, b: Pt, bow: number, wobble: number, rng: ReturnType<typeof createRng>): Pt[] {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len;
  const ny = dx / len;
  const steps = Math.max(2, Math.min(8, Math.round(len / 48)));
  const pts: Pt[] = [];
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    const offset = bow * Math.sin(Math.PI * t) + rng.jitter(wobble);
    pts.push([a[0] + dx * t + nx * offset, a[1] + dy * t + ny * offset]);
  }
  return pts;
}

export function roughRect(w: number, h: number, r: number, seed: string | number): string {
  if (w <= 4 || h <= 4) return "";
  const rng = createRng(seed);
  const pad = 1.2;
  const x0 = pad;
  const y0 = pad;
  const rw = w - pad * 2;
  const rh = h - pad * 2;
  const rad = Math.max(0, Math.min(r, rw * 0.44, rh * 0.44));
  const cj = Math.min(0.65, Math.min(rw, rh) * 0.015);
  const wobble = Math.min(0.45, Math.min(rw, rh) * 0.008 + 0.14);

  const corner = (x: number, y: number): Pt => [x + rng.jitter(cj), y + rng.jitter(cj)];
  const tl = corner(x0, y0);
  const tr = corner(x0 + rw, y0);
  const br = corner(x0 + rw, y0 + rh);
  const bl = corner(x0, y0 + rh);

  const t0 = rng.range(0.32, 0.66);
  const start: Pt = [tl[0] + (tr[0] - tl[0]) * t0, tl[1] + (tr[1] - tl[1]) * t0];
  const overshoot = Math.min(rw * 0.08, rng.range(1.6, 3.0));
  const end: Pt = [start[0] + overshoot, start[1] + rng.jitter(0.55)];

  const verts: Pt[] = [start, tr, br, bl, tl, end];
  const pts: Pt[] = [start];

  for (let i = 0; i < verts.length - 1; i++) {
    const a = verts[i]!;
    const b = verts[i + 1]!;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len;
    const uy = dy / len;
    const rStart = i > 0 ? Math.min(rad * rng.range(0.85, 1.15), len * 0.42) : 0;
    const rEnd = i < verts.length - 2 ? Math.min(rad * rng.range(0.85, 1.15), len * 0.42) : 0;
    const pStart: Pt = [a[0] + ux * rStart, a[1] + uy * rStart];
    const pEnd: Pt = [b[0] - ux * rEnd, b[1] - uy * rEnd];
    if (i > 0) pts.push(pStart);
    const bow = rng.jitter(Math.min(0.8, len * 0.004 + 0.2));
    pts.push(...edgePoints(pStart, pEnd, bow, wobble, rng));
    pts.push(pEnd);
    if (i < verts.length - 2 && rEnd > 0.5) {
      pts.push([b[0] + rng.jitter(0.25), b[1] + rng.jitter(0.25)]);
    }
  }
  return smoothPath(pts);
}

export function roughLine(w: number, seed: string | number, y = 2): string {
  if (w <= 4) return "";
  const rng = createRng(seed);
  const a: Pt = [1, y + rng.jitter(0.4)];
  const b: Pt = [w - 1, y + rng.jitter(0.4)];
  const bow = rng.jitter(Math.min(0.9, w * 0.003 + 0.25));
  return smoothPath([a, ...edgePoints(a, b, bow, 0.35, rng), b]);
}

export function roughCircle(d: number, seed: string | number): string {
  if (d <= 4) return "";
  const rng = createRng(seed);
  const cx = d / 2;
  const cy = d / 2;
  const r = d / 2 - 1.4;
  const a0 = rng.range(-2.8, -1.7);
  const turns = rng.range(1.04, 1.09);
  const ph1 = rng.range(0, Math.PI * 2);
  const ph2 = rng.range(0, Math.PI * 2);
  const drift = rng.range(-0.025, 0.025);
  const steps = Math.max(18, Math.min(36, Math.round(d * 0.7)));
  const pts: Pt[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const a = a0 + t * turns * Math.PI * 2;
    const k = 1 + 0.022 * Math.sin(2 * a + ph1) + 0.012 * Math.sin(3 * a + ph2) + drift * t;
    pts.push([cx + Math.cos(a) * r * k, cy + Math.sin(a) * r * k]);
  }
  return smoothPath(pts);
}
