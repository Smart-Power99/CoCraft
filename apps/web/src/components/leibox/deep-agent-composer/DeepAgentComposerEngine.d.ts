import type { ReactNode } from "react";
import type { MotionOptions, MotionController } from "./motion-runtime";
/** 宿主管理的附件，引擎只负责渲染缩略项。 */
export type HostAttachment = {
  id: string;
  name: string;
  previewUrl: string;
  kind?: "image" | "text" | "file";
  status: "preparing" | "uploading" | "uploaded" | "error";
  error?: string | null;
};
export type DeepAgentComposerOptions = MotionOptions & {
  value?: string;
  onValueChange?: (value: string) => void;
  disabled?: boolean;
  models?: string[];
  modelInfo?: { key: string; name: string; provider?: string }[];
  selectedModel?: string;
  onModelChange?: (model: string) => void;
  busy?: boolean;
  stopping?: boolean;
  onMode?: (mode: "goal" | "plan-mode") => void;
  onStop?: () => void;
  onPermissionChange?: (permission: string) => void;
  /** 返回 false 时不提交，也不重置编辑器。 */
  beforeSubmit?: () => boolean;
  onSupplement?: () => void;
  supplementAction?: ReactNode;
  onSubmit?: (message: { text: string }) => void;
  /** 宿主受控文本；设置后引擎不再保留自己的草稿。 */
  text?: string;
  onTextChange?: (text: string) => void;
  placeholder?: string;
  attachments?: HostAttachment[];
  onFiles?: (files: File[], source: string) => void;
  onPaste?: (event: ClipboardEvent) => void;
  onRemoveAttachment?: (id: string) => void;
  enterSends?: boolean;
  hidePermission?: boolean;
  hideContext?: boolean;
  hideAttach?: boolean;
  attachDisabled?: boolean;
  prefix?: ReactNode;
  removePrefix?: () => void;
  toolbarAction?: (attach: () => void) => ReactNode;
  hideModelSelector?: boolean;
  sendLabel?: string;
  stopLabel?: string;
  onNotice?: (kind: "success" | "error" | "info" | "warning", text: string) => void;
  onKeyDown?: (event: KeyboardEvent) => boolean | void;
  efforts?: { value: string; label: string }[];
};
export function mountDeepAgentComposer(
  target: HTMLElement,
  options?: DeepAgentComposerOptions,
): Omit<MotionController, "update"> & { update(options: DeepAgentComposerOptions): void };
