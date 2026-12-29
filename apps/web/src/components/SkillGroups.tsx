import { CraftMark } from "./CraftMark.tsx";
import { useState, useEffect } from "react";
import { ArrowLeft, Bot, Layers, Plus, X, Search, Trash2, Pencil, Check } from "lucide-react";
import {
  agentLabel,
  teamRoles,
  resolveMember,
  roleBrief,
  roleCatalog,
  presetFor,
  rosterLimit,
  type AgentProfile,
  type AgentRoster,
  type SkillSummary,
} from "@cocraft/protocol";
import { api, describeError } from "../api.ts";
import { groups, key, type Group } from "./skill-selection.ts";
import { prepareComposition, matchesGroup, coordinator } from "./composition.ts";
import "./selection.css";
import { recipes as starterTeams } from "./recipes.ts";
import { Print } from "./TeamDeck.tsx";

export type CombinationProps = {
  account: string;
  scope: string;
  skills: SkillSummary[];
  current: string[];
  label?: string;
  apply: (agent: AgentProfile | undefined, ids: string[], preset?: string) => void;
  active: boolean;
  disabled: boolean;
};
export function SkillGroups({
  account,
  scope,
  skills,
  current,
  apply,
  label,
  active: visible,
  disabled,
}: CombinationProps) {
  const [roster, load] = useState<AgentRoster>();
  const [saved, save] = useState(() => groups(account));
  const [legacy] = useState(() => (scope === account ? [] : groups(scope)));
  const [editor, showEditor] = useState(false);
  const [query, search] = useState("");
  const [members, pick] = useState<string[]>([]);
  const [source, base] = useState<string | undefined>(label);
  const [ids, set] = useState(current);
  const [title, rename] = useState("");
  const [editing, edit] = useState<string>();
  const [busy, wait] = useState(false);
  const [error, fail] = useState("");
  const [reload, retry] = useState(0);
  const [initialized, init] = useState(false);
  const [view, filter] = useState("Agents");
  function select(g: Group, ro: AgentRoster, own = false) {
    const lead = ro.agents.find((a) => agentLabel(a) === g.team);
    const preset = presetFor(g.team);
    base(g.team);
    pick(
      lead?.members?.length
        ? lead.members
        : lead
          ? [lead.name]
          : (preset?.members.map((n) => "✦" + n) ?? []),
    );
    set([...new Set([...g.ids, ...current.filter((id) => id.startsWith("mcp-"))])]);
    rename("art" in g ? g.name + " 副本" : own || !lead ? g.name : "");
    edit(own ? g.name : undefined);
    search("");
    filter("Agents");
    fail("");
  }
  useEffect(() => {
    if (!visible) return;
    let active = true;
    load(undefined);
    fail("");
    api.agents().then(
      (r) => {
        if (!active) return;
        load(r);
        if (!initialized) {
          const group = saved.find((g) => matchesGroup(g, label, current));
          select(group ?? { name: "", team: label, ids: current }, r, !!group);
          init(true);
        }
      },
      (e) => {
        if (active) fail(describeError(e));
      },
    );
    return () => {
      active = false;
    };
  }, [visible, reload]);
  const list = roster?.agents ?? [];
  const lead = list.find((a) => agentLabel(a) === source);
  const preset = presetFor(source);
  const missing = source && !lead && !preset;
  const roles = [
    ...list.filter((a) => !a.name.startsWith("✦") && !a.members?.length),
    ...teamRoles.map((a) => resolveMember(list, a.name)!),
  ];
  const options = skills.filter((s) => !s.id.startsWith("mcp-"));
  const fixed = lead?.skillIds ?? [];
  const valid = [...new Set([...fixed, ...ids])];
  const selected = members.length + ids.length + Number(!!source) > 0;
  function change(names: string[]) {
    base(undefined);
    pick(names);
    fail("");
  }
  function toggle(id: string) {
    set(ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]);
    fail("");
  }
  function reset() {
    change([]);
    set([]);
    edit(undefined);
    rename("");
    search("");
    filter("Agents");
  }
  function persist(next: Group[]) {
    localStorage.setItem(key(account), JSON.stringify(next));
    save(next);
  }
  const name = title.trim();
  const skillIds = ids.filter((id) => !id.startsWith("mcp-"));
  let result: ReturnType<typeof prepareComposition> | undefined;
  let issue = "";
  if (roster)
    try {
      if (missing) throw Error("原团队已不可用，请移除后重新选择");
      if (ids.some((id) => !skills.some((s) => s.id === id))) throw Error("请移除已停用的项目");
      if (preset && !preset.members.length && ids.some((id) => id.startsWith("mcp-")))
        throw Error("自动团队暂不支持 MCP");
      result = prepareComposition(roster, members, ids, name, lead);
    } catch (e) {
      issue = (e as Error).message;
    }
  async function use() {
    if (!result || busy || disabled || !roster) return;
    if (!selected) return;
    if (name && saved.some((g) => g.name === name && g.name !== editing))
      return fail("已有同名团队，请换个名字");
    const team = result.label ?? (preset && !preset.members.length ? preset.label : undefined);
    if (name && !team && !skillIds.length) return fail("至少添加一个 Agent 或 Skill");
    wait(true);
    fail("");
    try {
      if (result.update) {
        const next = await api.saveAgents(result.update);
        load(next);
        base(result.label);
      } else if (team) {
        const fresh = await api.agents();
        if (fresh.revision !== roster.revision) throw Error("角色列表已变更，请刷新后重试");
      }
      if (name) {
        const entry = { name, ids: skillIds, team };
        persist(editing ? saved.map((g) => (g.name === editing ? entry : g)) : [...saved, entry]);
      }
      apply(result.agent, ids, team);
    } catch (e) {
      fail(describeError(e));
    } finally {
      wait(false);
    }
  }
  function match(...values: string[]) {
    return values.join(" ").toLowerCase().includes(query.trim().toLowerCase());
  }
  const other = list.filter(
    (a) =>
      a.members?.length &&
      a.instructions !== coordinator &&
      !saved.some((g) => g.team === agentLabel(a)),
  );
  const recipes = [
    ...saved,
    ...legacy.map((g) => ({ ...g, name: g.name + "（房间）" })),
    ...other.map((a) => ({ name: a.name, team: agentLabel(a), ids: [] })),
    ...starterTeams([], skills),
  ];
  async function activate(g: Group) {
    if (!roster || busy || disabled) return;
    wait(true);
    fail("");
    try {
      const fresh = await api.agents();
      load(fresh);
      const agent = fresh.agents.find((a) => agentLabel(a) === g.team);
      if (g.team && !agent && !presetFor(g.team)) throw Error("原团队已不可用，请编辑团队");
      if (g.ids.some((id) => !skills.some((s) => s.id === id)))
        throw Error("部分技能已停用，请编辑团队");
      if (new Set([...(agent?.skillIds ?? []), ...g.ids]).size > 32)
        throw Error("技能超过 32 项，请编辑团队");
      apply(agent, g.ids, g.team);
    } catch (e) {
      fail(describeError(e));
    } finally {
      wait(false);
    }
  }
  const people = roles.filter(
    (a) =>
      !members.includes(a.name) &&
      match(
        a.name,
        roleBrief(a.name) ?? a.instructions,
        roleCatalog.find((r) => "✦" + r[1] === a.name)?.[0] ?? "",
      ),
  );
  const methods = options.filter(
    (s) => !valid.includes(s.id) && match(s.id, s.name, s.description),
  );
  return (
    <section className="mix" aria-busy={busy}>
      <div className="mixTop">
        {editor && (
          <button
            aria-label="返回团队"
            disabled={busy}
            onClick={() => {
              fail("");
              showEditor(false);
            }}
          >
            <ArrowLeft />
          </button>
        )}
        <h2>{editor ? (editing ? "编辑团队" : "新建团队") : "共创团队"}</h2>
        {!editor && recipes.length > 0 && (
          <button
            className="mixUse"
            disabled={!roster || busy}
            onClick={() => {
              reset();
              showEditor(true);
            }}
          >
            <Plus />
            新建团队
          </button>
        )}
      </div>
      {!roster ? (
        error ? (
          <p role="alert">
            {error} <button onClick={() => retry(reload + 1)}>重试</button>
          </p>
        ) : (
          <div className="mixLoad" role="status">
            正在读取角色…
          </div>
        )
      ) : !editor ? (
        <div className="teamShelf">
          {!recipes.length && (
            <div className="teamFirst">
              <TeamPrint />
              <h3>组建你的第一个团队</h3>
              <p>为常做的任务搭配助手和技能，也可以只选一种。</p>
              <button
                className="mixUse"
                onClick={() => {
                  reset();
                  showEditor(true);
                }}
              >
                <Plus />
                新建团队
              </button>
            </div>
          )}
          {recipes.map((g, i) => {
            const a = list.find((a) => agentLabel(a) === g.team);
            const names = a?.members?.length
              ? a.members
              : a
                ? [a.name]
                : (presetFor(g.team)?.members ?? []);
            const methods = [...new Set([...(a?.skillIds ?? []), ...g.ids])].map(
              (id) => skills.find((s) => s.id === id)?.name ?? id,
            );
            return (
              <div className="teamRow" key={i}>
                <button
                  disabled={disabled || busy}
                  aria-pressed={matchesGroup(g, label, current)}
                  onClick={() => activate(g)}
                >
                  {"art" in g && typeof g.art === "number" ? (
                    <Print art={g.art} />
                  ) : (
                    <TeamPrint variant={i} />
                  )}
                  <span>
                    <strong>{g.name}</strong>
                    <small>
                      {[...names.map((n) => n.replace(/^✦/, "")), ...methods].join(" · ")}
                    </small>
                  </span>
                  {matchesGroup(g, label, current) && <Check />}
                </button>
                <button
                  disabled={busy}
                  aria-label={("art" in g ? "从模板创建 " : "编辑 ") + g.name}
                  onClick={() => {
                    select(g, roster, i < saved.length);
                    showEditor(true);
                  }}
                >
                  <Pencil />
                </button>
              </div>
            );
          })}
          {(label || current.length > 0) &&
            !recipes.some((g) => matchesGroup(g, label, current)) && (
              <button
                className="teamDraft"
                onClick={() => {
                  select({ name: "", team: label, ids: current }, roster);
                  showEditor(true);
                }}
              >
                编辑当前对话配置
              </button>
            )}
          {error && <p role="alert">{error}</p>}
          {disabled && <p>请先结束当前任务或退出特殊模式</p>}
        </div>
      ) : (
        <fieldset disabled={busy}>
          <div className="mixTray">
            <div className="mixTitle">
              <Pencil />
              <input
                aria-label="团队名称"
                maxLength={32}
                placeholder="团队名称（填写后可复用）"
                value={title}
                onChange={(e) => rename(e.target.value)}
              />
              {editing && (
                <button
                  aria-label="删除团队"
                  onClick={() => {
                    if (confirm("删除「" + editing + "」的本机组合？已保存的角色与团队会保留。"))
                      try {
                        persist(saved.filter((g) => g.name !== editing));
                        reset();
                        showEditor(false);
                      } catch (e) {
                        fail(describeError(e));
                      }
                  }}
                >
                  <Trash2 />
                </button>
              )}
            </div>
            <div className="mixChosen">
              {missing || (preset && !preset.members.length) ? (
                <button onClick={() => change([])}>
                  {source}
                  <X />
                </button>
              ) : null}
              {members.map((n) => (
                <button
                  key={n}
                  aria-label={"移除 " + n.replace(/^✦/, "")}
                  onClick={() => change(members.filter((x) => x !== n))}
                >
                  <Bot />
                  {n.replace(/^✦/, "")}
                  <X />
                </button>
              ))}
              {valid.map((id) => (
                <button
                  key={id}
                  disabled={fixed.includes(id)}
                  aria-label={"移除 " + id}
                  onClick={() => toggle(id)}
                >
                  <Layers />
                  {skills.find((s) => s.id === id)?.name ?? id}
                  {fixed.includes(id) ? "（自带）" : <X />}
                </button>
              ))}
              {!selected && <p>从下方添加成员或技能</p>}
            </div>
          </div>
          <div className="mixFind">
            <label>
              <Search />
              <input
                type="search"
                aria-label="搜索角色和技能"
                placeholder="搜索名称或用途"
                value={query}
                onChange={(e) => search(e.target.value)}
              />
            </label>
            {["Agents", "Skills"].map((v) => (
              <button
                key={v}
                aria-pressed={view === v}
                onClick={() => {
                  filter(v);
                  search("");
                }}
              >
                {"Agents" === v ? "助手" : "技能"}{" "}
                {v === "Agents" ? members.length || "" : valid.length || ""}
              </button>
            ))}
          </div>
          <div className="mixList">
            {view !== "Skills" && (
              <section>
                {!people.length && <p>{query ? "没有匹配的角色" : "没有更多角色"}</p>}
                {people.map((a) => (
                  <button
                    key={a.name}
                    disabled={members.length >= rosterLimit}
                    onClick={() => change([...members, a.name])}
                  >
                    <span>
                      {a.name.replace(/^✦/, "")}
                      <small>{roleBrief(a.name) ?? a.instructions}</small>
                    </span>
                    <Plus />
                  </button>
                ))}
              </section>
            )}
            {view !== "Agents" && (
              <section>
                {!methods.length && <p>{query ? "没有匹配的技能" : "没有更多技能"}</p>}
                {methods.map((s) => (
                  <button
                    key={s.id}
                    disabled={valid.length >= 32}
                    title={s.description}
                    onClick={() => toggle(s.id)}
                  >
                    <span>
                      {s.name}
                      <small>{s.description}</small>
                    </span>
                    <Plus />
                  </button>
                ))}
              </section>
            )}
          </div>
          <footer>
            {(error || issue) && (
              <p role="alert">
                {error || issue} {error && <button onClick={() => retry(reload + 1)}>刷新</button>}
              </p>
            )}
            <div>
              <small>
                {disabled
                  ? "请先结束当前任务或退出特殊模式"
                  : result?.update
                    ? "成员配置存入账号，技能组合保存在本机"
                    : name
                      ? "组合保存在此浏览器"
                      : "在当前对话中沿用"}
              </small>
              <button className="mixUse" disabled={disabled || !!issue || !selected} onClick={use}>
                <Check />
                {busy ? "正在保存…" : name || result?.update ? "保存并使用" : "使用"}
              </button>
            </div>
          </footer>
        </fieldset>
      )}
    </section>
  );
}

function TeamPrint({ variant = 0 }: { variant?: number }) {
  return (
    <svg viewBox="0 0 120 96" aria-hidden="true" className="teamPrint">
      <g transform={`rotate(${(variant % 3) * 12 - 12} 60 48)`}>
        <rect x="14" y="15" width="64" height="66" rx="5" fill="var(--fg)" />
        <rect
          x="34"
          y="10"
          width="66"
          height="66"
          rx="5"
          fill="var(--panel)"
          stroke="var(--fg)"
          strokeWidth="1.5"
          transform="rotate(22 67 43)"
        />
        <g transform="translate(43 19)" color="var(--accent)">
          <CraftMark size={48} />
        </g>
      </g>
    </svg>
  );
}
