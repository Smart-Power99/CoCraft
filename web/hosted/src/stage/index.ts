export { ArtifactSwitcher } from "./ArtifactSwitcher";
export { EmptyStage } from "./EmptyStage";
export { PresenceAvatars } from "./PresenceAvatars";
export { Stage, type StageProps } from "./Stage";
export { VersionRail, type VersionRailProps } from "./VersionRail";
export {
  applyRoomEvent,
  notifyRoomReconnected,
  openArtifactView,
  undoArtifactVersion,
  useArtifact,
  type RoomArtifactEvent,
  type UndoResult,
} from "./useArtifact";
export { useRoomArtifacts } from "./useRoomArtifacts";
export type { ArtifactSummary, StageView } from "../api/artifacts";
