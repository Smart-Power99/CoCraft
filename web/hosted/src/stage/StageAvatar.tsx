import { getAvatarBucket, getAvatarLabel } from "../lib/avatar";

export function StageAvatar({ id, name }: { id: string; name: string }) {
  return (
    <span className="cs-avatar" data-color={getAvatarBucket(id)} aria-hidden="true">
      {getAvatarLabel(name)}
    </span>
  );
}
