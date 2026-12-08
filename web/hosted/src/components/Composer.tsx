import type { VersionReference } from "../api/types";
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent,
  type SetStateAction,
  type ComponentPropsWithRef,
  type ComponentType,
  type KeyboardEvent,
} from "react";
import { api } from "../api/client";
import {
  isApiError,
  reasoningEffortLabels,
  type FileRef,
  type Me,
  type Message,
  type PendingAttachment,
  type ReasoningEffort,
  type Role,
  type RunTask,
  type Skill,
} from "../api/types";
import { generateClientId } from "../lib/id";
import {
  MAX_ATTACHMENTS,
  extractClipboardImages,
  extractDropImages,
  isSupportedImageCandidate,
  prepareImageForUpload,
} from "../lib/image";
import { navigate } from "../lib/router";
import { aiMention as mention, formatErrorMessage } from "../lib/validation";
import type { SendResult } from "../state/useRoom";
import { useApp } from "../state/AppContext";
import { AgentComposer } from "./HostedThread";
import type { ImageCreation } from "./ImageCreation";
import { RunWaitCard } from "./RunWaitCard";
import { RunToolProgress } from "./RunToolProgress";

type ComposerAttachment = {
  localId: string;
  file: File | null;
  previewUrl: string;
  status: "preparing" | "uploading" | "uploaded" | "error";
  progress: number;
  uploaded: FileRef | null;
  error: string | null;
};

function revokeBlobUrl(url: string | undefined) {
  if (url && url.startsWith("blob:")) {
    URL.revokeObjectURL(url);
  }
}

export type ComposerProps = {
  me: Me;
  role: Role;
  skills: Skill[];
  isDesktop: boolean;
  roomId: string;
  privateChat?: boolean;
  modelDialogue?: boolean;
  image?: ImageCreation;
  placeholder?: string;
  quotedVersion?: VersionReference;
  onClearQuote?: () => void;
  initialText?: string;
  workReference?: { title: string; onRemove?: () => void };
  streamingAiMessages: Message[];
  aiConcurrency?: number;
  runApi?: boolean;
  activeRuns?: (RunTask & { question?: string })[];
  stoppingIds: ReadonlySet<string>;
  onStopAi: (messageId: string) => Promise<void>;
  onSend: (
    text: string,
    askAi: boolean,
    skill: string | null,
    effort?: ReasoningEffort,
    attachments?: PendingAttachment[],
  ) => Promise<SendResult>;
  onFocusInput: () => void;
};

const MAX_LENGTH = 4000;
const COUNT_THRESHOLD = 3600;
const partialMention = /(^|[\s\p{P}\p{Script=Han}])@([a-z]*[ \t]*[a-z]*)$/iu;

export type ComposerInputProps = Pick<ComponentPropsWithRef<"textarea">,
  "id" | "ref" | "className" | "rows" | "placeholder" | "onChange" | "onFocus" | "onKeyDown" | "onPaste">;

type Draft = {
  text: string;
  setText: (next: SetStateAction<string>) => void;
  AgentInput?: ComponentType<ComposerInputProps>;
};

export function Composer(props: ComposerProps) {
  return props.privateChat ? <AgentComposer {...props} /> : <RoomComposer {...props} />;
}

function RoomComposer(props: ComposerProps) {
  const [text, setText] = useState(props.initialText ?? "");
  return <ComposerContent {...props} text={text} setText={setText} />;
}

