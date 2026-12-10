import type { SkillId, SkillSummary, ThinkingLevel } from "@cocraft/protocol";
import { memo, useMemo, type Ref } from "react";
import { availableThinkingLevels, thinkingLabels, type ModelProfile } from "../api.ts";
import { toast } from "../ui.tsx";
import { GenieSelect } from "./leibox/GenieSelect.tsx";
import { LeiBoxComposer, type LeiBoxComposerHandle } from "./leibox/LeiBoxComposer.tsx";

export interface DraftFile {
  id: string;
  name: string;
  content: string;
}

const MAX_FILES = 5;
const MAX_FILE_BYTES = 256 * 1024;
const TEXT_TYPES = /^(text\/|application\/(json|xml|javascript|x-yaml|yaml|x-sh|sql|toml))/;
const TEXT_EXTENSIONS =
  /\.(md|markdown|txt|csv|tsv|json|jsonl|ya?ml|toml|ini|log|xml|html?|css|scss|js|jsx|ts|tsx|mjs|cjs|py|go|rs|java|kt|swift|c|cc|cpp|h|hpp|cs|rb|php|sh|zsh|sql|vue|svelte)$/i;

/** Read the text files the composer received; other kinds are refused with a visible reason. */
export async function readTextFiles(files: File[], existing: number): Promise<DraftFile[]> {
  const accepted: DraftFile[] = [];
  for (const file of files) {
    if (existing + accepted.length >= MAX_FILES) {
      toast("error", `最多添加 ${MAX_FILES} 个文件。`);
      break;
    }
    if (file.type.startsWith("image/")) {
      toast("error", `暂不支持图片：${file.name}。当前模型接口只接收文本。`);
      continue;
    }
    if (!TEXT_TYPES.test(file.type) && !TEXT_EXTENSIONS.test(file.name)) {
      toast("error", `暂不支持这种文件：${file.name}。可以添加文本、Markdown、代码或表格文本。`);
      continue;
    }
    if (file.size > MAX_FILE_BYTES) {
      toast("error", `${file.name} 超过 256 KB，请精简后再添加。`);
      continue;
    }
    accepted.push({
      id: `${file.name}-${file.size}-${file.lastModified}-${Math.random().toString(36).slice(2, 8)}`,
      name: file.name,
      content: await file.text(),
    });
  }
  return accepted;
}

export const Composer = memo(function Composer({
  handle,
  text,
  onText,
  files,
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
        attachments: files.map((file) => ({
          id: file.id,
          name: file.name,
          previewUrl: "",
          status: "uploaded" as const,
        })),
        onFiles: (incoming) => onFiles(incoming),
        onRemoveAttachment: onRemoveFile,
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
        attachDisabled: files.length >= MAX_FILES,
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
