import type { ReactNode } from "react";
import { Ink } from "../ink";

export function BinderClip() {
  return (
    <svg
      className="binder-clip"
      width="42"
      height="46"
      viewBox="0 0 42 46"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      {/* Wire handles */}
      <path
        d="M12.5 20.5C3.5 9.5 8 2 15 2C20.5 2 20.5 9.5 18.5 20.5"
        stroke="var(--pencil)"
        strokeWidth="2.1"
        strokeLinecap="round"
      />
      <path
        d="M23.5 20.5C21.5 9.5 21.5 2 27 2C34 2 38.5 9.5 29.5 20.5"
        stroke="var(--pencil)"
        strokeWidth="2.1"
        strokeLinecap="round"
      />
      <path
        d="M10.5 9C9.5 5 12.5 3.3 15.2 3.3"
        stroke="var(--slip)"
        strokeWidth="0.9"
        strokeLinecap="round"
        opacity="0.8"
      />
      <path
        d="M26.8 3.3C29.5 3.3 32.5 5 31.5 9"
        stroke="var(--slip)"
        strokeWidth="0.9"
        strokeLinecap="round"
        opacity="0.8"
      />
      {/* Clip body */}
      <path
        d="M9 19.5C9 18.4 9.9 17.6 11 17.6H31C32.1 17.6 33 18.4 33 19.5L39.5 41.2C39.8 42.5 38.8 43.8 37.4 43.8H4.6C3.2 43.8 2.2 42.5 2.5 41.2L9 19.5Z"
        fill="var(--ink)"
      />
      <path
        d="M11 21H31"
        stroke="var(--slip)"
        strokeWidth="1.1"
        strokeLinecap="round"
        opacity="0.28"
      />
      <path
        d="M5.5 38.2H36.5"
        stroke="var(--pencil)"
        strokeWidth="1.2"
        strokeLinecap="round"
        opacity="0.55"
      />
    </svg>
  );
}

type TapeProps = {
  position?: "top" | "left";
  className?: string;
};

export function Tape({ position = "top", className }: TapeProps) {
  return (
    <span
      className={`tape tape--${position}${className ? ` ${className}` : ""}`}
      aria-hidden="true"
    />
  );
}

export type StampVariant =
  | "role-owner"
  | "role-editor"
  | "role-viewer"
  | "ai"
  | "status";

type StampProps = {
  variant: StampVariant;
  seed: string;
  children: ReactNode;
  className?: string;
};

export function Stamp({ variant, seed, children, className }: StampProps) {
  return (
    <span className={`stamp stamp--${variant} ink-host${className ? ` ${className}` : ""}`}>
      <Ink seed={seed} shape="rect" radius={5} strokeWidth={1.6} />
      <span className="stamp__text">{children}</span>
    </span>
  );
}

export function HandCheck() {
  return (
    <svg
      className="hand-check"
      width="14"
      height="14"
      viewBox="0 0 14 14"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="M2.2 7.6C3.6 9.1 4.8 10.3 5.4 11.2C7.2 8.1 9.6 4.7 12.1 2.4"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

type InkRuleProps = {
  seed: string;
  dashed?: boolean;
  tone?: "pencil" | "blue";
  className?: string;
};

export function InkRule({ seed, dashed = false, tone = "pencil", className }: InkRuleProps) {
  return (
    <div
      className={`ink-rule ink-rule--${tone}${className ? ` ${className}` : ""}`}
      aria-hidden="true"
    >
      <Ink seed={seed} shape="line" dashed={dashed} strokeWidth={1.4} />
    </div>
  );
}
