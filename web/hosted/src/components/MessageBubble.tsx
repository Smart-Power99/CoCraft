import type { Message, PendingMessage, Skill } from "../api/types";
import { Ink } from "../ink";
import { hashBucket } from "../lib/avatar";
import { Avatar } from "./Avatar";
import { MessageAttachments, type AttachmentLike } from "./MessageAttachments";
import { Stamp } from "./PaperProps";

function getAskAiTag(skillSlug: string | null, skills: Skill[]): string {
  if (!skillSlug || skillSlug === "auto") return "问 AI";
  const found = skills.find((s) => s.slug === skillSlug);
  return found ? `问 AI · ${found.name}` : `问 AI · ${skillSlug}`;
}

type OpenImageHandler = (
  images: AttachmentLike[],
  index: number,
  trigger: HTMLButtonElement | null,
) => void;

export type MessageAutoMark =
  | { kind: "organizing" }
  | { kind: "recorded"; artifactId: string; versionN: number }
  | { kind: "failed" };

function MessageAutoMarkBadge({
  mark,
  onOpenArtifactVersion,
}: {
  mark: MessageAutoMark;
  onOpenArtifactVersion?: (artifactId: string, versionN?: number, showChanges?: boolean) => void;
}) {
  if (mark.kind === "organizing") {
    return (
      <span className="msg-auto-mark msg-auto-mark--organizing" role="status">
        <span className="msg-auto-mark__dot" aria-hidden="true" />
        <span>整理中…</span>
      </span>
    );
  }
  if (mark.kind === "failed") {
    return (
      <span className="msg-auto-mark msg-auto-mark--failed" role="status">
        没整理成功，下条消息会再试
      </span>
    );
  }
  if (onOpenArtifactVersion) {
    return (
      <button
        type="button"
        className="msg-auto-mark msg-auto-mark--recorded"
        aria-label={`已记入 v${mark.versionN}，查看该版本改动`}
        onClick={() => onOpenArtifactVersion(mark.artifactId, mark.versionN, true)}
      >
        <span className="msg-auto-mark__pill">已记入 v{mark.versionN}</span>
      </button>
    );
  }
  return (
    <span className="msg-auto-mark msg-auto-mark--recorded-static">
      已记入 v{mark.versionN}
    </span>
  );
}

type UserMessageRowProps = {
  message: Message;
  isSelf: boolean;
  isOwnerAuthor: boolean;
  grouped: boolean;
  skills: Skill[];
  autoMark?: MessageAutoMark;
  onOpenImage?: OpenImageHandler;
  onOpenArtifactVersion?: (artifactId: string, versionN?: number, showChanges?: boolean) => void;
};

export function UserMessageRow({
  message,
  isSelf,
  isOwnerAuthor,
  grouped,
  skills,
  autoMark,
  onOpenImage,
  onOpenArtifactVersion,
}: UserMessageRowProps) {
  const askTag = message.askAi ? getAskAiTag(message.skill, skills) : null;
  const variant = hashBucket(message.id, 3);
  const hasAttachments = message.attachments.length > 0;
  const hasText = message.text.length > 0;

  if (isSelf) {
    return (
      <div
        className={`msg-row msg-row--self${grouped ? " is-grouped" : ""}${autoMark ? " msg-row--has-mark" : ""}`}
      >
        <div className="msg-self-col">
          {askTag ? (
            <span className="ask-tag ink-host">
              <Ink seed={`ask-${message.id}`} shape="rect" radius={4} strokeWidth={1.3} className="ink-frame--ink" />
              <span className="ask-tag__text">{askTag}</span>
            </span>
          ) : null}
          <div className="msg-content-stack msg-content-stack--self">
            {hasAttachments ? (
              <MessageAttachments
                attachments={message.attachments}
                seed={message.id}
                isSelf
                onOpenImage={onOpenImage}
              />
            ) : null}
            {hasText || !hasAttachments ? (
              <div className={`bubble bubble--self bubble--v${variant}`}>
                <div className="bubble__text">{message.text}</div>
              </div>
            ) : null}
          </div>
          {autoMark ? (
            <MessageAutoMarkBadge
              mark={autoMark}
              onOpenArtifactVersion={onOpenArtifactVersion}
            />
          ) : null}
        </div>
      </div>
    );
  }

  const authorName = message.author?.name ?? "成员";
  const authorId = message.author?.id ?? authorName;

  return (
    <div
      className={`msg-row msg-row--other${grouped ? " is-grouped" : ""}${autoMark ? " msg-row--has-mark" : ""}`}
    >
      {grouped ? (
        <span className="msg-avatar-spacer" aria-hidden="true" />
      ) : (
        <Avatar userId={authorId} name={authorName} />
      )}
      <div className="msg-other-col">
        {!grouped ? (
          <div className="msg-author">
            <span className="msg-author__name">{authorName}</span>
            {isOwnerAuthor ? (
              <Stamp variant="role-owner" seed={`owner-tag-${authorId}`}>
                房主
              </Stamp>
            ) : null}
          </div>
        ) : null}
        {askTag ? (
          <span className="ask-tag ink-host">
            <Ink seed={`ask-${message.id}`} shape="rect" radius={4} strokeWidth={1.3} className="ink-frame--ink" />
            <span className="ask-tag__text">{askTag}</span>
          </span>
        ) : null}
        <div className="msg-content-stack msg-content-stack--other">
          {hasAttachments ? (
            <MessageAttachments
              attachments={message.attachments}
              seed={message.id}
              onOpenImage={onOpenImage}
            />
          ) : null}
          {hasText || !hasAttachments ? (
            <div className={`bubble bubble--other bubble--v${variant}`}>
              <div className="bubble__text">{message.text}</div>
            </div>
          ) : null}
        </div>
        {autoMark ? (
          <MessageAutoMarkBadge
            mark={autoMark}
            onOpenArtifactVersion={onOpenArtifactVersion}
          />
        ) : null}
      </div>
    </div>
  );
}

type PendingMessageRowProps = {
  pending: PendingMessage;
  skills: Skill[];
  onRetry: (clientId: string) => void;
  onOpenImage?: OpenImageHandler;
};

export function PendingMessageRow({
  pending,
  skills,
  onRetry,
  onOpenImage,
}: PendingMessageRowProps) {
  const askTag = pending.askAi ? getAskAiTag(pending.skill, skills) : null;
  const isSending = pending.state === "sending";
  const variant = hashBucket(pending.clientId, 3);
  const hasAttachments = pending.attachments.length > 0;
  const hasText = pending.text.length > 0;

  return (
    <div className="msg-row msg-row--self">
      {isSending ? (
        <span className="msg-pending-label">发送中</span>
      ) : (
        <button
          type="button"
          className="msg-retry-btn"
          onClick={() => onRetry(pending.clientId)}
        >
          发送失败，点按重试
        </button>
      )}
      <div className="msg-self-col">
        {askTag ? (
          <span className="ask-tag ink-host">
            <Ink seed={`ask-${pending.clientId}`} shape="rect" radius={4} strokeWidth={1.3} className="ink-frame--ink" />
            <span className="ask-tag__text">{askTag}</span>
          </span>
        ) : null}
        <div className="msg-content-stack msg-content-stack--self">
          {hasAttachments ? (
            <MessageAttachments
              attachments={pending.attachments}
              seed={pending.clientId}
              isSelf
              isSending={isSending}
              onOpenImage={onOpenImage}
            />
          ) : null}
          {hasText || !hasAttachments ? (
            <div className={`bubble bubble--self bubble--v${variant}${isSending ? " is-sending" : ""}`}>
              <div className="bubble__text">{pending.text}</div>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
