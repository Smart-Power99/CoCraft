import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
} from "react";
import { api } from "../api/client";
import {
  isApiError,
  type FileRef,
  type Me,
  type Message,
  type PendingAttachment,
  type Role,
  type Skill,
} from "../api/types";
import { Ink } from "../ink";
import { generateClientId } from "../lib/id";
import {
  MAX_ATTACHMENTS,
  extractClipboardImages,
  extractDropImages,
  isSupportedImageCandidate,
  prepareImageForUpload,
} from "../lib/image";
import { navigate } from "../lib/router";
import { formatErrorMessage } from "../lib/validation";
import { useApp } from "../state/AppContext";
import type { SendResult } from "../state/useRoom";
import { HandCheck, InkRule, Tape } from "./PaperProps";

type ComposerProps = {
  roomId: string;
  me: Me;
  role: Role;
  skills: Skill[];
  isDesktop: boolean;
  streamingAiMessage: Message | null;
  stoppingId: string | null;
  onStopAi: (messageId: string) => Promise<void>;
  onSend: (
    text: string,
    askAi: boolean,
    skill: string | null,
    attachments?: PendingAttachment[],
  ) => Promise<SendResult>;
  onFocusInput: () => void;
};

type PrecheckState = {
  blocked: boolean;
  message: string;
  showSettings: boolean;
} | null;

type ComposerAttachment = {
  localId: string;
  file: File | null;
  previewUrl: string;
  status: "preparing" | "uploading" | "uploaded" | "error";
  progress: number;
  uploaded: FileRef | null;
  error: string | null;
};

const MAX_LENGTH = 4000;
const COUNT_THRESHOLD = 3600;

function revokeBlobUrl(url: string | undefined) {
  if (url && url.startsWith("blob:")) {
    URL.revokeObjectURL(url);
  }
}

