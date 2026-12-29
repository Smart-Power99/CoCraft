import { memo, useEffect, useRef } from "react";

// Paint once per layout or theme change. The small backing store gives the ridges a pixel edge.
function paint(canvas: HTMLCanvasElement, night: boolean) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const w = (canvas.width = Math.max(1, Math.round(canvas.clientWidth / 2)));
  const h = (canvas.height = Math.max(1, Math.round(canvas.clientHeight / 2)));
  let seed = 913;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const box = (x: number, y: number, width: number, height: number, color: string) => {
    ctx.fillStyle = color;
    ctx.fillRect(Math.floor(x), Math.floor(y), Math.ceil(width), Math.ceil(height));
  };
  for (let n = 0; n < w * 0.16; n++)
    box(random() * w, random() * h * 0.61, random() * 1.6, 1, night ? "#ffffff95" : "#ffffffb3");
  for (const [x, y, size] of [
    [0.075, 0.28, 0.065],
    [0.235, 0.43, 0.045],
    [0.835, 0.34, 0.055],
    [0.985, 0.26, 0.042],
    [0.65, 0.11, 0.025],
  ] as const) {
    const width = Math.max(14, size * w);
    for (let i = 0; i < 14; i++) {
      const dx = (random() - 0.5) * 2;
      box(
        x * w + dx * width,
        y * h - random() * (1 - Math.abs(dx)) * width * 0.22,
        random() * width * 0.65 + 2,
        random() * 3 + 1,
        night ? "#fff4ff09" : "#fffaf25c",
      );
    }
  }
  const sunX = w * 0.128,
    sunY = h * (w < 465 ? 0.38 : 0.448),
    r = Math.min(w * 0.042, h * 0.052);
  for (let y = -Math.floor(r); y <= r; y++) {
    const dx = Math.sqrt(r * r - y * y);
    box(sunX - dx, sunY + y, dx * 2, 1, night ? "#ffeacd" : "#fffbda");
  }
  // Different silhouettes on either edge leave a valley behind the composer.
  const colors = night
    ? ["#514c73", "#3b4265", "#283452", "#182540"]
    : ["#c5bdd0", "#9eb3d5", "#7698bf", "#45688c"];
  colors.forEach((color, i) => {
    let jitter = 0;
    for (let x = 0; x < w; x++) {
      const t = x / w;
      jitter = jitter * 0.91 + random() * 1.8 - 0.9;
      const ridge =
        Math.sin(t * 15 + i * 3.7) + 0.52 * Math.sin(t * 38 + i * 4) + 0.23 * Math.sin(t * 88 + i);
      const y = h * (0.475 + i * 0.081 + 0.18 * Math.sin(t * Math.PI) + 0.045 * ridge) + jitter;
      box(x, y, 1, h, color);
      if (i === 0 || random() > (i === 3 ? 0.075 : 0.13)) continue;
      const height = (0.5 + random() * 0.5) * [0, 5, 11, 21][i]!;
      for (let k = 0; k < height; k += 2) {
        const span = Math.floor(k * 0.21 + (k % 6) * 0.38);
        box(x - span, y - height + k, span * 2 + 1, 3, color);
      }
    }
  });
}
export const HomeSky = memo(function HomeSky() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current!;
    const draw = () => paint(canvas, document.documentElement.classList.contains("dark"));
    const size = new ResizeObserver(draw);
    size.observe(canvas);
    const theme = new MutationObserver(draw);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    draw();
    return () => {
      size.disconnect();
      theme.disconnect();
    };
  }, []);
  return (
    <div aria-hidden="true" className="homeSky">
      <canvas ref={ref} />
      <div className="skyLights">
        <i />
        <i />
        <i />
        <i />
        <i />
      </div>
      <svg className="skyBalloon" viewBox="0 0 40 55" shapeRendering="crispEdges">
        <path fill="#9f4c36" d="M14 38h2v8h-2zm10 0h2v8h-2zm-9 8h10v6H15z" />
        <path fill="#ffb65e" d="M15 46h10v2H15z" />
        <path
          fill="#ed5b25"
          d="M13 1h14v2h5v4h4v6h2v13h-3v5h-4v4h-4v4H13v-4H9v-4H5v-5H2V13h2V7h4V3h5z"
        />
        <path
          fill="#fff2ce"
          d="M14 2h4v3h-3v7h-2v13h2v7h2v6h-3v-5h-3v-6H9V11h2V6h3zm8 0h4v4h3v5h2v16h-2v6h-3v5h-3v-6h2v-7h2V12h-2V5h-3z"
        />
        <path fill="#ffca76" d="M6 10h2v6H6zM17 3h5v2h-5z" />
        <path
          fill="#84331c"
          opacity=".22"
          d="M5 26h6v3h18v-4h5v-6h4v7h-3v5h-4v4h-4v4H13v-4H9v-4H5z"
        />
      </svg>
    </div>
  );
});
