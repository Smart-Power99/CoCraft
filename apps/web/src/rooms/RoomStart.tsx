import { CraftMark } from "../components/CraftMark.tsx";
import { useState } from "react";
import { ArrowUpRight, LockKeyhole, Shuffle, Sparkles } from "lucide-react";
import { FileMark } from "./RoomFile.tsx";
import type { Item, Room } from "./Board.tsx";

import { ThinkingParticle } from "../components/leibox/thinking-particles/ThinkingParticle.tsx";
import "./crew.css";
import { Button } from "./glass.tsx";

export const ideas = [
  "把周末的计划，做成一张会动的网页邀请函。",
  "用一页图文小报，介绍你最近迷上的一件事。",
  "为未来的自己，做一个可以打开的时间胶囊。",
  "画一张小城散步地图，标出三处值得停留的地方。",
  "把一个新产品的故事，写成一份三分钟的发布稿。",
  "做一张旅行清单，让同行的人一起补充。",
];
export function AssistantMark({ working, shuffle }: { working: boolean; shuffle: () => void }) {
  const [privacy, toggle] = useState(false);
  return (
    <div className="ccMark">
      <CraftMark className="mr-1 text-accent" size={20} />
      <strong>CoCraft</strong>
      <button className="ccBuddy" title="换个灵感" aria-label="换个灵感" onClick={shuffle}>
        <Shuffle aria-hidden="true" />
      </button>
      <button
        className="ccPrivacy"
        aria-expanded={privacy}
        aria-label="对话可见范围"
        onClick={() => toggle(!privacy)}
        onBlur={() => toggle(false)}
      >
        <LockKeyhole />
      </button>
      {privacy ? (
        <span className="ccPrivacyText">对话仅自己可见，发布到画布的内容会与房间成员共享。</span>
      ) : null}
      {working ? (
        <small role="status" className="flex items-center gap-1 whitespace-nowrap text-muted">
          <ThinkingParticle step={0} active />
          创作中
        </small>
      ) : null}
    </div>
  );
}
export type StartContext = { space: Room; seed: number; pick: (item: Item) => void };
export function RoomStart({
  space,
  seed,
  pick,
  choose,
}: StartContext & {
  choose: (prompt: string) => void;
}) {
  const [index, next] = useState(0);
  const n = (seed + index) % ideas.length;
  const recent = space.cards
    .filter((i) => i.onCanvas)
    .slice(-3)
    .reverse();
  const [ideasOnly, change] = useState(seed > 0);
  const showing = recent.length > 0 && !ideasOnly;
  return (
    <section className="ccStart">
      {showing ? (
        <>
          <div className="recentFrames">
            <h2>最近作品</h2>
            {recent.map((item) => (
              <button key={item.id} className="ccRecent" onClick={() => pick(item)}>
                <FileMark kind={item.kind} title={item.title} />
                <b className="truncate">{item.title}</b>
                <ArrowUpRight />
              </button>
            ))}
          </div>
          <button className="ccAnother" onClick={() => change(true)}>
            <Sparkles />
            试试新灵感
          </button>
        </>
      ) : (
        <>
          <header>
            <h2>想一起做点什么？</h2>
            <p className="crewIntro">直接描述目标，或选择 Team 一起完成。</p>
          </header>
          <button className="crewIdea" onClick={() => choose(ideas[n]!)}>
            <Sparkles size={14} className="inline mr-1" /> {ideas[n]}
          </button>
          <div className="ccNext">
            <Button size="sm" pull={false} onClick={() => next(index + 1)}>
              <Shuffle />
              换一张
            </Button>
            {recent && (
              <button className="ccAnother" onClick={() => change(false)}>
                最近作品
              </button>
            )}
          </div>
        </>
      )}
    </section>
  );
}
