import {
  isSessionImage,
  sessionFileKind,
  sessionFileMaxBytes,
  sessionFileMaxMiB,
  sessionFilesPerMessage,
  type SessionFileKind,
  type SkillId,
  type SkillSummary,
  type ThinkingLevel,
} from "@cocraft/protocol";
import { memo, useEffect, useMemo, useState, type Ref } from "react";
import { availableThinkingLevels, thinkingLabels, type ModelProfile } from "../api.ts";
import { toast } from "../ui.tsx";
import { generateClientId } from "../lib/id.ts";
import { GenieSelect } from "./leibox/GenieSelect.tsx";
import { LeiBoxComposer, type LeiBoxComposerHandle } from "./leibox/LeiBoxComposer.tsx";

export type DraftFile = { id: string; name: string; kind: SessionFileKind; file: File };
export type AttachmentUpload = { fileId: string; error?: string };

export function readDraftFiles(files: File[], existing: number): DraftFile[] {
  const accepted: DraftFile[] = [];
  for (const file of files) {
    if (existing + accepted.length >= sessionFilesPerMessage) {
      toast("error", `每条消息最多添加 ${sessionFilesPerMessage} 个文件。`);
      break;
    }
    const kind = sessionFileKind(file.name, file.type);
    if (!kind) {
      toast(
        "error",
        /\.ppt$/i.test(file.name)
          ? "请将旧版 .ppt 另存为 .pptx 再上传。"
          : "可以上传图片、HTML、PDF、PowerPoint、Word、Excel 或文本。",
      );
      continue;
    }
    if (!file.size || file.size > sessionFileMaxBytes) {
      toast("error", `${file.name} 为空或超过 ${sessionFileMaxMiB} MB。`);
      continue;
    }
    accepted.push({ id: generateClientId(), name: file.name, file, kind });
  }
  return accepted;
}

export const Composer = memo(function Composer({
  handle,
  text,
  onText,
  files,
  attachmentUpload,
  onFiles,
  onRemoveFile,
  onSubmit,
  busy,
  stopping,
  onStop,
  profiles,
  modelKey,
  onModel,
  effort,
  onEffort,
  enterSends,
  skills,
  skillId,
  onSkill,
  disabled,
}: {
  handle?: Ref<LeiBoxComposerHandle>;
  text: string;
  onText: (text: string) => void;
  files: DraftFile[];
  attachmentUpload?: AttachmentUpload;
  onFiles: (files: File[]) => void;
  onRemoveFile: (id: string) => void;
  onSubmit: () => void;
  busy: boolean;
  stopping: boolean;
  onStop: () => void;
  profiles: ModelProfile[];
  modelKey: string;
  onModel: (key: string) => void;
  effort: ThinkingLevel | "";
  onEffort: (level: ThinkingLevel | "") => void;
  enterSends: boolean;
  skills: SkillSummary[] | null;
  skillId: SkillId | undefined;
  onSkill: (value: SkillId | undefined) => void;
  disabled?: boolean;
}) {
  const [imagePreviews, setImagePreviews] = useState<Record<string, string>>({});
  useEffect(() => {
    const entries = files
      .filter((file) => isSessionImage(file.kind))
      .map((file) => [file.id, URL.createObjectURL(file.file)] as const);
    setImagePreviews(Object.fromEntries(entries));
    return () => {
      for (const [, url] of entries) URL.revokeObjectURL(url);
    };
  }, [files]);

  // The composer lists models by label; fall back to the full key when names collide.
  const labels = useMemo(() => {
    const counts = new Map<string, number>();
    for (const profile of profiles) counts.set(profile.name, (counts.get(profile.name) ?? 0) + 1);
    return profiles.map((profile) => ({
      key: profile.key,
      label: counts.get(profile.name)! > 1 ? profile.key : profile.name,
    }));
  }, [profiles]);
  const selected = profiles.find((profile) => profile.key === modelKey);
  const efforts = availableThinkingLevels(selected).map((value) => ({
    value,
    label: thinkingLabels[value],
  }));

  return (
    <LeiBoxComposer
      handle={handle}
      options={{
        text,
        onTextChange: onText,
        placeholder: "描述你想做的事，或添加文件一起讨论…",
        sendLabel: "发送",
        stopLabel: stopping ? "正在停止" : "停止生成",
        onSubmit: () => onSubmit(),
        busy,
        stopping,
        onStop: busy ? onStop : undefined,
        attachments: files.map((file) => {
          const upload = attachmentUpload?.fileId === file.id ? attachmentUpload : undefined;
          return {
            id: file.id,
            name: file.name,
            previewUrl: imagePreviews[file.id] ?? "",
            kind: isSessionImage(file.kind) ? "image" : file.kind === "text" ? "text" : "file",
            status: upload ? (upload.error ? "error" : "uploading") : "uploaded",
            error: upload?.error,
          };
        }),
        onFiles: (incoming) => {
          if (!disabled) onFiles(incoming);
        },
        onRemoveAttachment: (id) => {
          if (!disabled) onRemoveFile(id);
        },
        onNotice: (kind, message) => toast(kind === "warning" ? "info" : kind, message),
        enterSends,
        hidePermission: true,
        toolbarAction: skills?.length ? (
          <GenieSelect<SkillId | "">
            label="技能"
            placeholder="技能"
            toolbar
            disabled={disabled || busy}
            value={skillId ?? null}
            onChange={(id) => onSkill(id || undefined)}
            options={[
              { value: "", label: "不使用技能" },
              ...skills.map((skill) => ({ value: skill.id, label: skill.name })),
            ]}
          />
        ) : undefined,
        hideContext: true,
        attachDisabled: disabled || files.length >= sessionFilesPerMessage,
        hideModelSelector: labels.length === 0,
        models: labels.map((item) => item.label),
        selectedModel: labels.find((item) => item.key === modelKey)?.label ?? "",
        onModelChange: (label) => {
          const found = labels.find((item) => item.label === label);
          if (found) onModel(found.key);
        },
        efforts,
        value: effort,
        onValueChange: (value) => onEffort(value as ThinkingLevel | ""),
        disabled,
      }}
    />
  );
});
