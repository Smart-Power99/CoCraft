import type { Message, PendingMessage, Skill } from "../api/types";
import { MessageAutoMarkBadge, type MessageAutoMark } from "./AutoChatWidgets";
import type { ConfirmationMeta } from "../looseleaf/useConfirmations";
import { Avatar } from "./Avatar";
import { MessageActionBubble, type MessageActionKind } from "./MessageActionBubble";
import { MessageAttachments, type AttachmentLike } from "./MessageAttachments";

export type OpenImageHandler = (
  images: AttachmentLike[],
  index: number,
  trigger: HTMLButtonElement | null,
) => void;

function getAskAiTag(skillSlug: string | null, skills: Skill[]): string {
  if (!skillSlug || skillSlug === "auto" || skillSlug === "none") return "问 CoCraft AI";
  const found = skills.find((s) => s.slug === skillSlug);
  return found ? `问 CoCraft AI · ${found.name}` : "问 CoCraft AI";
}

type UserMessageRowProps = {
  message: Message;
  isSelf: boolean;
  isOwnerAuthor: boolean;
  grouped: boolean;
  skills: Skill[];
  /** 这条消息已经被确认为结论：气泡下方盖一枚「已确认」的小印戳。 */
  confirmed?: boolean;
  confirmMeta?: ConfirmationMeta;
  /** 章是刚落下的，播放盖章的动效。 */
  stampFresh?: boolean;
  /** AI 总结状态标记（总结中 / 已记入方案 / 失败）。 */
  autoMark?: MessageAutoMark;
  onOpenWork?: (workId: string) => void;
  /** 正在揭下印章，播放揭章动效。 */
  peeling?: boolean;
  canAct?: boolean;
  menuOpen?: boolean;
  onMenuOpenChange?: (open: boolean) => void;
  onAction?: (message: Message, action: MessageActionKind) => void;
  onOpenImage?: OpenImageHandler;
};

export function UserMessageRow({
  message,
  isSelf,
  isOwnerAuthor,
  grouped,
  skills,
  confirmed = false,
  confirmMeta,
  stampFresh = false,
  autoMark,
  onOpenWork,
  peeling = false,
  canAct = false,
  menuOpen = false,
  onMenuOpenChange,
  onAction,
  onOpenImage,
}: UserMessageRowProps) {
  const askTag = message.askAi && !message.data?.groupAi ? getAskAiTag(message.skill, skills) : null;
  const stampClasses = confirmed ? " is-confirmed" : "";
  const attachments = message.attachments ?? [];
  const hasAttachments = attachments.length > 0;
  const hasText = message.text.length > 0;
  const attachmentStrip = hasAttachments ? (
    <MessageAttachments attachments={attachments} seed={message.id} isSelf={isSelf} onOpenImage={onOpenImage} />
  ) : null;
  const quote = message.data?.quotedVersion;
  const textBubble = hasText || quote || !hasAttachments ? (
    <div className={`bubble ${isSelf ? "bubble--self" : "bubble--other"}${stampClasses}${stampFresh ? " ll-stamp-recoil" : ""}`}>
      {quote && onOpenWork && <button type="button" className="btn-link btn-link--compact candidate-reference"
        onClick={() => onOpenWork(quote.id)}>引用《{quote.title}》</button>}
      {askTag ? <span className="ask-tag">{askTag}</span> : null}
      <div className="bubble__text">{message.text}</div>
    </div>
  ) : null;

  const bubbleContent = (
    <MessageActionBubble
      message={message}
      isSelf={isSelf}
      canAct={canAct}
      confirmed={confirmed}
      confirmMeta={confirmMeta}
      stampFresh={stampFresh}
      peeling={peeling}
      open={menuOpen}
      onOpenChange={(next) => onMenuOpenChange?.(next)}
      onAction={onAction}
    >
      {attachmentStrip}
      {isSelf && askTag && !textBubble ? <span className="ask-tag">{askTag}</span> : null}
      {textBubble}
      {!isSelf && askTag && !textBubble ? <span className="ask-tag">{askTag}</span> : null}
    </MessageActionBubble>
  );

  if (isSelf) {
    return (
      <div className={`msg-row msg-row--self${grouped ? " is-grouped" : ""}`}>
        <div className="msg-content-stack msg-content-stack--self">
          {bubbleContent}
          {autoMark ? <MessageAutoMarkBadge mark={autoMark} onOpenWork={onOpenWork} /> : null}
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
            {isOwnerAuthor ? <span className="badge badge--pine">房主</span> : null}
          </div>
        ) : null}
        <div className="msg-content-stack msg-content-stack--other">
          {bubbleContent}
          {autoMark ? <MessageAutoMarkBadge mark={autoMark} onOpenWork={onOpenWork} /> : null}
        </div>
      </div>
    </div>
  );
}

type PendingMessageRowProps = {
  pending: PendingMessage;
  skills: Skill[];
  onRetry: (clientId: string) => void;
};

export function PendingMessageRow({ pending, skills, onRetry }: PendingMessageRowProps) {
  const askTag = pending.askAi ? getAskAiTag(pending.skill, skills) : null;
  const isSending = pending.state === "sending";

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
      {pending.attachments.length > 0 ? (
        <MessageAttachments
          attachments={pending.attachments}
          seed={pending.clientId}
          isSelf
          isSending={isSending}
        />
      ) : null}
      {(pending.text || pending.attachments.length === 0) && (
        <div className={`bubble bubble--self${isSending ? " is-sending" : ""}`}>
          {askTag ? <span className="ask-tag">{askTag}</span> : null}
          <div className="bubble__text">{pending.text}</div>
        </div>
      )}
    </div>
  );
}
