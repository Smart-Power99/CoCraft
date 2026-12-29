import { GenieSelect } from "./leibox/GenieSelect.tsx";
import type { ModelProfile } from "../api.ts";

export function ModelChoice({
  label,
  models,
  value,
  inherit,
  onChange,
  disabled,
}: {
  label: string;
  models: ModelProfile[];
  value: string;
  inherit: string;
  onChange: (key: string) => void;
  disabled?: boolean;
}) {
  return (
    <GenieSelect
      label={label}
      value={value && !models.some((m) => m.key === value) ? null : value}
      placeholder={value ? "模型不可用，请重新选择" : inherit}
      disabled={disabled}
      onChange={onChange}
      options={[
        { value: "", label: inherit },
        ...models.map((m) => ({ value: m.key, label: m.name })),
      ]}
    />
  );
}
