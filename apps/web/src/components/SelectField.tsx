import type { ReactNode } from "react";
/** A select laid out like LabelInput: same height, radius, ring and lifted label. */
export function SelectField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="select-field">
      <span className="select-field-label">{label}</span>
      {children}
    </div>
  );
}
