import { useState } from "react";
import type { ReactNode } from "react";
import { Check, Plus, Pencil, Trash2, Settings2, ArrowLeft } from "lucide-react";
import type { SkillSummary } from "@cocraft/protocol";
import { PluginIcon } from "./PluginPicker.tsx";

import { groups, key, isAddedSkill, type Group } from "./skill-selection.ts";
export function SkillGroups({
  account,
  skills,
  current,
  select,
  management,
}: {
  account: string;
  skills: SkillSummary[];
  current: string[];
  select: (ids: string[]) => void;
  management: ReactNode;
}) {
  const [custom, update] = useState(() => groups(account));
  const [ids, set] = useState(current.filter((id) => isAddedSkill(id)));
  const [query, search] = useState("");
  const [editing, edit] = useState("");
  const [name, rename] = useState("");
  const [error, fail] = useState("");
  const available = skills.filter((s) => s.installed && isAddedSkill(s.id));
  const byId = new Map(available.map((s) => [s.id, s]));
  function save(next: Group[]) {
    try {
      localStorage.setItem(key(account), JSON.stringify(next));
      update(next);
      fail("");
      rename("");
      edit("");
    } catch {
      fail("浏览器未能保存，请检查存储空间。");
    }
  }
  const active = custom.find(
    (g) => g.ids.length === ids.length && g.ids.every((id) => ids.includes(id)),
  );
  const other = current.filter((id) => !isAddedSkill(id));
  const [managing, manage] = useState(false);
  const missingIds = ids.filter((id) => !byId.has(id));
  const invalid = missingIds.length > 0;
  const visible = available.filter((s) =>
    [s.name, s.description].some((x) => x.toLowerCase().includes(query.trim().toLowerCase())),
  );
  if (managing)
    return (
      <>
        <button
          className="mb-4 flex cursor-pointer items-center gap-1 text-sm text-muted"
          onClick={() => manage(false)}
        >
          <ArrowLeft size={15} />
          返回 Skills
        </button>
        {management}
      </>
    );
  return (
    <section className="min-w-0">
      <header className="mb-4 flex items-center justify-between">
        <h3 className="text-lg font-semibold">Skills</h3>
        {management && (
          <button
            className="flex cursor-pointer items-center gap-1 rounded-lg px-2 py-1.5 text-[13px] text-muted hover:bg-hover"
            onClick={() => manage(true)}
          >
            <Settings2 size={15} />
            安装与管理
          </button>
        )}
      </header>
      {custom.length > 0 && <h4 className="mb-2 text-sm font-medium">技能组</h4>}
      <div className="grid gap-2 sm:grid-cols-2">
        {custom.map((g) => {
          const missing = g.ids.filter((id) => !byId.has(id));
          const selected = active?.name === g.name;
          return (
            <div
              key={g.name}
              className={
                "relative min-w-0 rounded-xl border " +
                (selected ? "border-accent bg-chip" : "border-line hover:bg-hover")
              }
            >
              <button
                className="flex h-full w-full cursor-pointer items-center gap-3 p-3 text-left text-[13px] disabled:opacity-60"
                disabled={!!missing.length}
                aria-pressed={selected}
                onClick={() => {
                  set(g.ids);
                  search("");
                  edit("");
                  rename("");
                  fail("");
                }}
              >
                <span className="flex shrink-0 -space-x-1">
                  {g.ids.slice(0, 3).map((id) => (
                    <span
                      key={id}
                      className="grid size-6 place-items-center rounded-full bg-sidebar ring-2 ring-panel"
                    >
                      <PluginIcon id={id} size={14} />
                    </span>
                  ))}
                </span>
                <span className="min-w-0 flex-1">
                  <strong className="block truncate font-medium">{g.name}</strong>
                  <span className="block truncate text-xs text-muted">
                    {missing.length
                      ? "未启用 · " + missing.join("、")
                      : g.ids.map((id) => byId.get(id)?.name).join("、")}
                  </span>
                </span>
                {selected && <Check className="shrink-0 text-accent" size={15} />}
                <span className="w-12 shrink-0" />
              </button>

              <button
                aria-label={"编辑 " + g.name}
                className="absolute top-3 right-10 cursor-pointer p-1 text-muted hover:text-fg"
                onClick={() => {
                  set(g.ids);
                  edit(g.name);
                  rename(g.name);
                  search("");
                  fail("");
                }}
              >
                <Pencil size={15} />
              </button>
              <button
                aria-label={"删除 " + g.name}
                className="absolute top-3 right-3 cursor-pointer p-1 text-muted hover:text-danger"
                onClick={() => save(custom.filter((c) => c !== g))}
              >
                <Trash2 size={15} />
              </button>
            </div>
          );
        })}
      </div>
      {!available.length ? (
        <div className="rounded-xl border border-dashed border-line px-4 py-10 text-center text-sm text-muted">
          {management ? "安装技能后，可在这里选择并保存组合。" : "暂无可用的已安装技能。"}
        </div>
      ) : (
        <div className="mt-5 mb-3 flex items-center gap-3 text-sm">
          <h4 className="font-medium">已安装</h4>
          <span className="text-xs text-muted">选中两项或更多技能即可保存组合</span>
        </div>
      )}
      {available.length > 0 && (
        <input
          type="search"
          aria-label="搜索已安装技能"
          placeholder="搜索技能名称或用途"
          value={query}
          onChange={(e) => search(e.target.value)}
          className="mb-3 h-9 w-full rounded-lg border border-line px-3 text-[13px]"
        />
      )}
      {invalid && (
        <div className="mb-3 rounded-lg bg-chip p-3 text-xs wrap-anywhere">
          已停用或卸载 · {missingIds.map((id) => id.slice(5)).join("、")}{" "}
          <button
            className="cursor-pointer underline"
            onClick={() => set(ids.filter((id) => byId.has(id)))}
          >
            移除失效项
          </button>
        </div>
      )}
      {query && !visible.length && <p className="py-3 text-sm text-muted">没有匹配的技能</p>}
      <div className="grid gap-2 sm:grid-cols-2">
        {visible.map((s) => (
          <button
            key={s.id}
            aria-pressed={ids.includes(s.id)}
            title={s.description}
            onClick={() =>
              set(ids.includes(s.id) ? ids.filter((id) => id !== s.id) : [...ids, s.id])
            }
            className="flex min-w-0 cursor-pointer items-center gap-2 rounded-xl border border-line p-3 text-left text-[13px] hover:bg-hover aria-pressed:border-accent aria-pressed:bg-chip"
          >
            <span className="grid size-8 shrink-0 place-items-center rounded-full bg-sidebar">
              <PluginIcon id={s.id} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">{s.name}</span>
              <span className="line-clamp-2 text-xs wrap-anywhere text-muted">{s.description}</span>
            </span>
            {ids.includes(s.id) ? (
              <Check size={16} className="text-accent" />
            ) : (
              <Plus size={16} className="text-muted" />
            )}
          </button>
        ))}
      </div>
      {ids.length >= 2 && (
        <div className="mt-4 flex gap-2">
          <input
            className="min-w-0 flex-1 rounded-xl border border-line px-3 py-2 text-sm"
            aria-label="技能组名称"
            maxLength={24}
            placeholder="为常用组合命名"
            value={name}
            onChange={(e) => rename(e.target.value)}
          />
          <button
            disabled={invalid || !name.trim() || ids.length > 32}
            className="cursor-pointer rounded-xl bg-chip px-3 text-sm disabled:opacity-50"
            onClick={() => {
              if (custom.some((g) => g.name !== editing && g.name === name.trim()))
                return fail("该名称已使用。");
              if (active && active.name !== editing)
                return fail("该组合已保存为「" + active.name + "」。");
              if (editing)
                return save(
                  custom.map((g) => (g.name === editing ? { name: name.trim(), ids } : g)),
                );
              save([...custom, { name: name.trim(), ids }]);
            }}
          >
            {editing ? "更新组合" : "保存组合"}
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="mt-2 text-sm text-danger">
          {error}
        </p>
      )}
      {(ids.length > 0 || current.some(isAddedSkill)) && (
        <footer className="sticky -bottom-4 mt-4 flex items-center justify-between gap-2 border-t border-line bg-panel py-3 sm:-bottom-6">
          <button
            className="cursor-pointer text-xs text-muted"
            onClick={() => {
              set([]);
              edit("");
              rename("");
              fail("");
              search("");
            }}
          >
            清空
          </button>
          <span className="text-xs text-muted">
            {ids.length + other.length > 32
              ? "本轮最多 32 项"
              : invalid
                ? "技能已停用，请重新选择"
                : "已选 " + ids.length + " 个技能"}
          </span>
          <button
            disabled={invalid || ids.length + other.length > 32}
            className="shrink-0 cursor-pointer rounded-xl bg-fg px-4 py-2 text-sm text-bg disabled:opacity-50"
            onClick={() => {
              select([...ids, ...other]);
            }}
          >
            {ids.length ? "应用到本轮" : "移除技能"}
          </button>
        </footer>
      )}
    </section>
  );
}