export function ComposerContent({
  me,
  role,
  skills: catalog,
  isDesktop,
  roomId,
  privateChat = false,
  modelDialogue = false,
  image,
  placeholder,
  quotedVersion,
  onClearQuote,
  text,
  setText,
  AgentInput,
  workReference,
  streamingAiMessages,
  aiConcurrency,
  runApi = false,
  activeRuns: runs = [],
  stoppingIds,
  onStopAi,
  onSend,
  onFocusInput,
}: ComposerProps & Draft) {
  const inputId = useId();
  const attachmentMenu = useRef<HTMLDetailsElement>(null);
  const activeRuns = image ? runs.filter(run => !image.runIds.has(run.runId)) : runs;
  const imageMode = Boolean(image?.available && image.open);
  const imageFocusRequest = image?.focusRequest;
  const draftText = useRef(text);
  draftText.current = text;
  const [submitError, setSubmitError] = useState<{ text: string; settings: boolean }>();
  const [dismissMention, setDismissMention] = useState(false);
  const [showSkills, setShowSkills] = useState(false);
  const [selectedSkill, setSkill] = useState<string | null>(null);
  const [effortSelection, setEffortSelection] = useState<{ model: string; level: ReasoningEffort }>();
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const sendingRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const draftAttachmentsRef = useRef<ComposerAttachment[]>([]);
  const controllersRef = useRef<Map<string, AbortController>>(new Map());
  const roomIdRef = useRef(roomId);
  const roleRef = useRef(role);
  const [draftAttachments, setDraftAttachments] = useState<ComposerAttachment[]>([]);
  const [attachmentNotice, setAttachmentNotice] = useState<string | null>(null);
  const [dragState, setDragState] = useState<"idle" | "valid" | "invalid">("idle");
  const { handleUnauthenticated } = useApp();

  roomIdRef.current = roomId;
  roleRef.current = role;
  const canAttach = !modelDialogue || runApi;

  const updateAttachment = useCallback(
    (localId: string, updater: (item: ComposerAttachment) => ComposerAttachment) => {
      setDraftAttachments(prev => {
        let changed = false;
        const next = prev.map(item => {
          if (item.localId !== localId) return item;
          changed = true;
          return updater(item);
        });
        if (!changed) return prev;
        draftAttachmentsRef.current = next;
        return next;
      });
    },
    [],
  );

  const cancelAndClearAttachments = useCallback(() => {
    for (const controller of controllersRef.current.values()) controller.abort();
    controllersRef.current.clear();
    for (const item of draftAttachmentsRef.current) revokeBlobUrl(item.previewUrl);
    draftAttachmentsRef.current = [];
    setDraftAttachments([]);
    setAttachmentNotice(null);
  }, []);

  const startUpload = useCallback(
    async (localId: string, file: File) => {
      if (roleRef.current === "viewer") return;
      const prevController = controllersRef.current.get(localId);
      if (prevController) prevController.abort();
      const controller = new AbortController();
      controllersRef.current.set(localId, controller);
      const targetRoomId = roomIdRef.current;

      updateAttachment(localId, item => ({ ...item, status: "preparing", progress: 0, error: null }));
      try {
        const prepared = await prepareImageForUpload(file, controller.signal);
        if (controller.signal.aborted || roomIdRef.current !== targetRoomId) return;
        updateAttachment(localId, item => ({ ...item, status: "uploading", progress: 0, error: null }));
        const res = await api.uploadRoomImage(targetRoomId, prepared.blob, prepared.mediaType, {
          signal: controller.signal,
          onProgress: percent => {
            if (controller.signal.aborted || roomIdRef.current !== targetRoomId) return;
            updateAttachment(localId, item =>
              item.status === "uploading" ? { ...item, progress: percent } : item);
          },
        });
        if (controller.signal.aborted || roomIdRef.current !== targetRoomId) return;
        updateAttachment(localId, item => ({
          ...item, status: "uploaded", progress: 100, uploaded: res.file, error: null,
        }));
      } catch (err) {
        if (controller.signal.aborted || (err instanceof DOMException && err.name === "AbortError")
          || roomIdRef.current !== targetRoomId) return;
        if (isApiError(err) && err.status === 401) {
          handleUnauthenticated(true);
          return;
        }
        const message = isApiError(err) ? formatErrorMessage(err)
          : err instanceof Error && err.message ? err.message : "上传失败，请重试。";
        updateAttachment(localId, item => ({ ...item, status: "error", error: message }));
      } finally {
        if (controllersRef.current.get(localId) === controller) controllersRef.current.delete(localId);
      }
    },
    [handleUnauthenticated, updateAttachment],
  );

  const enqueueFiles = useCallback((candidates: File[], initialRejected = 0) => {
    if (roleRef.current === "viewer") return;
    const valid: File[] = [];
    let rejected = initialRejected;
    for (const file of candidates) {
      if (isSupportedImageCandidate(file)) valid.push(file);
      else rejected += 1;
    }
    const currentCount = draftAttachmentsRef.current.length;
    const remaining = Math.max(0, MAX_ATTACHMENTS - currentCount);
    if (valid.length === 0) {
      if (rejected > 0) setAttachmentNotice("仅支持 JPEG、PNG、WebP 和 GIF 图片。");
      return;
    }
    if (remaining === 0) {
      setAttachmentNotice(`每条消息最多发送 ${MAX_ATTACHMENTS} 张图片。`);
      return;
    }
    const accepted = valid.slice(0, remaining);
    const overflow = valid.length - accepted.length;
    if (overflow > 0 && rejected > 0) {
      setAttachmentNotice(`每条消息最多发送 ${MAX_ATTACHMENTS} 张图片，已跳过不支持的文件和超出部分。`);
    } else if (overflow > 0) {
      setAttachmentNotice(`每条消息最多发送 ${MAX_ATTACHMENTS} 张图片，已保留前 ${MAX_ATTACHMENTS} 张。`);
    } else if (rejected > 0) {
      setAttachmentNotice("已跳过不支持的文件，仅支持 JPEG、PNG、WebP 和 GIF 图片。");
    } else {
      setAttachmentNotice(null);
    }
    const newItems: ComposerAttachment[] = accepted.map(file => ({
      localId: generateClientId(), file, previewUrl: URL.createObjectURL(file),
      status: "preparing", progress: 0, uploaded: null, error: null,
    }));
    const nextList = [...draftAttachmentsRef.current, ...newItems];
    draftAttachmentsRef.current = nextList;
    setDraftAttachments(nextList);
    setSubmitError(undefined);
    for (const item of newItems) {
      if (item.file) void startUpload(item.localId, item.file);
    }
  }, [startUpload]);

  const removeAttachment = useCallback((localId: string) => {
    const controller = controllersRef.current.get(localId);
    if (controller) {
      controller.abort();
      controllersRef.current.delete(localId);
    }
    const target = draftAttachmentsRef.current.find(item => item.localId === localId);
    if (target) revokeBlobUrl(target.previewUrl);
    setDraftAttachments(prev => {
      const next = prev.filter(item => item.localId !== localId);
      draftAttachmentsRef.current = next;
      return next;
    });
    setAttachmentNotice(null);
  }, []);

  const retryAttachment = useCallback((localId: string) => {
    const target = draftAttachmentsRef.current.find(item => item.localId === localId);
    if (!target || !target.file || target.status !== "error") return;
    setAttachmentNotice(null);
    void startUpload(target.localId, target.file);
  }, [startUpload]);

  useEffect(() => {
    setSubmitError(undefined);
    return () => cancelAndClearAttachments();
  }, [cancelAndClearAttachments, roomId]);

  useEffect(() => {
    if (role === "viewer") cancelAndClearAttachments();
  }, [cancelAndClearAttachments, role]);

  function addFiles(files: File[], rejected = 0) {
    if (imageMode) void image?.upload(files, rejected);
    else enqueueFiles(files, rejected);
  }

  const handleFileInputChange = (e: ChangeEvent<HTMLInputElement>) => {
    const selected = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = "";
    if (selected.length > 0) addFiles(selected);
  };

  const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    if (role === "viewer") return;
    const { files, rejectedCount, shouldPreventDefault } = extractClipboardImages(e.clipboardData);
    if (files.length === 0 && rejectedCount === 0) return;
    if (shouldPreventDefault) e.preventDefault();
    addFiles(files, rejectedCount);
  };

  const hasDraggedFiles = (data: DataTransfer | null) =>
    Boolean(data && Array.from(data.types).includes("Files"));

  const classifyDraggedFiles = (data: DataTransfer | null): "valid" | "invalid" => {
    if (!data?.items || data.items.length === 0) return "valid";
    const fileItems = Array.from(data.items).filter(item => item.kind === "file");
    if (fileItems.length === 0) return "valid";
    const hasKnownType = fileItems.some(item => item.type.length > 0);
    if (!hasKnownType) return "valid";
    const hasSupportedImage = fileItems.some(item => {
      const mime = item.type.toLowerCase();
      return mime === "" || (mime.startsWith("image/") && mime !== "image/svg+xml");
    });
    return hasSupportedImage ? "valid" : "invalid";
  };

  useEffect(() => {
    if (dragState === "idle") return;
    const resetDrag = () => setDragState("idle");
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") resetDrag();
    };
    window.addEventListener("dragend", resetDrag);
    window.addEventListener("drop", resetDrag);
    window.addEventListener("blur", resetDrag);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("dragend", resetDrag);
      window.removeEventListener("drop", resetDrag);
      window.removeEventListener("blur", resetDrag);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [dragState]);

  const handleDragEnter = (e: DragEvent<HTMLDivElement>) => {
    if (role === "viewer" || !hasDraggedFiles(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    setDragState(classifyDraggedFiles(e.dataTransfer));
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (role === "viewer" || !hasDraggedFiles(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    const nextState = classifyDraggedFiles(e.dataTransfer);
    e.dataTransfer.dropEffect = nextState === "invalid" ? "none" : "copy";
    if (dragState !== nextState) setDragState(nextState);
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (role === "viewer" || !hasDraggedFiles(e.dataTransfer)) return;
    const related = e.relatedTarget as Node | null;
    if (related && e.currentTarget.contains(related)) return;
    setDragState("idle");
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    if (role === "viewer" || !hasDraggedFiles(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    setDragState("idle");
    const { files, rejectedCount } = extractDropImages(e.dataTransfer);
    if (files.length > 0 || rejectedCount > 0) addFiles(files, rejectedCount);
  };

  const trimmed = text.trim();
  const mentioned = !privateChat && mention.test(trimmed);
  const automaticMention = !privateChat && Boolean(workReference) && !mentioned;
  const requestText = automaticMention && trimmed ? `@CoCraft AI ${trimmed}` : trimmed;
  const length = Array.from(requestText).length;
  const askAi = privateChat || mentioned || automaticMention;
  const candidate = partialMention.exec(text)?.[2]?.toLowerCase().replace(/[ \t]+/g, " ");
  const suggestMention = !privateChat && !mentioned && !dismissMention
    && candidate !== undefined && "cocraft ai".startsWith(candidate);
  const skills = catalog.filter(item => !me.skillPreferences.disabled.includes(item.slug));
  const requestedSkill = selectedSkill ?? me.skillPreferences.defaultSkill;
  const skill = requestedSkill === "auto" || requestedSkill === "none" || skills.some(item => item.slug === requestedSkill)
    ? requestedSkill : "none";
  const selectedDescription = skills.find(item => item.slug === skill)?.description;
  const { source, own, defaultAvailable, userGatewayAllowed, quota, reasoningEfforts = [] } = me.model;
  const modelKey = source === "own" ? `${own?.baseURL}\n${own?.chatModel}` : source;
  const effort = privateChat && effortSelection?.model === modelKey && reasoningEfforts.includes(effortSelection.level)
    ? effortSelection.level : undefined;
  const privateModelError = source === "own"
    ? !own?.baseURL || !own.chatModel ? "你的网关还没设置完整。" : ""
    : !defaultAvailable ? "管理员还没有配置默认模型。" : "";
  const activeStreamingCount = streamingAiMessages.length;
  const maxConcurrency = privateChat ? 1 : Math.max(1, aiConcurrency ?? 3);
  const singleStreaming = streamingAiMessages[0] ?? null;
  const atConcurrencyLimit = !privateChat && activeStreamingCount >= maxConcurrency;
  let precheck = "";
  if (askAi) {
    if (atConcurrencyLimit && !runApi) precheck = `AI 正在回答 ${activeStreamingCount}/${maxConcurrency}，稍等一下`;
    else if (privateChat && privateModelError) precheck = privateModelError;
    else if ((!privateChat || source === "default") && quota.used >= quota.limit) precheck = "今天的共享 AI 额度已用完。";
  }
  const hasAttachments = draftAttachments.length > 0;
  const hasUploading = draftAttachments.some(item => item.status === "preparing" || item.status === "uploading");
  const firstUploadError = draftAttachments.find(item => item.status === "error") ?? null;
  const allAttachmentsReady = draftAttachments.every(item => item.status === "uploaded" && item.uploaded !== null);
  const canSend = imageMode ? length > 0 && length <= MAX_LENGTH && !image?.active && !image?.busy
    : (length > 0 || (!automaticMention && canAttach && hasAttachments)) && length <= MAX_LENGTH && !precheck
    && !(privateChat && activeStreamingCount > 0 && !runApi) && (!canAttach || allAttachmentsReady)
    && (!mentioned || Boolean(trimmed.replace(mention, "$1").trim()));
  const showVisionHint = !imageMode && askAi && hasAttachments && !me.model.vision && !precheck;

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 44), imageMode ? 82 : 120)}px`;
  }, [text, imageMode]);

  useEffect(() => {
    if (quotedVersion) textareaRef.current?.focus();
  }, [quotedVersion]);

  useEffect(() => {
    if (imageMode) textareaRef.current?.focus();
  }, [imageMode, imageFocusRequest]);

  async function triggerSend() {
    if (imageMode) {
      if (canSend && await image?.submit(trimmed) && draftText.current === text) setText("");
      return;
    }
    if (sendingRef.current) return;
    if (!canSend) {
      if (canAttach && hasUploading) setAttachmentNotice("图片还在上传，完成后即可发送。");
      else if (canAttach && firstUploadError) setAttachmentNotice("有图片上传失败，请重试或移除后再发送。");
      return;
    }
    const sendRoomId = roomIdRef.current;
    const sendingAttachments: PendingAttachment[] = canAttach
      ? draftAttachments.map(item => ({ ...item.uploaded!, previewUrl: item.previewUrl }))
      : [];
    setSubmitError(undefined);
    setAttachmentNotice(null);
    setText("");
    // previewUrl 的所有权移交给 useRoom，这里不回收。
    draftAttachmentsRef.current = [];
    setDraftAttachments([]);
    sendingRef.current = true;
    let result: SendResult;
    try {
      result = await onSend(requestText, askAi, privateChat ? skill : null, effort, sendingAttachments);
    } finally {
      sendingRef.current = false;
    }
    if (!result.ok && !result.networkError) {
      if (roomIdRef.current !== sendRoomId) {
        for (const att of result.restoreDraft.attachments) revokeBlobUrl(att.previewUrl);
        return;
      }
      setText(draft => draft || (automaticMention ? trimmed : result.restoreDraft.text));
      if (result.restoreDraft.attachments.length > 0) {
        const restored: ComposerAttachment[] = result.restoreDraft.attachments.map(att => ({
          localId: generateClientId(), file: null, previewUrl: att.previewUrl ?? att.url,
          status: "uploaded", progress: 100,
          uploaded: { id: att.id, mediaType: att.mediaType, size: att.size, width: att.width, height: att.height, url: att.url },
          error: null,
        }));
        draftAttachmentsRef.current = restored;
        setDraftAttachments(restored);
      }
      setSubmitError({
        text: formatErrorMessage(result.error),
        settings: privateChat && userGatewayAllowed &&
          ["model_not_configured", "default_model_unavailable", "quota_exceeded", "quota_exceeded_global"].includes(result.error.code),
      });
    }
  }

  function insertMention() {
    setText(value => value.replace(partialMention, "$1@CoCraft AI "));
    textareaRef.current?.focus();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape" && suggestMention) {
      event.stopPropagation();
      setDismissMention(true);
    }
    if (event.key !== "Enter" || event.shiftKey || (!isDesktop && !event.ctrlKey && !event.metaKey)) return;
    event.preventDefault();
    if (suggestMention) insertMention();
    else void triggerSend();
  }

  const stoppableStreaming = streamingAiMessages.filter(
    item => role === "owner" || item.author?.id === me.id,
  );
  const singleStopTarget = stoppableStreaming.length === 1 && activeStreamingCount === 1
    ? stoppableStreaming[0]!
    : null;
  const canStopPrivate = Boolean(singleStreaming && (role === "owner" || singleStreaming.author?.id === me.id));
  const isStoppingPrivate = Boolean(singleStreaming && stoppingIds.has(singleStreaming.id));
  const isStoppingSingle = Boolean(singleStopTarget && stoppingIds.has(singleStopTarget.id));

  const attachmentIcon = <svg width="16" height="16" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 5v14M5 12h14" />
  </svg>;
  const pickDisabled = imageMode ? !image?.canUpload : draftAttachments.length >= MAX_ATTACHMENTS;
  const uploadLabel = imageMode ? "添加参考图" : "上传图片";
  const pickFile = () => {
    if (attachmentMenu.current) attachmentMenu.current.open = false;
    fileInputRef.current?.click();
  };
  const imagePickButton = (canAttach || image?.available) && <>
    <input ref={fileInputRef} type="file" accept={imageMode ? "image/png,image/jpeg,image/webp" : "image/*"}
      multiple className="sr-only" tabIndex={-1} aria-hidden="true" onChange={handleFileInputChange} />
    {image?.available ? <details className="composer-attachment-menu" ref={attachmentMenu}
      onKeyDown={event => {
        if (event.key !== "Escape" || !event.currentTarget.open) return;
        event.currentTarget.open = false;
        event.currentTarget.querySelector("summary")?.focus();
      }} onBlur={event => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
      }}>
      <summary className="image-pick-btn" aria-label="附件">{attachmentIcon}<span>附件</span></summary>
      <div className="composer-attachment-menu__items">
        {(imageMode ? image.canUpload || image.references.length > 0 : canAttach) &&
          <button type="button" disabled={pickDisabled} onClick={pickFile}>{uploadLabel}</button>}
        <button type="button" onClick={() => {
          if (attachmentMenu.current) attachmentMenu.current.open = false;
          image.setOpen(!imageMode);
          textareaRef.current?.focus();
        }}>{imageMode ? "返回对话" : "创作图片"}</button>
      </div>
    </details> : <button type="button" className="image-pick-btn" disabled={pickDisabled}
      aria-label="附件" onClick={pickFile}>{attachmentIcon}
      <span>{hasAttachments ? `附件 ${draftAttachments.length}/${MAX_ATTACHMENTS}` : "附件"}</span>
    </button>}
  </>;

  const tools = privateChat && <div className="composer__toolbar composer__toolbar--model">
    {!imageMode && <button type="button" className="ask-ai-toggle" aria-expanded={showSkills}
      onClick={() => setShowSkills(value => !value)}>技能</button>}
    {!imageMode && reasoningEfforts.length > 0 && (
      <select className="input composer__effort" aria-label="思考强度" value={effort ?? ""}
        onChange={event => {
          const level = event.target.value as ReasoningEffort | "";
          setEffortSelection(level ? { model: modelKey, level } : undefined);
        }}>
        <option value="">思考 · 默认</option>
        {reasoningEfforts.map(level => <option key={level} value={level}>思考 · {reasoningEffortLabels[level]}</option>)}
      </select>
    )}
    {imagePickButton}
    {!imageMode && hasUploading ? <span className="composer__toolbar-note">图片上传中…</span> : null}
  </div>;
  const skillPicker = privateChat && !imageMode && showSkills && <div className="skill-area">
    <div className="skill-strip" role="group" aria-label="选择技能">
      {[{ slug: "none", name: "不使用" }, { slug: "auto", name: "自动" }, ...skills].map(item => (
        <button key={item.slug} type="button" className={`skill-chip${skill === item.slug ? " is-active" : ""}`}
          aria-pressed={skill === item.slug} onClick={() => setSkill(item.slug)}>
          <span className="skill-chip__pill">{item.name}</span>
        </button>
      ))}
    </div>
    {selectedDescription && <p className="skill-desc">{selectedDescription}</p>}
  </div>;
  const inputProps = {
    id: inputId,
    ref: textareaRef,
    className: "composer__textarea",
    rows: 1,
    placeholder: imageMode ? "描述想生成或修改的图片…" :
      placeholder ?? (privateChat ? "发消息" : isDesktop ? "发消息，或 @CoCraft AI…" : "发消息或 @ 点名"),
    onChange: (event: ChangeEvent<HTMLTextAreaElement>) => {
      if (!AgentInput) setText(event.target.value);
      if (imageMode) image?.change();
      setDismissMention(false);
      if (submitError) setSubmitError(undefined);
    },
    onFocus: onFocusInput,
    onKeyDown: handleKeyDown,
    onPaste: canAttach || imageMode ? handlePaste : undefined,
  };
  const input = <>
    <label className="sr-only" htmlFor={inputId}>{imageMode ? "图片描述" : "输入消息"}</label>
    {AgentInput ? <AgentInput {...inputProps} />
      : <textarea {...inputProps} value={text} />}
  </>;
  const attachmentStrip = canAttach && hasAttachments ? (
    <div className="composer-attachments" aria-label="待发送图片">
      <div className="composer-attachments__strip" role="list">
        {draftAttachments.map((item, idx) => (
          <div key={item.localId} role="listitem"
            className={`composer-thumb${item.status === "error" ? " is-error" : ""}${item.status === "preparing" || item.status === "uploading" ? " is-busy" : ""}`}>
            <img src={item.previewUrl} alt={`待发送图片 ${idx + 1}`} className="composer-thumb__img" />
            {item.status === "preparing" || item.status === "uploading" ? (
              <div className="composer-thumb__progress" role="status">
                <span className="composer-thumb__pct">
                  {item.status === "preparing" ? "处理中" : `${item.progress}%`}
                </span>
                <span className="composer-thumb__bar" aria-hidden="true">
                  <span className="composer-thumb__bar-fill"
                    style={{ width: `${item.status === "preparing" ? 18 : Math.max(8, item.progress)}%` }} />
                </span>
              </div>
            ) : null}
            {item.status === "error" ? (
              <div className="composer-thumb__error-mask">
                {item.file ? (
                  <button type="button" className="composer-thumb__retry"
                    aria-label={`重新上传第 ${idx + 1} 张图片`} onClick={() => retryAttachment(item.localId)}>重试</button>
                ) : <span className="composer-thumb__failed-label">失败</span>}
              </div>
            ) : null}
            <button type="button" className="composer-thumb__remove"
              aria-label={`移除第 ${idx + 1} 张图片`} onClick={() => removeAttachment(item.localId)}>×</button>
          </div>
        ))}
      </div>
      {firstUploadError?.error ? (
        <p className="composer-attachments__err" role="alert">{firstUploadError.error}</p>
      ) : null}
    </div>
  ) : null;

  const send = <div className="composer__send-col">
    {length > COUNT_THRESHOLD && (
      <span className={`composer__counter${length > MAX_LENGTH ? " is-over" : ""}`} aria-live="polite">
        {length} / {MAX_LENGTH}
      </span>
    )}
    {privateChat && !imageMode && singleStreaming && canStopPrivate && (!runApi || !canSend) ? (
      <button type="button" className="btn btn--danger-outline btn--compact personal-run__stop"
        aria-label={isStoppingPrivate ? "正在停止" : "停止生成"}
        title={modelDialogue ? (isStoppingPrivate ? "正在停止" : "停止生成") : undefined}
        disabled={isStoppingPrivate} onClick={() => void onStopAi(singleStreaming.id)}>
        {modelDialogue && <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
          <rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" />
        </svg>}
        <span className={modelDialogue ? "sr-only" : undefined}>{isStoppingPrivate ? "停止中…" : "停止"}</span>
      </button>
    ) : (
      <button type="button" className={`composer__send${askAi ? " is-ai" : ""}${imageMode ? " composer__send--image" : ""}`}
        title={imageMode ? "生成图片" : modelDialogue ? "发送消息" : undefined}
        disabled={!canSend} onClick={() => void triggerSend()}>
        {modelDialogue && !imageMode && <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
          strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 19V5m-6 6 6-6 6 6" />
        </svg>}
        <span className={modelDialogue && !imageMode ? "sr-only" : undefined}>{imageMode ? image?.busy ? "处理中…" : image?.references.length ? "修改图片" : "生成图片" : "发送"}</span>
      </button>
    )}
  </div>;

  return (
    <div className="composer-wrap">
      {quotedVersion && <div className="candidate-quote">
        <span>引用《{quotedVersion.title}》</span>
        <button type="button" className="btn-link btn-link--compact" onClick={onClearQuote}>取消引用</button>
      </div>}
      {privateChat && activeRuns.filter(run => run.status === "SUSPENDED").map(run =>
        <RunWaitCard key={`${run.runId}:${run.messageRevision ?? ""}`} runId={run.runId} />)}
      {privateChat && activeRuns.some(run => run.toolProgress?.some(tool => ["FAILED", "DENIED", "UNKNOWN"].includes(tool.status)))
        && <p className="run-wait__error" role="alert">部分工具未完成。打开运行中任务查看详情；结果待核实时请勿重复执行。</p>}
      {privateChat && activeRuns.length > 0 && (
        <details className="run-tasks">
          <summary>运行中任务（{activeRuns.length}）</summary>
          <ul>
            {activeRuns.map((run, index) => {
              const queued = run.status === "QUEUED" || run.status === "CREATED";
              const label = queued ? "排队中" : run.status === "SUSPENDED" ?
                  run.waitReason === "approval" ? "等待确认" : run.waitReason === "input" ? "等待补充"
                    : run.waitReason === "external" ? "等待外部结果" : "等待恢复"
                : run.status === "CANCELLING" ? "正在停止" : "正在生成";
              const stopping = stoppingIds.has(run.aiMessageId) || run.status === "CANCELLING";
              return <li key={run.runId}><div className="run-tasks__row">
                <span className="run-tasks__label" title={run.question}>{index + 1}. {label}{run.question && ` · ${run.question}`}</span>
                <button type="button" className="btn-link btn-link--compact" aria-label={`${queued ? "取消排队" : "停止任务"} ${index + 1}`}
                  disabled={stopping} onClick={() => void onStopAi(run.aiMessageId)}>{queued ? "取消排队" : "停止任务"}</button>
                </div>
                {run.toolProgress && <RunToolProgress tools={run.toolProgress} />}
              </li>;
            })}
          </ul>
        </details>
      )}
      {activeStreamingCount > 0 && !privateChat && (
        <div className="ai-status-bar" role="status">
          <div className="ai-status-bar__inner">
            <div className="ai-status-bar__left">
              <span className="ai-status-dot" aria-hidden="true" />
              <span className="ai-status-bar__text">
                {activeStreamingCount > 1
                  ? `CoCraft AI 正在回答 ${activeStreamingCount}/${maxConcurrency}`
                  : "CoCraft AI 正在回复"}
              </span>
            </div>
            {singleStopTarget && (
              <button type="button" className="btn btn--danger-outline btn--compact ai-status-bar__stop"
                disabled={isStoppingSingle} onClick={() => void onStopAi(singleStopTarget.id)}>
                {isStoppingSingle ? "正在停止…" : "停止"}
              </button>
            )}
          </div>
        </div>
      )}

      {role === "viewer" ? (
        <div className="viewer-bar" role="note">你是只读成员，可以查看讨论，不能发言。</div>
      ) : (
        <div className={`composer${dragState !== "idle" ? " is-dragging" : ""}${dragState === "invalid" ? " is-dragging-invalid" : ""}`}
          onDragEnter={canAttach || imageMode ? handleDragEnter : undefined}
          onDragOver={canAttach || imageMode ? handleDragOver : undefined}
          onDragLeave={canAttach || imageMode ? handleDragLeave : undefined}
          onDrop={canAttach || imageMode ? handleDrop : undefined}>
          <div className="composer__inner">
            {dragState !== "idle" ? (
              <div className={`composer-drop-hint${dragState === "invalid" ? " is-invalid" : ""}`} aria-hidden="true">
                <span>{dragState === "invalid" ? "仅支持拖入 JPEG、PNG、WebP、GIF 图片" : "松开即可添加图片"}</span>
              </div>
            ) : null}
            {!modelDialogue && <>{tools}{skillPicker}</>}
            {workReference && <div className="composer__notice">
              <span className="room-goal-text">{privateChat ? "基于" : "请 CoCraft AI 参考"}「{workReference.title}」</span>
              {workReference.onRemove && <button type="button" className="btn-link btn-link--compact"
                onClick={workReference.onRemove}>移除引用</button>}
            </div>}
            {!privateChat && workReference && imagePickButton}
            {imageMode ? <>
              <div className="composer__notice">
                <span>创作图片</span>
                <button type="button" className="btn-link btn-link--compact" onClick={() => {
                  image?.setOpen(false);
                  textareaRef.current?.focus();
                }}>返回对话</button>
              </div>
              {image?.options}
              {image?.feedback}
            </> : attachmentStrip}
            {suggestMention && <div className="composer__mention">
              <button type="button" className="btn btn--secondary btn--compact"
                onMouseDown={event => event.preventDefault()} onClick={insertMention}>@CoCraft AI</button>
            </div>}
            {showVisionHint && <div className="composer__notice composer__notice--warn" role="status">
              <span>
                {me.model.source === "own"
                  ? "当前模型未开启看图，AI 只会看到文字和图片数量。"
                  : "当前默认模型不支持看图，AI 只会看到文字和图片数量。"}
              </span>
              {me.model.source === "own" || userGatewayAllowed ? (
                <button type="button" className="btn-link btn-link--compact" onClick={() => navigate("/settings?section=models")}>去设置</button>
              ) : null}
            </div>}
            {!imageMode && attachmentNotice && <div className="composer__notice composer__notice--warn" role="status">
              <span>{attachmentNotice}</span>
            </div>}
            {!imageMode && precheck && <div className="composer__notice composer__notice--warn" role="status">
              <span>{precheck}</span>
              {privateChat && userGatewayAllowed && activeStreamingCount === 0 && (
                <button type="button" className="btn-link btn-link--compact" onClick={() => navigate("/settings?section=models")}>去设置</button>
              )}
            </div>}
            {!imageMode && submitError && <div className="composer__notice composer__notice--danger" role="alert">
              <span>{submitError.text}</span>
              {submitError.settings && (
                <button type="button" className="btn-link btn-link--compact" onClick={() => navigate("/settings?section=models")}>去设置</button>
              )}
            </div>}

            {modelDialogue ? (
              <div className="model-composer">
                {input}
                <div className="model-composer__footer">{tools}{send}</div>
                {skillPicker}
              </div>
            ) : <div className="composer__row">{input}{send}</div>}
          </div>
        </div>
      )}
    </div>
  );
}
