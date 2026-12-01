import { useEffect, useId, useRef, useState } from "react";
import type { Block, Presence } from "../api/artifacts";
import { StageAvatar } from "./StageAvatar";
import { useActivePresence } from "./useStagePresence";
import "./stage.css";

type PresenceAvatarsProps = {
  presence: Presence[] | undefined;
  blocks?: Block[];
  maxVisible: number;
  myUserId: string;
};

function describeActivity(entry: Presence, blocks?: Block[]): string {
  if (entry.activity === "editing") {
    if (entry.blockId && blocks) {
      const target = blocks.find((b) => b.id === entry.blockId);
      if (target) {
        const snippet = target.text
          .replace(/^#{1,3}\s+/, "")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 14);
        if (snippet) return `正在改「${snippet}」`;
      }
    }
    return "正在编辑草稿";
  }
  if (entry.activity === "ai") return "在让 AI 帮忙";
  if (entry.view === "draft") return "正在看自己的草稿";
  if (entry.view.startsWith("draft:")) return "正在围观草稿";
  if (entry.view.startsWith("version:")) return `正在看 v${entry.view.slice(8)}`;
  return "正在看主线";
}

export function PresenceAvatars({
  presence,
  blocks,
  maxVisible,
  myUserId,
}: PresenceAvatarsProps) {
  const active = useActivePresence(presence);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [overflowOpen, setOverflowOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const popoverId = useId();

  useEffect(() => {
    if (!selectedId && !overflowOpen) return;
    const onOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) {
        setSelectedId(null);
        setOverflowOpen(false);
      }
    };
    document.addEventListener("pointerdown", onOutside);
    return () => document.removeEventListener("pointerdown", onOutside);
  }, [overflowOpen, selectedId]);

  if (!active.length) return null;

  const visible = active.slice(0, maxVisible);
  const overflow = active.slice(maxVisible);
  const selected = active.find((entry) => entry.userId === selectedId) ?? null;

  return (
    <div
      ref={rootRef}
      className="cs-presence-strip"
      aria-label="在线成员"
      onKeyDown={(event) => {
        if (event.key === "Escape" && (selectedId || overflowOpen)) {
          event.stopPropagation();
          setSelectedId(null);
          setOverflowOpen(false);
        }
      }}
    >
      {visible.map((entry) => {
        const editing = entry.activity === "editing";
        const detail = describeActivity(entry, blocks);
        const label = `${entry.name}${entry.userId === myUserId ? "（我）" : ""}：${detail}`;
        return (
          <button
            key={entry.userId}
            type="button"
            className={`cs-presence-chip${editing ? " is-editing" : ""}`}
            aria-label={label}
            title={label}
            aria-expanded={selectedId === entry.userId}
            aria-controls={selectedId === entry.userId ? popoverId : undefined}
            onClick={() => {
              setOverflowOpen(false);
              setSelectedId((prev) => (prev === entry.userId ? null : entry.userId));
            }}
          >
            <StageAvatar id={entry.userId} name={entry.name} />
            {editing && <span className="cs-presence-dot" aria-hidden="true" />}
          </button>
        );
      })}
      {overflow.length > 0 && (
        <button
          type="button"
          className="cs-presence-overflow"
          aria-label={`还有 ${overflow.length} 人在线`}
          aria-expanded={overflowOpen}
          aria-controls={overflowOpen ? popoverId : undefined}
          onClick={() => {
            setSelectedId(null);
            setOverflowOpen((prev) => !prev);
          }}
        >
          +{overflow.length}
        </button>
      )}
      {(selected || overflowOpen) && (
        <div id={popoverId} className="cs-popover cs-presence-popover" role="status">
          {selected ? (
            <p className="cs-presence-popover__line">
              <strong>
                {selected.name}
                {selected.userId === myUserId ? "（我）" : ""}
              </strong>
              <span>{describeActivity(selected, blocks)}</span>
            </p>
          ) : (
            <ul className="cs-presence-popover__list">
              {active.map((entry) => (
                <li key={entry.userId} className="cs-presence-popover__line">
                  <StageAvatar id={entry.userId} name={entry.name} />
                  <strong>
                    {entry.name}
                    {entry.userId === myUserId ? "（我）" : ""}
                  </strong>
                  <span>{describeActivity(entry, blocks)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
