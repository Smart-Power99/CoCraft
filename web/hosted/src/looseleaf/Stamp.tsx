import type { CSSProperties, ReactNode } from "react";

export type StampTone = "red" | "green" | "blue";

type StampProps = {
  /** 红章是拍板，绿章是通过，蓝章是留底。 */
  tone?: StampTone;
  /** 章上的字。 */
  children: ReactNode;
  /** 字下面的一行小字：谁盖的、几点。 */
  sub?: ReactNode;
  /** 刚落下的章：播放盖章的动效。读出来的历史记录不播。 */
  fresh?: boolean;
  /** 决定用哪一张章面、歪多少度。同一条数据每次都一样。 */
  seed?: string;
  className?: string;
  style?: CSSProperties;
};

function hash(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * 一枚盖在纸上的章。章面是 Looseleaf 画好的橡皮章外框，字是页面上的文字，
 * 两者盖着同一张颗粒贴图。字本身留在无障碍树里，图形部分对读屏软件隐藏。
 */
export function Stamp({ tone = "red", children, sub, fresh = false, seed = "", className = "", style }: StampProps) {
  const h = hash(`${tone}:${seed}:${typeof children === "string" ? children : ""}`);
  const variant = h % 3;
  // 大约五枚里有一枚没压实：偏了一点又盖了一下，留下重影。和上游 StampSurface 的比例一样。
  const ghost = h % 5 === 0;
  const chars = typeof children === "string" ? Array.from(children) : null;
  const classes = [
    "ll-stamp",
    `ll-stamp--${tone}`,
    variant === 1 ? "ll-stamp--alt-2" : variant === 2 ? "ll-stamp--alt-3" : "",
    ghost ? "ll-stamp--ghost" : "",
    fresh ? "ll-stamp--fresh" : "",
    className,
  ].filter(Boolean).join(" ");

  return (
    <span className={classes} style={{ "--ll-stamp-turn": `${(h % 11) - 5}deg`, ...style } as CSSProperties}>
      <span className="ll-stamp__text" aria-hidden="true">
        <span className="ll-stamp__main">
          {chars ? chars.map((char, i) => (
            <span key={i} className="ll-stamp__char">{char}</span>
          )) : children}
        </span>
        {sub ? <span className="ll-stamp__sub">{sub}</span> : null}
      </span>
      <span className="sr-only">{children}{sub ? `（${sub}）` : ""}</span>
    </span>
  );
}
