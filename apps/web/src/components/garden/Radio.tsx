// Adapted from Smartera UI. Palette and native radio binding. See public/component-licenses.txt.
import { cx } from "../../ui.tsx";
export interface RadioButtonBaseProps {
  size?: "sm" | "md";
  className?: string;
  isFocusVisible?: boolean;
  isSelected?: boolean;
  isDisabled?: boolean;
}

export const RadioButtonBase = ({
  className,
  isFocusVisible,
  isSelected,
  isDisabled,
  size = "sm",
}: RadioButtonBaseProps) => {
  return (
    <span
      className={cx(
        "bg-panel ring-muted flex size-4 shrink-0 cursor-pointer appearance-none items-center justify-center rounded-full ring-1 ring-inset",
        size === "md" && "size-5",
        isSelected && "bg-ink ring-ink",
        isDisabled && "cursor-not-allowed opacity-50",
        isDisabled && !isSelected && "bg-chip",
        isFocusVisible && "outline-accent outline-2 outline-offset-2",
        className,
      )}
    >
      <span
        className={cx(
          "bg-on-ink transition-opacity size-1.5 rounded-full opacity-0",
          size === "md" && "size-2",
          isSelected && "opacity-100",
        )}
      />
    </span>
  );
};
RadioButtonBase.displayName = "RadioButtonBase";
