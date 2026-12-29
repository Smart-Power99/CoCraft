import { GenieSelect } from "./leibox/GenieSelect.tsx";
import { useState } from "react";
import { Pencil, Pin, PinOff, Trash2, Check, X, Search } from "lucide-react";
import { Toggle } from "./bencho/Toggle.tsx";
import { toast } from "../ui.tsx";
import { type Preferences } from "../lib/memory.ts";

export function LocalMemory({
  p,
  update,
  report,
}: {
  p: Preferences;
  update: (next: Preferences) => boolean;
  report?: string;
}) {
  const [filter, search] = useState("");
  const [confirm, ask] = useState(false);
  const [batch, setBatch] = useState<{ base: string; value: string }>();
  const draft = batch?.value ?? p.memory;
  const conflict = batch !== undefined && batch.base !== p.memory;
  const [editing, edit] = useState<{
    auto: boolean;
    index: number;
    value: string;
    original: string;
  }>();
  const auto = p.learned ?? [];
  const lines = p.memory.split("\n");
  const entries = [
    ...lines.map((value, index) => ({ value, index, auto: false })),
    ...auto.map((value, index) => ({ value, index, auto: true })),
  ].filter((r) => r.value.trim());
  const found = entries.filter((r) => r.value.toLowerCase().includes(filter.trim().toLowerCase()));
  const dirty = !!batch;
  function commit(memory: string, learned: string[]) {
    if (memory.length > 2000) {
      toast("error", "手动记忆超过 2000 字，请先精简。");
      return;
    }
    if (!update({ ...p, memory, learned })) return;
    setBatch(undefined);
    ask(false);
    edit(undefined);
  }
  function change(row: (typeof entries)[number], next: string) {
    const manual = lines.slice(),
      learned = auto.slice();
    if (row.auto) {
      learned.splice(row.index, 1);
      if (next) manual.push(next);
    } else if (next) manual[row.index] = next;
    else manual.splice(row.index, 1);
    commit(manual.join("\n").trim(), learned);
  }
  return (
    <>
      <div className="context-row">
        <div>
          <h4>使用本机记忆</h4>
          <p>输入「记住：偏好」可追加。启用后随请求发送，勿填敏感信息。</p>
        </div>
        <Toggle
          size="sm"
          label="使用本机记忆"
          checked={p.enabled}
          onChange={(enabled) => update({ ...p, enabled })}
        />
      </div>
      {p.enabled && (
        <>
          <div className="context-row">
            <div>
              <h4>自动提取偏好</h4>
              <p>
                仅从你发送的文字中提取明确偏好，如「以后回复语言用中文」。保留最近 6
                条，同类更新。关闭后保留已保存的内容。
              </p>
            </div>
            <Toggle
              size="sm"
              label="自动提取偏好"
              checked={!!p.learn}
              onChange={(learn) => update({ ...p, learn })}
            />
          </div>
          <div className="context-row">
            <div>
              <h4>只发送相关记忆</h4>
              <p>按相关度筛选，每行最多 400 字。置顶项优先，总计最多 2000 字。</p>
            </div>
            <Toggle
              size="sm"
              label="只发送相关记忆"
              checked={!!p.relevantOnly}
              onChange={(relevantOnly) => update({ ...p, relevantOnly })}
            />
          </div>
          {p.relevantOnly && (
            <div className="rounded-xl bg-sidebar p-3">
              <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="compact-select flex items-center gap-2">
                  最多发送
                  <GenieSelect
                    label="最多发送"
                    value={String(p.maxRecall ?? 5)}
                    options={Array.from({ length: 20 }, (_, i) => ({
                      value: String(i + 1),
                      label: i + 1 + " 条",
                    }))}
                    onChange={(value) => update({ ...p, maxRecall: Number(value) })}
                  />
                </div>
                <div className="compact-select flex items-center gap-2">
                  匹配要求
                  <GenieSelect
                    label="匹配要求"
                    value={String(p.minScore ?? 0.05)}
                    options={[
                      { value: "0.05", label: "宽松" },
                      { value: "0.25", label: "标准" },
                      { value: "0.5", label: "严格" },
                    ]}
                    onChange={(value) => update({ ...p, minScore: Number(value) })}
                  />
                </div>
              </div>
              <div className="mt-4 flex items-center justify-between gap-4">
                <div>
                  <h4>语义扩展</h4>
                  <p>
                    将当前问题发给工具模型生成检索词，可能额外计费。记忆在本机匹配，超时用原文。纯聊天不额外调用。
                  </p>
                </div>
                <Toggle
                  size="sm"
                  label="语义扩展"
                  checked={!!p.semantic}
                  onChange={(semantic) => update({ ...p, semantic })}
                />
              </div>
            </div>
          )}
          {report && (
            <details className="mt-3 rounded-xl border border-line p-3 text-sm">
              <summary className="cursor-pointer">
                上次发送的本机记忆 · {report.split("\n").length} 条
              </summary>
              <p className="whitespace-pre-wrap wrap-anywhere">{report}</p>
            </details>
          )}
        </>
      )}
      <div className="mt-5 flex items-center justify-between gap-2">
        <h4>本机记忆 · {entries.length}</h4>
        {confirm ? (
          <div className="flex gap-3 text-sm">
            <button onClick={() => ask(false)}>取消</button>
            <button className="text-danger" onClick={() => commit("", [])}>
              确认清空
            </button>
          </div>
        ) : (
          <button
            className="text-sm text-muted"
            disabled={!entries.length && !p.memory}
            onClick={() => ask(true)}
          >
            清空
          </button>
        )}
      </div>
      {entries.length > 0 && (
        <>
          <div className="mt-3 flex items-center gap-2 rounded-lg border border-line px-3 py-2 focus-within:border-ink">
            <Search size={15} />
            <input
              className="min-w-0 flex-1 outline-none"
              type="search"
              placeholder="查找本机记忆"
              value={filter}
              onChange={(e) => {
                search(e.target.value);
                edit(undefined);
                ask(false);
              }}
            />
          </div>
          <div className="max-h-60 divide-y divide-line overflow-y-auto">
            {found.length === 0 && <p className="py-3 text-center">没有匹配的记忆</p>}
            {found.map((r) => {
              const pinned = r.value.startsWith("*"),
                value = r.value.replace(/^\*\s*/, "");
              const active =
                editing?.index === r.index &&
                editing.auto === r.auto &&
                editing.original === r.value;
              return (
                <div
                  key={String(r.auto) + r.index}
                  className="flex items-center gap-1 py-2 text-sm"
                >
                  {active ? (
                    <>
                      <input
                        className="min-w-0 flex-1 rounded-lg border border-line p-2"
                        autoFocus
                        aria-label="修改记忆"
                        value={editing.value}
                        onChange={(e) => edit({ ...editing, value: e.target.value })}
                      />
                      <button
                        className="p-2"
                        aria-label="保存修改"
                        disabled={!editing.value.trim()}
                        onClick={() => change(r, (pinned ? "* " : "") + editing.value.trim())}
                      >
                        <Check size={15} />
                      </button>
                      <button className="p-2" aria-label="取消修改" onClick={() => edit(undefined)}>
                        <X size={15} />
                      </button>
                    </>
                  ) : (
                    <>
                      <div className="min-w-0 flex-1 wrap-anywhere">
                        {r.auto && <span className="mr-2 text-xs text-muted">自动</span>}
                        {value}
                      </div>
                      <button
                        className="p-2"
                        disabled={dirty}
                        aria-label={(pinned ? "取消置顶" : "置顶") + value}
                        title={pinned ? "取消置顶" : "置顶并转为手动记忆"}
                        onClick={() => change(r, pinned ? value : "* " + value)}
                      >
                        {pinned ? <PinOff size={15} /> : <Pin size={15} />}
                      </button>
                      <button
                        className="p-2"
                        disabled={dirty}
                        aria-label={"编辑" + value}
                        title="编辑为手动记忆"
                        onClick={() => {
                          ask(false);
                          edit({ ...r, value, original: r.value });
                        }}
                      >
                        <Pencil size={15} />
                      </button>
                      <button
                        className="p-2"
                        disabled={dirty}
                        aria-label={"删除" + value}
                        onClick={() => {
                          if (window.confirm("删除这条记忆？")) change(r, "");
                        }}
                      >
                        <Trash2 size={15} />
                      </button>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}
      <details className="mt-3" open={!entries.length || dirty || undefined}>
        <summary className="mb-2 cursor-pointer text-sm text-muted">批量编辑手动记忆</summary>
        <textarea
          aria-label="记忆内容"
          maxLength={2000}
          value={draft}
          placeholder="每行一条，行首加 * 置顶。"
          onChange={(e) => {
            const value = e.target.value;
            setBatch(value === p.memory ? undefined : { base: batch?.base ?? p.memory, value });
            ask(false);
            edit(undefined);
          }}
        />
        {conflict && (
          <p role="alert">其他页面已更新记忆。请复制要保留的改动，再点取消查看最新内容。</p>
        )}
        <div className="flex items-center gap-3 text-xs text-muted">
          <span className="mr-auto">{draft.length} / 2000</span>
          {dirty && <button onClick={() => setBatch(undefined)}>取消</button>}
          <button
            className="rounded-lg bg-ink px-3 py-2 text-on-ink"
            disabled={!dirty || conflict}
            onClick={() => commit(draft, auto)}
          >
            保存记忆
          </button>
        </div>
      </details>
    </>
  );
}
