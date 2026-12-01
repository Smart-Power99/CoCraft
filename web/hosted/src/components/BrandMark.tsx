import { Ink } from "../ink";

export function BrandMark() {
  return (
    <span className="brand-mark">
      <span className="brand-mark__square ink-host" aria-hidden="true">
        <Ink seed="brand-mark" shape="rect" radius={7} size={[32, 32]} strokeWidth={1.6} className="ink-frame--ink" />
        <span className="brand-mark__glyph">c</span>
      </span>
      <span className="brand-mark__word">CoCraft</span>
    </span>
  );
}
