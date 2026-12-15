import type { ContextPreferences, ContextUsage } from "@cocraft/protocol";
import { Toggle } from "./bencho/Toggle.tsx";
import { toast } from "../ui.tsx";
import { useState } from "react";

export type Preferences = {
  enabled: boolean;
  memory: string;
  historyTurns: number;
  autoCompact: boolean;
  thresholdPercent: number;
};
const key = "cocraft.context.v1";
const initial: Preferences = {
  enabled: false,
  memory: "",
  historyTurns: -1,
  autoCompact: true,
  thresholdPercent: 80,
};
export function readPreferences(id: string): Preferences {
  try {
    const p = JSON.parse(localStorage.getItem(key + "." + id) ?? "null");
    if (
      p &&
      typeof p.enabled === "boolean" &&
      typeof p.memory === "string" &&
      p.memory.length <= 2000 &&
      [-1, 20, 6, 0].includes(p.historyTurns) &&
      typeof p.autoCompact === "boolean" &&
      [50, 65, 80, 90].includes(p.thresholdPercent)
    )
      return p;
  } catch {
    /* Storage may be disabled. */
  }
  return initial;
}
export function savePreferences(id: string, p: Preferences) {
  try {
    localStorage.setItem(key + "." + id, JSON.stringify(p));
    return true;
  } catch {
    toast("error", "浏览器禁止保存设置，请检查本地存储权限。");
    return false;
  }
}
export function forRun(p: Preferences): ContextPreferences {
  return {
    autoCompact: p.autoCompact,
    thresholdPercent: p.thresholdPercent,
    ...(p.historyTurns >= 0 ? { historyTurns: p.historyTurns } : {}),
    ...(p.enabled && p.memory.trim() ? { memory: p.memory.trim() } : {}),
  };
}
export interface ContextProps {
  preferences: Preferences;
  update: (p: Preferences) => boolean;
  usage?: ContextUsage;
  windowSize?: number;
}
export function ContextPanel({ preferences: p, update, usage, windowSize }: ContextProps) {
  const [draft, setDraft] = useState(p.memory);
  const [confirm, ask] = useState(false);
  const count = usage?.estimatedTokens;
  const limit = usage?.window ?? windowSize;
  return (
    <section className="context-panel">
      <h3 className="text-lg font-semibold">记忆与上下文</h3>
      <div className="context-row">
        <div>
          <h4>使用本机记忆</h4>
          <p>在聊天框输入「记住：偏好」可追加。启用后随请求发送给模型，勿填敏感信息。</p>
        </div>
        <Toggle
          size="sm"
          label="使用本机记忆"
          checked={p.enabled}
          onChange={(enabled) => update({ ...p, enabled })}
        />
      </div>
      <textarea
        maxLength={2000}
        aria-label="记忆内容"
        placeholder="例如，默认用简体中文，先给结论。"
        value={draft}
        onChange={(e) => {
          setDraft(e.target.value);
          ask(false);
        }}
      />
      <div className="flex items-center gap-3 text-xs text-muted">
        <span className="mr-auto tabular-nums">{draft.length} / 2000</span>
        {confirm && <button onClick={() => ask(false)}>取消</button>}
        <button
          disabled={!p.memory && !draft}
          onClick={() => {
            if (!confirm) return ask(true);
            if (update({ ...p, memory: "" })) {
              setDraft("");
              ask(false);
            }
          }}
        >
          {confirm ? "确认清空" : "清空"}
        </button>
        <button
          className="rounded-lg bg-ink px-3 py-2 text-on-ink"
          disabled={draft === p.memory}
          onClick={() => {
            if (update({ ...p, memory: draft })) toast("success", "已保存到当前浏览器");
          }}
        >
          保存记忆
        </button>
      </div>
      <div className="context-row">
        <div>
          <h4>对话历史</h4>
          <p>控制每轮发送的历史范围，原记录保留。</p>
        </div>
        <select
          aria-label="对话历史"
          value={p.historyTurns}
          onChange={(e) => update({ ...p, historyTurns: Number(e.target.value) })}
        >
          <option value="-1">完整历史</option>
          <option value="20">最近 20 轮</option>
          <option value="6">最近 6 轮</option>
          <option value="0">仅当前轮</option>
        </select>
      </div>
      <div className="context-row">
        <div>
          <h4>自动压缩</h4>
          <p>达到阈值或需要预留输出空间时，提取早期对话片段，保留近期完整轮次。</p>
        </div>
        <Toggle
          size="sm"
          label="自动压缩"
          checked={p.autoCompact}
          onChange={(autoCompact) => update({ ...p, autoCompact })}
        />
      </div>
      {p.autoCompact && (
        <div className="flex items-center justify-between gap-2 text-xs text-muted">
          <span>触发比例</span>
          <div className="context-choices">
            {[50, 65, 80, 90].map((n) => (
              <button
                aria-pressed={p.thresholdPercent === n}
                onClick={() => update({ ...p, thresholdPercent: n })}
                key={n}
              >
                {n}%
              </button>
            ))}
          </div>
        </div>
      )}
      {limit && (
        <div className="mt-5 rounded-lg bg-sidebar p-3 text-xs text-muted">
          <div className="flex justify-between gap-2">
            <span>{count ? "上次请求估算" : "模型窗口"}</span>
            <span className="tabular-nums">
              {count ? count.toLocaleString() + " / " : ""}
              {limit.toLocaleString()} tokens
            </span>
          </div>
          {usage && (
            <>
              <progress
                className="mt-2 block h-1 w-full accent-accent"
                value={usage.estimatedTokens}
                max={usage.window}
              />
              <p>
                压缩 {usage.compressedTurns} 轮 · 排除 {usage.omittedTurns} 轮
              </p>
            </>
          )}
        </div>
      )}
    </section>
  );
}
