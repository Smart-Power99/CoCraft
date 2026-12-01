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

type UserMessageRowProps = {
  message: Message;
  isSelf: boolean;
  isOwnerAuthor: boolean;
  grouped: boolean;
  skills: Skill[];
  onOpenImage?: OpenImageHandler;
};

export function UserMessageRow({
  message,
  isSelf,
  isOwnerAuthor,
  grouped,
  skills,
  onOpenImage,
}: UserMessageRowProps) {
  const askTag = message.askAi ? getAskAiTag(message.skill, skills) : null;
  const variant = hashBucket(message.id, 3);
  const hasAttachments = message.attachments.length > 0;
  const hasText = message.text.length > 0;

  if (isSelf) {
    return (
      <div className={`msg-row msg-row--self${grouped ? " is-grouped" : ""}`}>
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
        </div>
      </div>
    );
  }

  const authorName = message.author?.name ?? "成员";
  const authorId = message.author?.id ?? authorName;

  return (
    <div className={`msg-row msg-row--other${grouped ? " is-grouped" : ""}`}>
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
