import type { CSSProperties } from "react";

/**
 * Cut-paper headline: every letter is a scrap with its own paper, ink and face,
 * set slightly off-axis like a pasted collage.
 */
const SCRAPS: { paper: string; ink: string; face: string; style?: CSSProperties }[] = [
  { paper: "#efe6d2", ink: "#1c1b19", face: "var(--font-serif)" },
  { paper: "#22304a", ink: "#f6f5f1", face: '"Futura", "Avenir Next", "Arial Black", sans-serif' },
  { paper: "transparent", ink: "var(--fg)", face: 'Georgia, "Times New Roman", serif' },
  {
    paper: "#e8551c",
    ink: "#fffaf3",
    face: 'Impact, "Haettenschweiler", "Arial Narrow", sans-serif',
  },
  { paper: "#f4f1e8", ink: "#2e6b5e", face: '"Rockwell", "Courier New", serif' },
  {
    paper: "#1c1b19",
    ink: "#f2c14e",
    face: '"Bodoni 72", Didot, serif',
    style: { fontStyle: "italic" },
  },
  { paper: "#d9cdb4", ink: "#7a2e1d", face: '"American Typewriter", "Courier New", monospace' },
  { paper: "#fbfaf7", ink: "#22304a", face: '"Futura", "Avenir Next", "Arial Black", sans-serif' },
];

const TILT = [-3, 2, -1.5, 3, -2, 1, -2.5, 2.5, -1, 1.5];
const LIFT = [0.04, -0.05, 0.02, -0.03, 0.05, -0.02, 0.03, -0.04];

export function Collage({ words }: { words: string[] }) {
  let index = 0;
  return (
    <h1 className="flex flex-wrap items-end justify-center gap-x-[0.32em] gap-y-[0.12em] text-[clamp(38px,6.6vw,92px)] leading-none select-none">
      <span className="sr-only">{words.join(" ")}</span>
      {words.map((word) => (
        <span key={word} className="flex" aria-hidden="true">
          {[...word].map((letter) => {
            const n = index++;
            const scrap = SCRAPS[(n * 5 + 3) % SCRAPS.length]!;
            return (
              <span
                key={n}
                className="collage-letter"
                style={{
                  ...scrap.style,
                  background: scrap.paper,
                  color: scrap.ink,
                  fontFamily: scrap.face,
                  transform: `rotate(${TILT[n % TILT.length]}deg) translateY(${LIFT[n % LIFT.length]}em)`,
                  animationDelay: `${n * 45}ms`,
                }}
              >
                {letter}
              </span>
            );
          })}
        </span>
      ))}
    </h1>
  );
}