export function Composer({
  roomId,
  me,
  role,
  skills,
  isDesktop,
  streamingAiMessage,
  stoppingId,
  onStopAi,
  onSend,
  onFocusInput,
}: ComposerProps) {
  const { handleUnauthenticated } = useApp();
  const [text, setText] = useState("");
  const [askAi, setAskAi] = useState(false);
  const [skill, setSkill] = useState<string>("auto");
  const [draftAttachments, setDraftAttachments] = useState<ComposerAttachment[]>([]);
  const [attachmentNotice, setAttachmentNotice] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [submitError, setSubmitError] = useState<{
    message: string;
    showSettings?: boolean;
  } | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const draftAttachmentsRef = useRef<ComposerAttachment[]>([]);
  const controllersRef = useRef<Map<string, AbortController>>(new Map());
  const roomIdRef = useRef(roomId);
  const roleRef = useRef(role);
  const dragDepthRef = useRef(0);

  roomIdRef.current = roomId;
  roleRef.current = role;

  const cancelAndClearAttachments = useCallback(() => {
    for (const controller of controllersRef.current.values()) {
      controller.abort();
    }
    controllersRef.current.clear();
    for (const item of draftAttachmentsRef.current) {
      revokeBlobUrl(item.previewUrl);
    }
    draftAttachmentsRef.current = [];
    setDraftAttachments([]);
    setAttachmentNotice(null);
    setIsDragging(false);
    dragDepthRef.current = 0;
  }, []);

  // Cancel unfinished uploads and clean up local object URLs on room switch or unmount
  useEffect(() => {
    setSubmitError(null);
    return () => {
      cancelAndClearAttachments();
    };
  }, [cancelAndClearAttachments, roomId]);

  // If role becomes read-only while drafting attachments, cancel uploads and clean up
  useEffect(() => {
    if (role === "viewer") {
      cancelAndClearAttachments();
    }
  }, [cancelAndClearAttachments, role]);

  const adjustHeight = () => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    const nextHeight = Math.min(Math.max(el.scrollHeight, 44), 120);
    el.style.height = `${nextHeight}px`;
  };

  useEffect(() => {
    adjustHeight();
  }, [text]);

  const updateAttachment = useCallback(
    (localId: string, updater: (item: ComposerAttachment) => ComposerAttachment) => {
      setDraftAttachments((prev) => {
        let changed = false;
        const next = prev.map((item) => {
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

  const startUpload = useCallback(
    async (localId: string, file: File) => {
      if (roleRef.current === "viewer") return;
      const prevController = controllersRef.current.get(localId);
      if (prevController) {
        prevController.abort();
      }
      const controller = new AbortController();
      controllersRef.current.set(localId, controller);
      const targetRoomId = roomIdRef.current;

      updateAttachment(localId, (item) => ({
        ...item,
        status: "preparing",
        progress: 0,
        error: null,
      }));

      try {
        const prepared = await prepareImageForUpload(file, controller.signal);
        if (controller.signal.aborted || roomIdRef.current !== targetRoomId) return;

        updateAttachment(localId, (item) => ({
          ...item,
          status: "uploading",
          progress: 0,
          error: null,
        }));

        const res = await api.uploadRoomImage(
          targetRoomId,
          prepared.blob,
          prepared.mediaType,
          {
            signal: controller.signal,
            onProgress: (percent) => {
              if (controller.signal.aborted || roomIdRef.current !== targetRoomId) return;
              updateAttachment(localId, (item) =>
                item.status === "uploading" ? { ...item, progress: percent } : item,
              );
            },
          },
        );
        if (controller.signal.aborted || roomIdRef.current !== targetRoomId) return;

        updateAttachment(localId, (item) => ({
          ...item,
          status: "uploaded",
          progress: 100,
          uploaded: res.file,
          error: null,
        }));
      } catch (err) {
        if (
          controller.signal.aborted ||
          (err instanceof DOMException && err.name === "AbortError") ||
          roomIdRef.current !== targetRoomId
        ) {
          return;
        }
        if (isApiError(err) && err.status === 401) {
          handleUnauthenticated(true);
          return;
        }
        const message = isApiError(err)
          ? formatErrorMessage(err)
          : err instanceof Error && err.message
            ? err.message
            : "上传失败，请重试。";
        updateAttachment(localId, (item) => ({
          ...item,
          status: "error",
          error: message,
        }));
      } finally {
        if (controllersRef.current.get(localId) === controller) {
          controllersRef.current.delete(localId);
        }
      }
    },
    [handleUnauthenticated, updateAttachment],
  );

  const enqueueFiles = useCallback(
    (candidates: File[], initialRejected = 0) => {
      if (roleRef.current === "viewer") return;
      const valid: File[] = [];
      let rejected = initialRejected;

      for (const file of candidates) {
        if (isSupportedImageCandidate(file)) {
          valid.push(file);
        } else {
          rejected += 1;
        }
      }

      const currentCount = draftAttachmentsRef.current.length;
      const remaining = Math.max(0, MAX_ATTACHMENTS - currentCount);

      if (valid.length === 0) {
        if (rejected > 0) {
          setAttachmentNotice("仅支持 JPEG、PNG、WebP 和 GIF 图片。");
        }
        return;
      }

      if (remaining === 0) {
        setAttachmentNotice(`每条消息最多发送 ${MAX_ATTACHMENTS} 张图片。`);
        return;
      }

      const accepted = valid.slice(0, remaining);
      const overflow = valid.length - accepted.length;

      if (overflow > 0 && rejected > 0) {
        setAttachmentNotice(
          `每条消息最多发送 ${MAX_ATTACHMENTS} 张图片，已跳过不支持的文件和超出部分。`,
        );
      } else if (overflow > 0) {
        setAttachmentNotice(`每条消息最多发送 ${MAX_ATTACHMENTS} 张图片，已保留前 ${MAX_ATTACHMENTS} 张。`);
      } else if (rejected > 0) {
        setAttachmentNotice("已跳过不支持的文件，仅支持 JPEG、PNG、WebP 和 GIF 图片。");
      } else {
        setAttachmentNotice(null);
      }

      const newItems: ComposerAttachment[] = accepted.map((file) => ({
        localId: generateClientId(),
        file,
        previewUrl: URL.createObjectURL(file),
        status: "preparing",
        progress: 0,
        uploaded: null,
        error: null,
      }));

      const nextList = [...draftAttachmentsRef.current, ...newItems];
      draftAttachmentsRef.current = nextList;
      setDraftAttachments(nextList);
      setSubmitError(null);

      for (const item of newItems) {
        if (item.file) {
          void startUpload(item.localId, item.file);
        }
      }
    },
    [startUpload],
  );

  const removeAttachment = useCallback((localId: string) => {
    const controller = controllersRef.current.get(localId);
    if (controller) {
      controller.abort();
      controllersRef.current.delete(localId);
    }
    const target = draftAttachmentsRef.current.find((item) => item.localId === localId);
    if (target) {
      revokeBlobUrl(target.previewUrl);
    }
    setDraftAttachments((prev) => {
      const next = prev.filter((item) => item.localId !== localId);
      draftAttachmentsRef.current = next;
      return next;
    });
    setAttachmentNotice(null);
  }, []);

  const retryAttachment = useCallback(
    (localId: string) => {
      const target = draftAttachmentsRef.current.find((item) => item.localId === localId);
      if (!target || !target.file || target.status !== "error") return;
      setAttachmentNotice(null);
      void startUpload(target.localId, target.file);
    },
    [startUpload],
  );

  const handleFileInputChange = (e: ChangeEvent<HTMLInputElement>) => {
    const selected = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = "";
    if (selected.length > 0) {
      enqueueFiles(selected);
    }
  };

  const handlePaste = (e: ClipboardEvent<HTMLDivElement>) => {
    if (role === "viewer") return;
    const { files, rejectedCount, shouldPreventDefault } = extractClipboardImages(
      e.clipboardData,
    );
    if (files.length === 0 && rejectedCount === 0) return;
    if (shouldPreventDefault) {
      e.preventDefault();
    }
    enqueueFiles(files, rejectedCount);
  };

  const hasDraggedFiles = (e: DragEvent<HTMLDivElement>) =>
    Array.from(e.dataTransfer.types).includes("Files");

  const handleDragEnter = (e: DragEvent<HTMLDivElement>) => {
    if (role === "viewer" || !hasDraggedFiles(e)) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setIsDragging(true);
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (role === "viewer" || !hasDraggedFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (role === "viewer" || !hasDraggedFiles(e)) return;
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDragging(false);
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    if (role === "viewer" || !hasDraggedFiles(e)) return;
    e.preventDefault();
    dragDepthRef.current = 0;
    setIsDragging(false);
    const { files, rejectedCount } = extractDropImages(e.dataTransfer);
    if (files.length > 0 || rejectedCount > 0) {
      enqueueFiles(files, rejectedCount);
    }
  };

  const precheck: PrecheckState = useMemo(() => {
    if (!askAi) return null;
    if (streamingAiMessage) {
      return {
        blocked: true,
        message: "AI 还在回复上一条，等它结束再问。",
        showSettings: false,
      };
    }
    const { model } = me;
    if (model.source === "default") {
      if (!model.defaultAvailable) {
        return {
          blocked: true,
          message: "管理员还没有配置默认模型。",
          showSettings: model.userGatewayAllowed,
        };
      }
      if (model.quota.limit > 0 && model.quota.used >= model.quota.limit) {
        const suffix = model.userGatewayAllowed
          ? "可以改用自己的网关。"
          : "明天 0 点恢复。";
        return {
          blocked: true,
          message: `今天的默认额度用完了（${model.quota.used}/${model.quota.limit}）。${suffix}`,
          showSettings: model.userGatewayAllowed,
        };
      }
    } else {
      if (!model.own?.baseURL || !model.own?.chatModel) {
        return {
          blocked: true,
          message: "你的网关还没设置完整。",
          showSettings: true,
        };
      }
    }
    return null;
  }, [askAi, me, streamingAiMessage]);

  const selectedSkillObj = useMemo(
    () => (skill !== "auto" ? skills.find((s) => s.slug === skill) ?? null : null),
    [skill, skills],
  );

  const trimmed = text.trim();
  const isTooLong = trimmed.length > MAX_LENGTH;
  const hasAttachments = draftAttachments.length > 0;
  const hasUploading = draftAttachments.some(
    (item) => item.status === "preparing" || item.status === "uploading",
  );
  const firstUploadError = draftAttachments.find((item) => item.status === "error") ?? null;
  const allAttachmentsReady = draftAttachments.every(
    (item) => item.status === "uploaded" && item.uploaded !== null,
  );
  const canSend =
    (trimmed.length > 0 || hasAttachments) &&
    !isTooLong &&
    allAttachmentsReady &&
    !(askAi && precheck?.blocked);

  const showVisionHint =
    askAi && hasAttachments && !me.model.vision && !precheck?.blocked;

  async function triggerSend() {
    if (!canSend) {
      if (hasUploading) {
        setAttachmentNotice("图片还在上传，完成后即可发送。");
      } else if (firstUploadError) {
        setAttachmentNotice("有图片上传失败，请重试或移除后再发送。");
      }
      return;
    }

    const sendRoomId = roomIdRef.current;
    const sendingText = trimmed;
    const sendingAskAi = askAi;
    const sendingSkill = askAi ? skill : null;
    const sendingAttachments: PendingAttachment[] = draftAttachments.map((item) => ({
      ...item.uploaded!,
      previewUrl: item.previewUrl,
    }));

    setSubmitError(null);
    setAttachmentNotice(null);
    setText("");
    setAskAi(false);
    // Transfer previewUrl ownership to useRoom without revoking
    draftAttachmentsRef.current = [];
    setDraftAttachments([]);

    const res = await onSend(sendingText, sendingAskAi, sendingSkill, sendingAttachments);
    if (!res.ok && !res.networkError) {
      if (roomIdRef.current !== sendRoomId) {
        for (const att of res.restoreDraft.attachments) {
          revokeBlobUrl(att.previewUrl);
        }
        return;
      }

      setText(res.restoreDraft.text);
      setAskAi(res.restoreDraft.askAi);
      if (res.restoreDraft.skill) {
        setSkill(res.restoreDraft.skill);
      }
      if (res.restoreDraft.attachments.length > 0) {
        const restoredItems: ComposerAttachment[] = res.restoreDraft.attachments.map((att) => ({
          localId: generateClientId(),
          file: null,
          previewUrl: att.previewUrl ?? att.url,
          status: "uploaded",
          progress: 100,
          uploaded: {
            id: att.id,
            mediaType: att.mediaType,
            size: att.size,
            width: att.width,
            height: att.height,
            url: att.url,
          },
          error: null,
        }));
        setDraftAttachments((prev) => {
          const combined = [...restoredItems, ...prev];
          const kept = combined.slice(0, MAX_ATTACHMENTS);
          for (const dropped of combined.slice(MAX_ATTACHMENTS)) {
            revokeBlobUrl(dropped.previewUrl);
          }
          draftAttachmentsRef.current = kept;
          return kept;
        });
      }

      const code = res.error.code;
      const msg =
        code === "ai_capacity"
          ? "现在用 AI 的人太多，稍后再试。"
          : formatErrorMessage(res.error);
      const showSettings =
        code === "model_not_configured" ||
        code === "default_model_unavailable" ||
        code === "quota_exceeded" ||
        code === "quota_exceeded_global";
      setSubmitError({ message: msg, showSettings: showSettings && me.model.userGatewayAllowed });
    }
  }

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (!isDesktop) return;
    if (e.key === "Enter" && !e.shiftKey) {
      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      void triggerSend();
    }
  }

  const canStopAi =
    streamingAiMessage !== null &&
    (role === "owner" || streamingAiMessage.author?.id === me.id);
  const isStopping = streamingAiMessage !== null && stoppingId === streamingAiMessage.id;
  const streamingAskerName = streamingAiMessage?.author?.name ?? "成员";
  const isAiThinking =
    streamingAiMessage !== null &&
    streamingAiMessage.text.length === 0 &&
    (streamingAiMessage.reasoning?.length ?? 0) > 0;

  return (
    <div className="composer-wrap">
      {streamingAiMessage ? (
        <div className="ai-status-slot">
          <div className="ai-status-bar" role="status">
            <Tape position="left" />
            <div className="ai-status-bar__inner">
              <div className="ai-status-bar__left">
                <span className="ai-status-dot" aria-hidden="true" />
                <span className="ai-status-bar__text">
                  {isAiThinking
                    ? `AI 正在思考（回复 ${streamingAskerName}）`
                    : `AI 正在回复 ${streamingAskerName}`}
                </span>
              </div>
              {canStopAi ? (
                <button
                  type="button"
                  className="btn btn--danger-outline btn--compact ai-status-bar__stop ink-host"
                  disabled={isStopping}
                  onClick={() => void onStopAi(streamingAiMessage.id)}
                >
                  <Ink seed="stop-ai-btn" shape="rect" radius={6} className="ink-frame--red" />
                  <span className="btn__label">{isStopping ? "正在停止…" : "停止"}</span>
                </button>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}

      {role === "viewer" ? (
        <div className="composer">
          <div className="viewer-bar ink-host" role="note">
            <Ink seed="viewer-note" shape="rect" radius={5} className="ink-frame--pencil" />
            <span className="viewer-bar__text">你是只读成员，可以查看讨论，不能发言。</span>
          </div>
        </div>
      ) : (
        <div className="composer">
          <div
            className={`composer__inner ink-host${isDragging ? " composer__inner--dragover" : ""}`}
            onPaste={handlePaste}
            onDragEnter={handleDragEnter}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
          >
            <Ink seed="composer-napkin" shape="rect" radius={4} className="ink-frame--ink" />

            {isDragging ? (
              <div className="composer-drop-hint" aria-hidden="true">
                <span>松开即可添加图片</span>
              </div>
            ) : null}

            {hasAttachments ? (
              <div className="composer-attachments" aria-label="待发送图片">
                <div className="composer-attachments__strip" role="list">
                  {draftAttachments.map((item, idx) => (
                    <div
                      key={item.localId}
                      role="listitem"
                      className={`composer-thumb${item.status === "error" ? " is-error" : ""}${item.status === "preparing" || item.status === "uploading" ? " is-busy" : ""}`}
                    >
                      <img
                        src={item.previewUrl}
                        alt={`待发送图片 ${idx + 1}`}
                        className="composer-thumb__img"
                      />

                      {item.status === "preparing" || item.status === "uploading" ? (
                        <div className="composer-thumb__progress" role="status">
                          <span className="composer-thumb__pct">
                            {item.status === "preparing" ? "处理中" : `${item.progress}%`}
                          </span>
                          <span className="composer-thumb__bar" aria-hidden="true">
                            <span
                              className="composer-thumb__bar-fill"
                              style={{
                                width: `${item.status === "preparing" ? 18 : Math.max(8, item.progress)}%`,
                              }}
                            />
                          </span>
                        </div>
                      ) : null}

                      {item.status === "error" ? (
                        <div className="composer-thumb__error-mask">
                          {item.file ? (
                            <button
                              type="button"
                              className="composer-thumb__retry"
                              aria-label={`重新上传第 ${idx + 1} 张图片`}
                              onClick={() => retryAttachment(item.localId)}
                            >
                              重试
                            </button>
                          ) : (
                            <span className="composer-thumb__failed-label">失败</span>
                          )}
                        </div>
                      ) : null}

                      <button
                        type="button"
                        className="composer-thumb__remove"
                        aria-label={`移除第 ${idx + 1} 张图片`}
                        onClick={() => removeAttachment(item.localId)}
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
                {firstUploadError?.error ? (
                  <p className="composer-attachments__err" role="alert">
                    {firstUploadError.error}
                  </p>
                ) : null}
              </div>
            ) : null}

            <div className="composer__row">
              <div className="composer__field">
                <label className="sr-only" htmlFor="room-composer-input">
                  {askAi ? "向 AI 提问" : "输入消息"}
                </label>
                <textarea
                  id="room-composer-input"
                  ref={textareaRef}
                  className="composer__textarea"
                  rows={1}
                  value={text}
                  placeholder={
                    askAi
                      ? "要 AI 做什么？比如：把上面的讨论整理成分工表"
                      : "发消息"
                  }
                  onChange={(e) => {
                    setText(e.target.value);
                    if (submitError) setSubmitError(null);
                  }}
                  onFocus={onFocusInput}
                  onKeyDown={handleKeyDown}
                />
                <InkRule seed="composer-write-line" tone="pencil" className="composer__rule" />
              </div>

              <div className="composer__send-col">
                {text.length > COUNT_THRESHOLD ? (
                  <span
                    className={`composer__counter${isTooLong ? " is-over" : ""}`}
                    aria-live="polite"
                  >
                    {text.length} / {MAX_LENGTH}
                  </span>
                ) : null}
                <button
                  type="button"
                  className={`composer__send ink-host${askAi ? " is-ai" : ""}`}
                  disabled={!canSend}
                  onClick={() => void triggerSend()}
                >
                  <Ink
                    seed={askAi ? "send-btn-ai" : "send-btn-normal"}
                    shape="rect"
                    radius={6}
                    className={askAi ? "ink-frame--ink" : "ink-frame--you-deep"}
                  />
                  <span className="btn__label">{askAi ? "问 AI" : "发送"}</span>
                </button>
              </div>
            </div>

            <div className="composer__toolbar">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                multiple
                className="sr-only"
                tabIndex={-1}
                aria-hidden="true"
                onChange={handleFileInputChange}
              />
              <button
                type="button"
                className="image-pick-btn ink-host"
                disabled={draftAttachments.length >= MAX_ATTACHMENTS}
                aria-label="选择图片"
                onClick={() => fileInputRef.current?.click()}
              >
                <Ink seed="image-pick-btn" shape="rect" radius={6} className="ink-frame--ink" />
                <span className="image-pick-btn__content">
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 18 18"
                    fill="none"
                    aria-hidden="true"
                    focusable="false"
                  >
                    <rect
                      x="2.2"
                      y="3.2"
                      width="13.6"
                      height="11.6"
                      rx="2"
                      stroke="currentColor"
                      strokeWidth="1.6"
                    />
                    <circle cx="6.2" cy="7.2" r="1.3" fill="currentColor" />
                    <path
                      d="M3.2 13.4L7.1 9.8L10 12.2L12.1 10.4L14.8 13.4"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                  <span>
                    {hasAttachments
                      ? `图片 ${draftAttachments.length}/${MAX_ATTACHMENTS}`
                      : "图片"}
                  </span>
                </span>
              </button>

              <button
                type="button"
                className={`ask-ai-toggle ink-host${askAi ? " is-on" : ""}`}
                aria-pressed={askAi}
                onClick={() => {
                  setAskAi((prev) => !prev);
                  setSubmitError(null);
                }}
              >
                <Ink seed="ask-ai-toggle" shape="rect" radius={6} className="ink-frame--ink" />
                <span className="ask-ai-toggle__content">
                  {askAi ? <HandCheck /> : null}
                  <span>问 AI</span>
                </span>
              </button>

              {askAi && streamingAiMessage ? (
                <span className="composer__toolbar-note">AI 还在回复上一条</span>
              ) : hasUploading ? (
                <span className="composer__toolbar-note">图片上传中…</span>
              ) : null}
            </div>

            {askAi ? (
              <div className="skill-area">
                <div className="skill-strip" role="group" aria-label="选择技能">
                  <button
                    type="button"
                    className={`skill-chip${skill === "auto" ? " is-active" : ""}`}
                    aria-pressed={skill === "auto"}
                    onClick={() => setSkill("auto")}
                  >
                    <span className="skill-chip__pill ink-host">
                      <Ink seed="skill-auto" shape="rect" radius={6} className="ink-frame--ink" />
                      <span className="skill-chip__label">自动</span>
                    </span>
                  </button>
                  {skills.map((item) => (
                    <button
                      key={item.slug}
                      type="button"
                      className={`skill-chip${skill === item.slug ? " is-active" : ""}`}
                      aria-pressed={skill === item.slug}
                      onClick={() => setSkill(item.slug)}
                    >
                      <span className="skill-chip__pill ink-host">
                        <Ink seed={`skill-${item.slug}`} shape="rect" radius={6} className="ink-frame--ink" />
                        <span className="skill-chip__label">{item.name}</span>
                      </span>
                    </button>
                  ))}
                </div>
                {selectedSkillObj ? (
                  <p className="skill-desc">{selectedSkillObj.description}</p>
                ) : null}
              </div>
            ) : null}

            {showVisionHint ? (
              <div className="composer__notice composer__notice--warn" role="status">
                <span>
                  {me.model.source === "own"
                    ? "当前模型未开启看图，AI 只会看到文字和图片数量。"
                    : "当前默认模型不支持看图，AI 只会看到文字和图片数量。"}
                </span>
                {me.model.source === "own" || me.model.userGatewayAllowed ? (
                  <button
                    type="button"
                    className="btn-link btn-link--compact"
                    onClick={() => navigate("/settings")}
                  >
                    去设置
                  </button>
                ) : null}
              </div>
            ) : null}

            {attachmentNotice ? (
              <div className="composer__notice composer__notice--warn" role="status">
                <span>{attachmentNotice}</span>
              </div>
            ) : null}

            {precheck ? (
              <div className="composer__notice composer__notice--warn" role="status">
                <span>{precheck.message}</span>
                {precheck.showSettings ? (
                  <button
                    type="button"
                    className="btn-link btn-link--compact"
                    onClick={() => navigate("/settings")}
                  >
                    去设置
                  </button>
                ) : null}
              </div>
            ) : null}

            {submitError ? (
              <div className="composer__notice composer__notice--danger" role="alert">
                <span>{submitError.message}</span>
                {submitError.showSettings ? (
                  <button
                    type="button"
                    className="btn-link btn-link--compact"
                    onClick={() => navigate("/settings")}
                  >
                    去设置
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
