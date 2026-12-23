import type { ReactNode } from "react";
import { cx } from "../ui.tsx";
export const activityRow =
  "process-row group inline-flex min-h-7 max-w-full cursor-pointer items-center gap-2 rounded-md text-left text-sm leading-5 text-muted transition-colors hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-4";

export function Reveal({ open, children }: { open: boolean; children: ReactNode }) {
  return (
    <div
      className={cx(
        "grid transition-[grid-template-rows,opacity] duration-300 ease-[cubic-bezier(0.2,0,0,1)]",
        open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
      )}
    >
      <div className="min-w-0 overflow-hidden" inert={!open}>
        {children}
      </div>
    </div>
  );
}
