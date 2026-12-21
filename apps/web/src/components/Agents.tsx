import { teamRoles, resolveMember, roleCatalog, roleBrief } from "@cocraft/protocol";
import {
  teamPresets,
  rosterLimit,
  agentFaces,
  agentLabel,
  type AgentProfile,
  type AgentRoster,
} from "@cocraft/protocol";
import { TeamFace } from "./TeamFace.tsx";
import { Check, ArrowLeft, ArrowUpRight, Plus, Settings2 } from "lucide-react";
import { useState, useEffect } from "react";
import { api, describeError } from "../api.ts";
import { cx } from "../ui.tsx";

const field =
  "mt-2 block w-full rounded-xl border border-line bg-panel px-3 py-2.5 text-sm outline-none focus:border-accent";
const icon = "shrink-0 cursor-pointer rounded-full p-2 text-muted hover:bg-chip hover:text-fg";
const fresh: AgentProfile = {
  name: "",
  face: agentFaces[0],
  instructions: "",
  memberTools: ["search_material", "save_draft"],
};

const example: AgentProfile = {
  face: "🦉",
  name: "产品评审官",
  memberTools: fresh.memberTools,
  instructions:
    "你是产品评审官。先用一句话说明目标用户和核心任务，再按影响从高到低列出最多三个问题。每项给出原文依据、用户影响、修改建议和可验证的验收条件。区分事实和推测，缺少关键信息时先问一个问题。最后给出最值得优先验证的一项改动。",
};
function toggle<T extends string>(ids: T[] = [], id: T) {
  return ids.includes(id) ? ids.filter((k) => k !== id) : [...ids, id];
}
const pill =
  "inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-full border border-line px-3 py-1.5 text-sm wrap-anywhere hover:bg-hover aria-pressed:border-accent aria-pressed:bg-chip disabled:opacity-40";
