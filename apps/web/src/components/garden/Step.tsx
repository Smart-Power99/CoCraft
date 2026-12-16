// Adapted from AI Elements. CoCraft event states and timeline. See public/component-licenses.txt.
import { memo, type ComponentProps, type ReactNode } from "react";
import { CircleCheck, type LucideIcon } from "lucide-react";
import { cx as cn } from "../../ui.tsx";
export type ChainOfThoughtStepProps = ComponentProps<"div"> & {
  icon?: LucideIcon;
  label: ReactNode;
  description?: ReactNode;
  status?: "complete" | "active" | "failed";
};

const stepStatusStyles = {
  active: "text-fg",
  complete: "text-muted",
  failed: "text-danger",
};

export const ChainOfThoughtStep = memo(
  ({
    className,
    icon: Icon = CircleCheck,
    label,
    description,
    status = "complete",
    children,
    ...props
  }: ChainOfThoughtStepProps) => (
    <div
      className={cn("flex gap-2 text-sm", stepStatusStyles[status], "process-step", className)}
      {...props}
    >
      <div className="relative mt-1.5">
        <Icon aria-hidden className="size-4" />
        <div className="step-link" />
      </div>
      <div className="min-w-0 flex-1">
        <div>{label}</div>
        {description && <div className="text-muted text-xs">{description}</div>}
        {children}
      </div>
    </div>
  ),
);
