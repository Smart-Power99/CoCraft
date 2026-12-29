export function CraftMark({ size = 30, className }: { size?: number; className?: string }) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      viewBox="0 0 32 32"
      width={size}
      height={size}
      stroke="none"
    >
      <use href={import.meta.env.BASE_URL + "mark.svg#craft"} />
    </svg>
  );
}
