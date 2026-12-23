import { GenieSelect } from "./leibox/GenieSelect.tsx";
import type {
  AccountMemory,
  ContextPreferences,
  ContextUsage,
  SessionContext,
} from "@cocraft/protocol";
import { Toggle } from "./bencho/Toggle.tsx";
import { toast } from "../ui.tsx";
import { api, describeError } from "../api.ts";
import { useState, useEffect } from "react";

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
  sessionId?: string | null;
  preferences: Preferences;
  update: (p: Preferences) => boolean;
  usage?: ContextUsage;
  windowSize?: number;
}
export function ContextPanel({
  preferences: p,
  update,
  usage,
  windowSize,
  sessionId,
}: ContextProps) {
  const [draft, setDraft] = useState(p.memory);
  const [confirm, ask] = useState(false);
  const count = usage?.estimatedTokens;
  const limit = usage?.window ?? windowSize;
  return (
    <section className="context-panel">
      <h3 className="text-lg font-semibold">记忆与上下文</h3>
      <AccountNotes />
      {sessionId ? (
        <SessionNotes key={sessionId} id={sessionId} />
      ) : (
        <p>打开一段对话后，可单独设置它的规则、记忆和工具权限。</p>
      )}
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
        <div className="compact-select">
          <GenieSelect
            label="对话历史"
            value={String(p.historyTurns)}
            onChange={(v) => update({ ...p, historyTurns: Number(v) })}
            options={[
              { value: "-1", label: "完整历史" },
              { value: "20", label: "最近 20 轮" },
              { value: "6", label: "最近 6 轮" },
              { value: "0", label: "仅当前轮" },
            ]}
          />
        </div>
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
                {usage.sourceMessageIds?.length
                  ? " · 引用了 " + usage.sourceMessageIds.length + " 条历史消息"
                  : ""}
              </p>
            </>
          )}
        </div>
      )}
    </section>
  );
}

function SessionNotes({ id }: { id: string }) {
  const [saved, setSaved] = useState<SessionContext>();
  const [draft, setDraft] = useState<SessionContext>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    api
      .context(id)
      .then((data) => {
        if (active) {
          setSaved(data);
          setDraft(data);
        }
      })
      .catch((e) => {
        if (active) setError(describeError(e));
      });
    return () => {
      active = false;
    };
  }, [id, retry]);
  if (!draft)
    return error ? (
      <button
        type="button"
        className="mt-4 text-danger"
        onClick={() => {
          setError("");
          setRetry(retry + 1);
        }}
      >
        {error} · 重试
      </button>
    ) : (
      <p>正在读取会话设置…</p>
    );
  const save = async (data: SessionContext) => {
    setError("");
    setBusy(true);
    try {
      const value = await api.saveContext(id, data);
      setSaved(value);
      setDraft(value);
      toast("success", "会话设置已保存");
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <fieldset disabled={busy} className="min-w-0">
      <div className="context-row">
        <h4>当前会话</h4>
        <div className="compact-select">
          <GenieSelect<SessionContext["policy"]>
            disabled={busy}
            label="会话工具权限"
            value={draft.policy}
            onChange={(policy) => setDraft({ ...draft, policy })}
            options={[
              { value: "standard", label: "标准权限" },
              { value: "local", label: "仅会话工具" },
              { value: "readonly", label: "只读" },
            ]}
          />
        </div>
      </div>
      <p className="mb-3">
        {draft.policy === "standard"
          ? "外部调用按输入框的审批模式执行，会话内编辑保留原件。"
          : draft.policy === "local"
            ? "允许生成会话文件，禁用搜索、网页阅读、独立复核、MCP 和生图。"
            : "允许读取和临时沙箱计算，禁止写入成果和外部工具。"}
        对话仍使用所选模型。
      </p>
      <label className="text-sm">
        会话规则
        <textarea
          maxLength={3000}
          placeholder="例如，修改文档时保留原有标题层级。"
          value={draft.rules}
          onChange={(e) => setDraft({ ...draft, rules: e.target.value })}
        />
      </label>
      <label className="text-sm">
        会话记忆
        <textarea
          maxLength={3000}
          placeholder="记录项目背景、术语或已经确定的决定。"
          value={draft.memory}
          onChange={(e) => setDraft({ ...draft, memory: e.target.value })}
        />
      </label>
      <p>仅保存到本会话，下一轮发给模型。清空后保存即可移除。请勿填写密钥。</p>
      {error && (
        <div className="mt-2 text-sm text-danger" role="alert">
          {error}
        </div>
      )}
      <div className="mt-2 flex justify-end gap-3 text-xs">
        <button disabled={saved === draft} onClick={() => setDraft(saved)}>
          还原
        </button>
        <button
          className="rounded-lg bg-fg px-3 py-2 text-bg"
          disabled={saved === draft}
          onClick={() => void save(draft)}
        >
          保存会话设置
        </button>
      </div>
    </fieldset>
  );
}

function AccountNotes() {
  const [value, setValue] = useState<AccountMemory>();
  const [saved, setSaved] = useState<AccountMemory>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let active = true;
    api
      .accountMemory()
      .then((data) => {
        if (active) {
          setSaved(data);
          setValue(data);
          setError("");
        }
      })
      .catch((e) => {
        if (active) setError(describeError(e));
      });
    return () => {
      active = false;
    };
  }, [attempt]);
  async function save(data: AccountMemory) {
    setBusy(true);
    try {
      const result = await api.saveAccountMemory(data);
      setValue(result);
      setSaved(result);
      setError("");
      toast("success", "账号记忆已保存");
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <fieldset disabled={busy} className="min-w-0">
      <div className="context-row">
        <div>
          <h4>账号记忆</h4>
          <p>跨设备、跨对话使用。启用并保存后，每轮都会发送给所选模型。请勿填写密钥。</p>
        </div>
        {value && (
          <Toggle
            size="sm"
            label="使用账号记忆"
            checked={value.enabled}
            onChange={(enabled) => setValue({ ...value, enabled })}
          />
        )}
      </div>
      {value && (
        <>
          <textarea
            aria-label="账号记忆内容"
            maxLength={3000}
            placeholder="例如，项目交付物默认提供可编辑版本。"
            value={value.memory}
            onChange={(e) => setValue({ ...value, memory: e.target.value })}
          />
          <div className="flex items-center gap-3 text-xs text-muted">
            <span className="mr-auto tabular-nums">{value.memory.length} / 3000</span>
            <button
              type="button"
              disabled={!value.memory}
              onClick={() => setValue({ ...value, memory: "", enabled: false })}
            >
              清空
            </button>
            <button
              type="button"
              className="rounded-lg bg-ink px-3 py-2 text-on-ink"
              disabled={saved?.enabled === value.enabled && saved.memory === value.memory}
              onClick={() => void save(value)}
            >
              保存账号记忆
            </button>
          </div>
        </>
      )}
      {error && (
        <p role="alert" className="text-danger">
          {error}{" "}
          <button type="button" disabled={busy} onClick={() => retry(attempt + 1)}>
            重新读取
          </button>
        </p>
      )}
    </fieldset>
  );
}
