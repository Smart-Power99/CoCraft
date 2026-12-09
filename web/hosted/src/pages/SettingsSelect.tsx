import { Select } from "@base-ui/react/select";
import { Check, ChevronDown } from "lucide-react";
import { useState } from "react";

type Option<Value extends string> = { value: Value; label: string; disabled?: boolean };

export function SettingsSelect<Value extends string>({ id, label, value, options, disabled, onChange }: {
  id?: string;
  label?: string;
  value: Value;
  options: readonly Option<Value>[];
  disabled?: boolean;
  onChange: (value: Value) => void;
}) {
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null);

  return <Select.Root<Value> value={value} items={options} disabled={disabled} modal={false}
    onValueChange={next => { if (next !== null) onChange(next); }}>
    <Select.Trigger ref={setTrigger} id={id} aria-label={label} className="input settings-select">
      <Select.Value className="settings-select__value" />
      <Select.Icon className="settings-select__icon"><ChevronDown size={16} aria-hidden="true" /></Select.Icon>
    </Select.Trigger>
    <Select.Portal container={trigger?.closest("dialog") ?? undefined}>
      <Select.Positioner className="settings-select-positioner" positionMethod="fixed" align="end"
        alignItemWithTrigger={false} sideOffset={5} collisionPadding={10}>
        <Select.Popup className="settings-select-popup">
          <Select.List className="settings-select-list">
            {options.map(option => <Select.Item key={option.value} value={option.value} disabled={option.disabled}
              className="settings-select-option">
              <Select.ItemText>{option.label}</Select.ItemText>
              <Select.ItemIndicator><Check size={15} aria-hidden="true" /></Select.ItemIndicator>
            </Select.Item>)}
          </Select.List>
        </Select.Popup>
      </Select.Positioner>
    </Select.Portal>
  </Select.Root>;
}
