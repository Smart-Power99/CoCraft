import {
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
import type { DraftRange } from "../lib/draft-edit.ts";
import { QuickPanel, type Section } from "./QuickPanel.tsx";

import { Lightbulb, ArrowUp, LoaderCircle } from "lucide-react";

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
  runApp: import("./PromptApp.tsx").RunApp;
  planActive: boolean;
  scope: string;

  teamName?: string;
  teamIds: string[];
  openTeam: () => void;
  clearTeam: () => void;

  noTools: boolean;
  setNoTools: (v: boolean) => void;
  openMemory: () => void;
  approvalMode: ApprovalMode;
  chooseApproval: (mode: ApprovalMode) => void;
  handle?: Ref<LeiBoxComposerHandle>;
  bound?: AgentProfile;

  manageSkills: () => void;
  text: string;
  onText: (text: string) => void;
  files: DraftFile[];
  attachmentUpload?: AttachmentUpload;
  onFiles: (files: File[]) => void;
  onRemoveFile: (id: string) => void;
  onSubmit: () => void;
  busy: boolean;
  supplementing: boolean;
  stopping: boolean;
  onStop: () => void;
  profiles: ModelProfile[];
  modelKey: string;
  onModel: (key: string) => void;
  effort: ThinkingLevel | "";
  onEffort: (level: ThinkingLevel | "") => void;
  enterSends: boolean;

  skills: SkillSummary[] | null;

  skillIds: SkillId[];
  plan: boolean;
  onMode: (mode: "goal" | "plan-mode") => void;
  onManage: ((page?: "models" | "mcp") => void) | undefined;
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
      runApp: (...args: Parameters<ComposerProps["runApp"]>) => latest.current.runApp(...args),
      manageSkills: () => latest.current.manageSkills(),

      onFiles: (f: File[]) => latest.current.onFiles(f),
      onRemoveFile: (id: string) => latest.current.onRemoveFile(id),
      onSubmit: () => latest.current.onSubmit(),
      onStop: () => latest.current.onStop(),
      onMode: (mode: "plan-mode" | "goal") => latest.current.onMode(mode),
      onManage: (page?: "models" | "mcp") => latest.current.onManage?.(page),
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

  manageSkills,
  text,
  onText,
  files,
  attachmentUpload,
  onFiles,
  onRemoveFile,
  onSubmit,
  busy,
  supplementing,
  stopping,
  onStop,
  profiles,
  modelKey,
  onModel,
  effort,
  onEffort,
  enterSends,
  scope,

  teamName,
  teamIds,
  openTeam,
  clearTeam,

  runApp,
  planActive,
  noTools,
  setNoTools,
  openMemory,
  skills,

  skillIds,
  onSkill,
  onMode,
  plan,
  onManage,
  approvalMode,
  chooseApproval,
  disabled,
}: ComposerProps) {
  const [panel, setPanel] = useState<{ section: Section; selection?: DraftRange }>();
  function show(section: Section, range?: DraftRange) {
    setPanel({
      section,
      selection:
        range ?? (handle && typeof handle !== "function" ? handle.current?.selection() : undefined),
    });
  }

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

  const extra = skillIds.filter((id) => !teamIds.includes(id));
  const lead = agentMention(text);
  const body = agentBody(text);
  const auto = !!presetFor(lead);
  const selected = profiles.find((profile) => profile.key === modelKey);
  const efforts = availableThinkingLevels(selected).map((value) => ({
    value,
    label: thinkingLabels[value],
  }));

  return (
    <>
      {panel && (
        <QuickPanel
          initial={panel.section}
          initialSelection={panel.selection}
          approvalMode={plan ? "ask" : approvalMode}
          runApp={runApp}
          occupied={!!text || !!files.length || plan || planActive}
          noTools={noTools}
          setNoTools={setNoTools}
          scope={scope}
          text={body}
          change={(value) => onText(lead ? "@【" + lead + "】 " + value : value)}
          send={onSubmit}
          disabled={!!disabled || supplementing || stopping}
          busy={busy}
          close={(range) => {
            setPanel(undefined);
            requestAnimationFrame(() => {
              if (handle && typeof handle !== "function") handle.current?.focus(range);
            });
          }}
          skills={skills}
          ids={skillIds}
          select={onSkill}
          models={profiles}
          model={modelKey}
          locked={!!bound?.model}
          choose={onModel}
          memory={openMemory}
          manage={onManage}
          manageSkills={manageSkills}
        />
      )}
      <LeiBoxComposer
        openPanel={show}
        handle={handle}
        options={{
          text: body,
          onTextChange: (value) => onText(lead ? "@【" + lead + "】 " + value : value),
          onMode,
          prefix: (
            <>
              {noTools && (
                <button
                  className="cc-token"
                  title="退出纯聊天"
                  aria-label="退出纯聊天"
                  onClick={() => setNoTools(false)}
                >
                  纯聊天
                </button>
              )}
              {(teamName || lead) && (
                <button
                  className="cc-token"
                  aria-label={"移除 " + (teamName ?? lead)}
                  title={
                    teamIds.map((id) => skills?.find((s) => s.id === id)?.name ?? id).join(" · ") ||
                    "移除团队"
                  }
                  onClick={clearTeam}
                >
                  <span
                    style={{
                      maxWidth: "min(160px,40vw)",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {teamName ?? lead}
                    {teamIds.length > 0 ? " · " + teamIds.length + " 项技能" : ""}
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
              <SkillTokens
                ids={extra}
                skills={skills}
                select={(ids) => onSkill([...teamIds, ...ids])}
              />
            </>
          ),
          removePrefix: extra.length
            ? () => onSkill([...teamIds, ...extra.slice(0, -1)])
            : plan
              ? () => onMode("plan-mode")
              : lead || teamName
                ? clearTeam
                : undefined,
          placeholder: busy
            ? stopping
              ? "正在停止…"
              : "补充这次任务的要求…"
            : auto
              ? "说说想完成的事，团队会自动分工…"
              : lead
                ? "告诉主 Agent 要做什么…"
                : plan
                  ? "描述想规划的任务…"
                  : skillIds.length
                    ? "输入任务…"
                    : "描述你想做的事，输入 / 选择技能或团队",
          onSupplement: busy && !stopping && !supplementing ? onSubmit : undefined,
          supplementAction:
            busy && !stopping && (body.trim() || files.length > 0) ? (
              <button
                type="button"
                className="composer-send-btn composer-send-btn--ready cc-supplement"
                title="补充到本轮，当前步骤结束后接收"
                aria-label={supplementing ? "正在发送补充" : "发送补充"}
                aria-busy={supplementing}
                disabled={supplementing}
                onClick={onSubmit}
              >
                {supplementing ? (
                  <LoaderCircle size={16} className="motion-safe:animate-spin" />
                ) : (
                  <ArrowUp size={16} />
                )}
              </button>
            ) : undefined,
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
                quick={() => show("快捷提示")}

                openGroups={busy || noTools || plan ? undefined : openTeam}

                plan={plan}
                onMode={onMode}
                attach={attach}
                manage={onManage ? () => onManage() : undefined}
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
