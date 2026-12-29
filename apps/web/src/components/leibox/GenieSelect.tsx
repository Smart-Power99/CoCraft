import { Select } from "@base-ui/react/select";
import { BookOpen, Check, ChevronDown } from "lucide-react";

export interface GenieOption<Value extends string> {
  value: Value;
  label: string;
  detail?: string;
  group?: string;
}

/** Anchored pull-out motion while Base UI manages the listbox and keyboard focus. */
export function GenieSelect<Value extends string>({
  label,
  options,
  value,
  onChange,
  disabled,
  placeholder,
  toolbar = false,
  wide = false,
}: {
  label: string;
  options: GenieOption<Value>[];
  value: Value | null;
  onChange: (value: Value) => void;
  disabled?: boolean;
  placeholder?: string;
  toolbar?: boolean;
  wide?: boolean;
}) {
  return (
    <Select.Root
      items={options}
      value={value}
      onValueChange={(next) => next !== null && onChange(next)}
      disabled={disabled}
      modal={false}
    >
      <Select.Trigger
        aria-label={label}
        className={
          toolbar
            ? "flex h-8 min-w-0 shrink-0 items-center gap-1 rounded-full bg-ui-tint px-2 text-xs text-text-base hover:bg-ui-tint-strong"
            : "genie-field-trigger"
        }
      >
        {toolbar && <BookOpen size={13} style={{ flexShrink: 0 }} aria-hidden="true" />}
        <Select.Value
          className={toolbar ? "cocraft-skill-value whitespace-nowrap" : "min-w-0 truncate"}
          placeholder={placeholder}
        />
        <Select.Icon>
          <ChevronDown size={toolbar ? 12 : 16} aria-hidden="true" />
        </Select.Icon>
      </Select.Trigger>
      <Select.Portal>
        <Select.Positioner
          alignItemWithTrigger={false}
          side={toolbar ? "top" : "bottom"}
          align="start"
          sideOffset={4}
          collisionPadding={12}
          className={
            toolbar
              ? "genie-toolbar-positioner"
              : "genie-field-positioner" + (wide ? " genie-wide" : "")
          }
        >
          <Select.Popup className="genie-popup genie-options">
            <Select.List className="genie-options-list">
              {Array.from(
                Map.groupBy(options, (o) => o.group),
                ([group, entries]) => {
                  const items = entries.map((option) => (
                    <Select.Item key={option.value} value={option.value} className="genie-option">
                      <span className="min-w-0">
                        <Select.ItemText className="block break-words">
                          {option.label}
                        </Select.ItemText>
                        {option.detail && (
                          <span className="block break-all text-xs text-muted">
                            {option.detail}
                          </span>
                        )}
                      </span>
                      <Select.ItemIndicator className="text-accent">
                        <Check className="size-4" aria-hidden="true" />
                      </Select.ItemIndicator>
                    </Select.Item>
                  ));
                  return group ? (
                    <Select.Group key={group}>
                      <Select.GroupLabel className="px-3 pt-2 pb-1 text-[10px] font-normal wrap-anywhere text-muted">
                        {group}
                      </Select.GroupLabel>
                      {items}
                    </Select.Group>
                  ) : (
                    items
                  );
                },
              )}
            </Select.List>
          </Select.Popup>
        </Select.Positioner>
      </Select.Portal>
    </Select.Root>
  );
}
