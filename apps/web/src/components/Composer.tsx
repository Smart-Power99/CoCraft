import { isAddedSkill, titleFor } from "./skill-selection.ts";
import {
  autoTeamLabel,
  presetFor,
  agentMention,
  type AgentProfile,
  agentBody,
  isSessionImage,
  sessionFileKind,
  sessionFileMaxBytes,
  sessionFileMaxMiB,
  sessionFilesPerMessage,
  type ApprovalMode,
  type SessionFileKind,
  type SkillId,
  type SkillSummary,
  type ThinkingLevel,
} from "@cocraft/protocol";
import { memo, useEffect, useState, useLayoutEffect, useRef, useMemo, type Ref } from "react";
import { availableThinkingLevels, thinkingLabels, type ModelProfile } from "../api.ts";
import { toast } from "../ui.tsx";
import { generateClientId } from "../lib/id.ts";
import { Lightbulb, CircleX } from "lucide-react";

import { ApprovalPicker } from "./ApprovalPicker.tsx";
import { PluginPicker, SkillTokens } from "./PluginPicker.tsx";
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

type ComposerProps = {
  approvalMode: ApprovalMode;
  chooseApproval: (mode: ApprovalMode) => void;
  handle?: Ref<LeiBoxComposerHandle>;
  bound?: AgentProfile;
  manageAgents: () => void;
  manageSkills: () => void;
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
  account: string;
  skills: SkillSummary[] | null;
  recentSkills: SkillId[] | undefined;
  skillIds: SkillId[];
  plan: boolean;
  goal: string;
  endGoal: () => void;
  onMode: (mode: "goal" | "plan-mode") => void;
  onManage: (() => void) | undefined;
  onSkill: (value: SkillId[]) => void;
  disabled?: boolean;
};
// Keep the motion surface stable across token updates. Handlers always use the last committed turn.
export function Composer(props: ComposerProps) {
  const latest = useRef(props);
  useLayoutEffect(() => {
    latest.current = props;
  });
  const handlers = useMemo(
    () => ({
      manageSkills: () => latest.current.manageSkills(),
      manageAgents: () => latest.current.manageAgents(),
      onFiles: (f: File[]) => latest.current.onFiles(f),
      onRemoveFile: (id: string) => latest.current.onRemoveFile(id),
      onSubmit: () => latest.current.onSubmit(),
      onStop: () => latest.current.onStop(),
      onMode: (mode: "plan-mode" | "goal") => latest.current.onMode(mode),
      endGoal: () => latest.current.endGoal(),
      onManage: () => latest.current.onManage?.(),
      onSkill: (ids: SkillId[]) => latest.current.onSkill(ids),
      chooseApproval: (m: ApprovalMode) => latest.current.chooseApproval(m),
    }),
    [],
  );
  return (
    <ComposerSurface
      {...props}
      {...handlers}
      onManage={props.onManage ? handlers.onManage : undefined}
    />
  );
}
const ComposerSurface = memo(function ComposerSurface({
  handle,
  bound,
  manageAgents,
  manageSkills,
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
  account,
  skills,
  recentSkills,
  skillIds,
  onSkill,
  onMode,
  plan,
  goal,
  endGoal,
  onManage,
  approvalMode,
  chooseApproval,
  disabled,
}: ComposerProps) {
  const local = skillIds.filter(isAddedSkill);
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

  const lead = agentMention(text);
  const body = agentBody(text);
  const auto = !!presetFor(lead);
  const enableTeam = () => onText("@【" + autoTeamLabel + "】 " + body);
  const selected = profiles.find((profile) => profile.key === modelKey);
  const efforts = availableThinkingLevels(selected).map((value) => ({
    value,
    label: thinkingLabels[value],
  }));

  return (
    <>
      <LeiBoxComposer
        handle={handle}
        options={{
          text: body,
          onTextChange: (value) => onText(lead ? "@【" + lead + "】 " + value : value),
          onMode,
          prefix: (
            <>
              {lead && (
                <button className="cc-token" title="移除主助手" onClick={() => onText(body)}>
                  <span
                    style={{
                      maxWidth: "min(160px,40vw)",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {lead}
                    {bound?.members?.length ? " +" + bound.members.length : ""}
                  </span>
                </button>
              )}
              {plan && (
                <button
                  className="cc-token"
                  title="退出计划模式"
                  onClick={() => onMode("plan-mode")}
                >
                  <Lightbulb size={17} />
                  Plan
                </button>
              )}
              {local.length > 1 && (
                <button
                  className="cc-token cc-skill-group"
                  title={
                    "编辑技能组 · " +
                    local.map((id) => skills?.find((s) => s.id === id)?.name ?? id).join("、")
                  }
                  onClick={manageSkills}
                >
                  <span>{titleFor(account, local)}</span> · {local.length}
                </button>
              )}
              <SkillTokens
                ids={local.length > 1 ? skillIds.filter((id) => !isAddedSkill(id)) : skillIds}
                skills={skills}
                select={(ids) => onSkill(local.length > 1 ? [...local, ...ids] : ids)}
              />
            </>
          ),
          removePrefix: skillIds.length
            ? () => onSkill(skillIds.slice(0, -1))
            : plan
              ? () => onMode("plan-mode")
              : lead
                ? () => onText(body)
                : undefined,
          placeholder: auto
            ? "说说想完成的事，团队会自动分工…"
            : lead
              ? "告诉主助手要做什么…"
              : plan
                ? "描述想规划的任务…"
                : skillIds.length
                  ? "输入任务…"
                  : "输入 @ 选择模式，$ 选择技能，/ 查看全部…",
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
          hideAttach: true,
          toolbarAction: (attach) => (
            <>
              <PluginPicker
                account={account}
                recentSkills={recentSkills}
                openGroups={manageSkills}
                agents={manageAgents}
                team={enableTeam}
                plan={plan}
                onMode={onMode}
                attach={attach}
                manage={onManage}
                skills={skills}
                current={skillIds}
                select={onSkill}
                full={!!disabled || files.length >= sessionFilesPerMessage}
                busy={!!disabled || busy}
              />
              {bound?.model && (
                <span
                  className="cc-token"
                  title={bound.model}
                  style={{
                    maxWidth: "26vw",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {selected?.name ?? bound.model}
                </span>
              )}
              <ApprovalPicker
                value={approvalMode}
                onChange={chooseApproval}
                disabled={busy || !!disabled || plan}
              />
              {goal && (
                <span className="cc-goal">
                  <button aria-label="结束目标" onClick={endGoal}>
                    <CircleX size={15} />
                  </button>
                  <button aria-label="明确目标" onClick={() => onMode("goal")}>
                    目标
                  </button>
                </span>
              )}
            </>
          ),
          hideContext: true,
          attachDisabled: disabled || files.length >= sessionFilesPerMessage,
          hideModelSelector: !profiles.length || !!bound?.model,
          models: profiles.map((p) => p.key),
          modelInfo: profiles,
          selectedModel: modelKey,
          onModelChange: onModel,
          efforts,
          value: effort,
          onValueChange: (value) => onEffort(value as ThinkingLevel | ""),
          disabled,
        }}
      />
    </>
  );
});
