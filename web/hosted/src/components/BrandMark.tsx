type BrandMarkProps = {
  compact?: boolean;
};

export function BrandMark({ compact = false }: BrandMarkProps) {
  return (
    <span className={`brand-mark${compact ? " brand-mark--compact" : ""}`}>
      <span className="brand-mark__square" aria-hidden="true">
        c
      </span>
      {!compact && <span className="brand-mark__word">CoCraft</span>}
    </span>
  );
}
