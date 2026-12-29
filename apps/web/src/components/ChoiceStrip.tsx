import { RadioGroup } from "@base-ui/react/radio-group";
import { Radio } from "@base-ui/react/radio";
import type { ReactNode } from "react";
import { GlassLens } from "../../vendor/leibox/components/liquid-glass/glass-lens";

type Choice<T> = {
  id: T;
  label: string;
  icon?: ReactNode;
  count?: number | string;
  title?: string;
};

export function ChoiceStrip<T extends string | number>({
  label,
  items,
  value,
  onSelect,
  disabled = false,
  className = "",
  wrap = false,
}: {
  label: string;
  items: readonly Choice<T>[];
  value: T;
  onSelect: (value: T) => void;
  disabled?: boolean;
  className?: string;
  wrap?: boolean;
}) {
  return (
    <RadioGroup<T>
      aria-label={label}
      className={"choice-strip " + className}
      data-glass-host=""
      data-wrap={wrap || undefined}
      value={value}
      disabled={disabled}
      onValueChange={onSelect}
    >
      {/* The lens tracks a single axis. Multi-line filters keep the same static selection. */}
      {!wrap && <GlassLens value={value} disabled={disabled} />}
      {items.map(({ id, label: caption, icon, count, title }) => (
        <Radio.Root value={id} key={id} title={title} className="choice-option">
          {id === value && <span data-glass-highlight="" />}
          <span className="choice-caption">
            {icon}
            {caption}
            {count != null && <span className="choice-count">{count}</span>}
          </span>
        </Radio.Root>
      ))}
    </RadioGroup>
  );
}