export function Agents({
  auto,
  choose,
}: {
  auto: (label: string) => void;
  choose: (profile: AgentProfile) => void;
}) {
  const [category, show] = useState("全部");
  const [list, setList] = useState<AgentRoster>();
  const [editing, setEditing] = useState<number>();
  const [draft, setDraft] = useState(fresh);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    void api
      .agents()
      .then((v) => {
        if (current) setList(v);
      })
      .catch((e) => {
        if (current) setError(describeError(e));
      });
    return () => {
      current = false;
    };
  }, []);
  const [builtin, setBuiltin] = useState(false);
  const customRoles = list?.agents.filter((a) => !a.name.startsWith("✦")) ?? [];
  const roles = teamRoles.map((a) => resolveMember(list?.agents ?? [], a.name)!);
  const edit = (index?: number, selectedRole?: AgentProfile) => {
    setBuiltin(!!selectedRole?.name.startsWith("✦"));
    setEditing(index);
    setConfirm(false);
    setError("");
    setDraft(selectedRole ?? list?.agents[index ?? -1] ?? fresh);
  };
  async function save(remove = false) {
    if (!list || busy || editing === undefined) return;
    const agents = list.agents.slice();
    const profile = { ...draft, name: draft.name.trim(), instructions: draft.instructions.trim() };
    const original = agents[editing]?.name;
    if (remove && !builtin && agents.some((a) => a.members?.includes(original!)))
      return setError("请先从其他主助手的团队中移除这位成员。");
    if (remove) agents.splice(editing, 1);
    else {
      if (!builtin && !/^[a-zA-Z0-9_一-龥-]{1,20}$/.test(profile.name))
        return setError("名称限 1 至 20 个汉字、字母、数字、下划线或短横线。");
      if (builtin && !profile.instructions) return setError("请填写工作指令，或恢复默认。");
      if (!profile.instructions)
        profile.instructions =
          "作为" + profile.name + "，根据当前目标完成你负责的工作并交付可用成果。";
      if (
        agents.some((a, i) => i !== editing && a.name.toLowerCase() === profile.name.toLowerCase())
      )
        return setError("已有同名 Agent，请换一个名称。");
      if (original && original !== profile.name)
        for (const a of agents) {
          if (a.members?.includes(original))
            agents[agents.indexOf(a)] = {
              ...a,
              members: a.members.map((n) => (n === original ? profile.name : n)),
            };
        }
      agents[editing] = profile;
    }
    setBusy(true);
    try {
      setList(await api.saveAgents({ ...list, agents }));
      pick((ids) =>
        ids.flatMap((n) =>
          n !== original || builtin ? n : remove || profile.members?.length ? [] : [profile.name],
        ),
      );
      if (
        remove &&
        category === "自建" &&
        !agents.some((a) => !a.name.startsWith("✦") && !a.members?.length)
      )
        show("全部");
      edit();
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  }
  const [ids, pick] = useState<string[]>([]);
  const [name, rename] = useState("");
  const selected = ids.flatMap((id) => resolveMember(list?.agents ?? [], id) ?? []);
  async function assemble() {
    if (!list || busy || !selected.length) return;
    const title = name.trim() || "协作团队" + (customRoles.length + 1);
    if (!/^[a-zA-Z0-9_一-龥-]{1,20}$/.test(title))
      return setError("团队名限 1 至 20 个汉字、字母、数字、下划线或短横线。");
    if (list.agents.some((a) => a.name.toLowerCase() === title.toLowerCase()))
      return setError("已有同名角色或团队。");
    if (customRoles.length >= 32) return setError("已达到 32 个，请先移除不用的角色或团队。");
    const lead = {
      ...fresh,
      name: title,
      instructions: "你是团队队长，根据目标安排协作，核验成员成果，整合后交付。",
      members: selected.map((a) => a.name),
    };
    setBusy(true);
    try {
      const saved = await api.saveAgents({ ...list, agents: [...list.agents, lead] });
      setList(saved);
      choose(lead);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  }
  const creating = !builtin && editing === list?.agents.length && !!list;
  return (
    <section className="mx-auto max-w-2xl">
      <header className="mb-4 flex items-center gap-2">
        {editing !== undefined && (
          <button disabled={busy} aria-label="返回成员列表" className={icon} onClick={() => edit()}>
            <ArrowLeft size={18} />
          </button>
        )}
        <h2 className="flex-1 pl-1 text-lg font-semibold">
          {editing === undefined
            ? "Agents"
            : builtin
              ? "编辑角色"
              : creating
                ? "新建 Agent"
                : "编辑 Agent"}
        </h2>
        {creating && draft === fresh && (
          <button
            type="button"
            disabled={busy}
            className="cursor-pointer rounded-full bg-chip px-3 py-1.5 text-sm hover:bg-hover"
            onClick={() => setDraft(example)}
          >
            填入示例
          </button>
        )}
      </header>
      <div className="text-sm">
        {!list ? (
          !error && "正在加载…"
        ) : editing === undefined ? (
          <>
            <h3 className="mb-2 font-medium">团队</h3>
            <div className="mb-6 grid gap-2 sm:grid-cols-2">
              {[
                ...teamPresets.map((p) => ({
                  name: p.members.length ? p.label.slice(2) : "自动组队",
                  about: p.about,
                  people: p.members as readonly string[],
                  use: () => auto(p.label),
                  adjust: p.members.length ? () => pick(p.members.map((n) => "✦" + n)) : undefined,
                })),
                ...list.agents
                  .filter((a) => a.members?.length)
                  .map((a) => {
                    const people = a.members!.map((n) =>
                      agentLabel(resolveMember(list.agents, n)!),
                    );
                    return {
                      name: a.name,
                      about: people.join("、"),
                      people,
                      use: () => choose(a),
                      adjust: () => edit(list.agents.indexOf(a)),
                    };
                  }),
              ].map((t, i) => (
                <div
                  key={i}
                  className="flex min-w-0 items-center rounded-xl border border-line pr-1 hover:border-accent"
                >
                  <button
                    disabled={busy}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 p-3 text-left"
                    onClick={t.use}
                  >
                    <span className="flex -space-x-2">
                      {["队长", ...t.people.slice(0, 3)].map((n) => (
                        <TeamFace key={n} label={n} size={25} />
                      ))}
                    </span>
                    <span className="min-w-0">
                      <strong className="block truncate font-medium">{t.name}</strong>
                      <span className="block truncate text-xs text-muted" title={t.about}>
                        {t.about}
                      </span>
                    </span>
                  </button>
                  {t.adjust && (
                    <button
                      disabled={busy}
                      className={icon}
                      title={"调整 " + t.name}
                      onClick={t.adjust}
                    >
                      <Settings2 size={15} />
                    </button>
                  )}
                </div>
              ))}
            </div>
            <h3 className="mb-2 font-medium">
              角色{" "}
              <span className="ml-2 text-xs font-normal text-muted">
                点选角色组合团队，队长按目标分工
              </span>
            </h3>
            <div className="mb-3 flex flex-wrap gap-1" aria-label="角色分类">
              {[
                "全部",
                ...new Set(roleCatalog.map(([group]) => group)),
                ...(customRoles.some((a) => !a.members?.length) ? ["自建"] : []),
              ].map((label) => (
                <button
                  key={label}
                  type="button"
                  aria-pressed={category === label}
                  className="cursor-pointer rounded-full px-3 py-1 text-[13px] text-muted hover:bg-chip aria-pressed:bg-chip aria-pressed:font-medium aria-pressed:text-fg"
                  onClick={() => show(label)}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              {[...customRoles.filter((a) => !a.members?.length), ...roles]
                .filter(
                  (a) =>
                    category === "全部" ||
                    (category === "自建"
                      ? !a.name.startsWith("✦")
                      : roleCatalog.some(([group, n]) => category === group && a.name === "✦" + n)),
                )
                .map((a) => {
                  const on = ids.includes(a.name),
                    custom = !a.name.startsWith("✦");
                  return (
                    <div
                      key={a.name}
                      className={cx(
                        "flex min-w-0 items-center rounded-xl border pr-1",
                        on ? "border-accent bg-chip/60" : "border-line hover:bg-hover",
                      )}
                    >
                      <button
                        aria-pressed={on}
                        disabled={busy || (!on && selected.length >= rosterLimit)}
                        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 p-3 text-left"
                        onClick={() => {
                          setError("");
                          pick(toggle(ids, a.name));
                        }}
                      >
                        <TeamFace label={agentLabel(a)} size={32} />
                        <span className="min-w-0 flex-1">
                          <strong className="block truncate font-medium">
                            {custom ? a.name : agentLabel(a)}
                            {!custom && list.agents.includes(a) && (
                              <span className="ml-1 text-xs text-accent">已调整</span>
                            )}
                          </strong>
                          <span
                            className="block truncate text-xs text-muted"
                            title={a.instructions}
                          >
                            {custom ? a.instructions : roleBrief(a.name)}
                          </span>
                        </span>
                        {on ? (
                          <Check className="shrink-0 text-accent" size={16} />
                        ) : (
                          <Plus className="shrink-0 text-muted" size={15} />
                        )}
                      </button>
                      {custom && (
                        <>
                          <button
                            disabled={busy}
                            className={icon}
                            title={"单独使用 " + a.name}
                            onClick={() => choose(a)}
                          >
                            <ArrowUpRight size={16} />
                          </button>
                        </>
                      )}
                      <button
                        disabled={busy}
                        aria-label={"编辑 " + (custom ? a.name : agentLabel(a))}
                        className={icon}
                        onClick={() =>
                          edit(
                            list.agents.includes(a) ? list.agents.indexOf(a) : list.agents.length,
                            a,
                          )
                        }
                      >
                        <Settings2 size={16} />
                      </button>
                    </div>
                  );
                })}
            </div>
            {selected.length > 0 && (
              <div className="sticky bottom-0 z-10 mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-line bg-panel p-3 shadow-sm">
                <div className="flex max-w-full items-center -space-x-1 overflow-x-auto">
                  <TeamFace label="队长" />
                  {selected.map((a) => (
                    <TeamFace key={a.name} label={agentLabel(a)} />
                  ))}
                </div>
                <input
                  disabled={busy}
                  className="min-w-24 flex-1 rounded-lg border border-line px-2 py-1.5"
                  aria-label="团队名称"
                  placeholder="团队名称（可选）"
                  value={name}
                  onChange={(e) => rename(e.target.value)}
                  maxLength={20}
                />
                <button
                  disabled={busy}
                  className={icon}
                  onClick={() => {
                    pick([]);
                    rename("");
                    setError("");
                  }}
                >
                  清空
                </button>
                <button
                  disabled={busy}
                  className="cursor-pointer rounded-full bg-fg px-3 py-2 text-panel"
                  onClick={() => void assemble()}
                >
                  保存并使用
                </button>
                {error && <p className="w-full text-danger">{error}</p>}
              </div>
            )}
            <button
              disabled={customRoles.length >= 32}
              className="mt-3 flex w-full cursor-pointer items-center justify-center gap-2 rounded-2xl border border-dashed border-line py-4 font-medium hover:bg-hover"
              onClick={() => edit(list.agents.length)}
            >
              <Plus size={17} />
              {customRoles.length >= 32 ? "已达 32 名成员上限" : "新建 Agent"}
            </button>
          </>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!confirm) void save();
            }}
          >
            <fieldset disabled={busy} className="min-w-0 space-y-5">
              {builtin ? (
                <div className="flex items-center gap-3">
                  <TeamFace label={agentLabel(draft)} size={46} />
                  <div>
                    <strong className="text-base">{agentLabel(draft)}</strong>
                    <p className="text-xs text-muted">{roleBrief(draft.name)}</p>
                  </div>
                </div>
              ) : (
                <>
                  <div className="flex items-center gap-4">
                    <span className="grid size-16 shrink-0 place-items-center rounded-full bg-chip text-4xl">
                      {draft.face}
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {agentFaces.map((face) => (
                        <button
                          key={face}
                          type="button"
                          aria-label={"头像 " + face}
                          aria-pressed={face === draft.face}
                          onClick={() => setDraft({ ...draft, face })}
                          className={cx(
                            "size-9 cursor-pointer rounded-full text-xl hover:bg-hover",
                            draft.face === face && "bg-chip ring-1 ring-accent",
                          )}
                        >
                          {face}
                        </button>
                      ))}
                    </div>
                  </div>
                  <label className="block font-medium">
                    名称
                    <input
                      className={field}
                      value={draft.name}
                      maxLength={20}
                      placeholder="例如，品牌策划师"
                      onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                    />
                  </label>
                </>
              )}
              <label className="block font-medium">
                {builtin ? "工作指令" : "工作指令（选填）"}
                <textarea
                  rows={builtin ? 8 : 5}
                  className={field + " resize-y leading-6"}
                  value={draft.instructions}
                  maxLength={2000}
                  placeholder="你擅长品牌策划。先梳理目标受众，再给出三个方向，说明各自的取舍。"
                  onChange={(e) => setDraft({ ...draft, instructions: e.target.value })}
                />
              </label>
              <p className="-mt-3 text-xs leading-5 text-muted">
                {builtin
                  ? "修改只对你的账号生效，使用这个角色的团队下次运行时会采用新指令。"
                  : "只填名字也可以，模型会按任务选择可用工具。"}
                请勿填写密钥。
              </p>
              {!!list.agents[editing]?.members?.length && (
                <div className="border-t border-line pt-4">
                  <p className="mb-2 flex justify-between font-medium">
                    固定协作成员（选填）
                    <span className="text-xs text-muted">
                      {draft.members?.length ?? 0} / {rosterLimit}
                    </span>
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {[...list.agents, ...roles].map((a, i) => {
                      if (
                        (i < list.agents.length && a.name.startsWith("✦")) ||
                        i === editing ||
                        (a.members?.length && !draft.members?.includes(a.name))
                      )
                        return null;
                      const selected = draft.members?.includes(a.name) ?? false;
                      return (
                        <button
                          key={a.name}
                          className={pill}
                          type="button"
                          aria-pressed={selected}
                          disabled={
                            !selected &&
                            ((draft.members?.length ?? 0) >= rosterLimit ||
                              (draft.policy ?? "standard") !== "standard")
                          }
                          onClick={() =>
                            setDraft({ ...draft, members: toggle(draft.members, a.name) })
                          }
                        >
                          {agentLabel(a)}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
              {builtin && list.agents[editing] && (
                <button
                  type="button"
                  className="cursor-pointer text-sm text-muted hover:text-fg"
                  onClick={() => setConfirm(!confirm)}
                >
                  {confirm ? "取消恢复" : "恢复默认"}
                </button>
              )}
              {confirm && (
                <p className="text-danger">
                  {builtin
                    ? "恢复默认工作指令？已有团队仍保留此角色。"
                    : "删除「" + list.agents[editing]?.name + "」？历史消息会保留。"}
                </p>
              )}
              <div className="flex flex-wrap items-center justify-end gap-3">
                {!creating && !builtin && (
                  <button
                    type="button"
                    onClick={() => setConfirm(!confirm)}
                    className="mr-auto cursor-pointer text-danger"
                  >
                    {confirm ? "取消删除" : "删除"}
                  </button>
                )}
                {confirm ? (
                  <button type="button" className="primary-action" onClick={() => void save(true)}>
                    {builtin ? "确认恢复" : "确认删除"}
                  </button>
                ) : (
                  <button className="primary-action" type="submit">
                    {busy ? "保存中…" : creating ? "创建 Agent" : "保存修改"}
                  </button>
                )}
              </div>
            </fieldset>
          </form>
        )}
        {error && (editing !== undefined || !selected.length) && (
          <p role="alert" className="mt-3 text-danger">
            {error}
          </p>
        )}
      </div>
    </section>
  );
}
