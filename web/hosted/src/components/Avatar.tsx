import { getAvatarBucket, getAvatarLabel } from "../lib/avatar";

type AvatarProps = {
  userId: string;
  name: string;
  size?: "sm" | "md";
};

export function Avatar({ userId, name, size = "md" }: AvatarProps) {
  const label = getAvatarLabel(name);
  const bucket = getAvatarBucket(userId || name);
  return (
    <span
      className={`avatar avatar--${size} avatar--c${bucket}`}
      aria-hidden="true"
    >
      {label}
    </span>
  );
}
