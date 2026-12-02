import type { Message, PendingMessage, Skill } from "../api/types";
import { Stamp } from "../looseleaf/Stamp";
import { Avatar } from "./Avatar";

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
  /** 这条消息已经被确认为结论：气泡右侧盖一枚「已确认」的章。 */
  confirmed?: boolean;
  /** 章是刚落下的，播放盖章的动效。 */
  stampFresh?: boolean;
};

export function UserMessageRow({
  message,
  isSelf,
  isOwnerAuthor,
  grouped,
  skills,
  confirmed = false,
  stampFresh = false,
}: UserMessageRowProps) {
  const askTag = message.askAi && !message.data?.groupAi ? getAskAiTag(message.skill, skills) : null;
  const stamp = confirmed
    ? <Stamp tone="red" fresh={stampFresh} seed={message.id} className="bubble__stamp">已确认</Stamp>
    : null;
  const stampClasses = confirmed ? " is-confirmed" : "";

  if (isSelf) {
    return (
      <div className={`msg-row msg-row--self${grouped ? " is-grouped" : ""}`}>
        <div className={`bubble bubble--self${stampClasses}${stampFresh ? " ll-stamp-recoil" : ""}`}>
          {askTag ? <span className="ask-tag">{askTag}</span> : null}
          <div className="bubble__text">{message.text}</div>
          {stamp}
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
        <div className={`bubble bubble--other${stampClasses}${stampFresh ? " ll-stamp-recoil" : ""}`}>
          {askTag ? <span className="ask-tag">{askTag}</span> : null}
          <div className="bubble__text">{message.text}</div>
          {stamp}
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
      <div className={`bubble bubble--self${isSending ? " is-sending" : ""}`}>
        {askTag ? <span className="ask-tag">{askTag}</span> : null}
        <div className="bubble__text">{pending.text}</div>
      </div>
    </div>
  );
}
