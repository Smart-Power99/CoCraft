import { Ink } from "../ink";
import { getAvatarBucket, getAvatarLabel } from "../lib/avatar";

type AvatarProps = {
  userId: string;
  name: string;
  size?: "sm" | "md";
  mode?: "user" | "room";
};

export function Avatar({ userId, name, size = "md", mode = "user" }: AvatarProps) {
  const label = getAvatarLabel(name, mode);
  const bucket = getAvatarBucket(userId || name);
  const px = size === "sm" ? 30 : 34;

  return (
    <span
      className={`avatar avatar--${size} avatar--c${bucket} ink-host`}
      aria-hidden="true"
    >
      <Ink
        seed={`av-${mode}-${userId || name}`}
        shape="circle"
        size={[px, px]}
        strokeWidth={1.6}
        className="ink-frame--ink"
      />
      <span className="avatar__label">{label}</span>
    </span>
  );
}
