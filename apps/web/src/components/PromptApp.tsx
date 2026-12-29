import { skillDetail } from "./skill-selection.ts";
import { GenieSelect } from "./leibox/GenieSelect.tsx";
import { ModelChoice } from "./ModelChoice.tsx";
import { PluginIcon } from "./PluginPicker.tsx";
import { useState } from "react";
import { agentMention, type SkillSummary } from "@cocraft/protocol";
import type { ModelProfile } from "../api.ts";
import {
  invalid,
  options,
  render,
  types,
  type Entry,
  type Preset,
  type Settings,
} from "../alma/prompt-app.ts";
import { ArrowUp } from "lucide-react";
type Catalog = { models: ModelProfile[]; skills: SkillSummary[] | null };
type Field = Settings["fields"][number];
function Input({
  field,
  update,
  editing = false,
}: {
  field: Field;
  update: (value: string) => void;
  editing?: boolean;
}) {
  const props = {
    "aria-label": field.name + (editing ? "默认值" : ""),
    value: field.value,
    required: !editing && field.required,
    onChange: (e: { target: { value: string } }) => update(e.target.value),
  };
  if (field.type === "select") {
    const values = options(field);
    const empty = editing ? "无默认值" : "请选择";
    return (
      <GenieSelect
        label={props["aria-label"]}
        value={field.value && !values.includes(field.value) ? null : field.value}
        onChange={update}
        placeholder={field.value ? "请重新选择" : empty}
        options={[{ value: "", label: empty }, ...values.map((value) => ({ value, label: value }))]}
      />
    );
  }
  if (field.type === "textarea")
    return (
      <textarea
        {...props}
        rows={editing ? 2 : 4}
        placeholder={editing ? "默认值（可选）" : "输入" + field.name}
      />
    );
  return (
    <input
      {...props}
      type={field.type}
      step={field.type === "number" ? "any" : undefined}
      placeholder={editing ? "默认值（可选）" : "输入" + field.name}
    />
  );
}
export function Configure({
  app,
  update,
  models,
  skills,
}: Catalog & { app: Settings; update: (app: Settings) => void }) {
  const [search, setSearch] = useState("");
  const matches = (skills ?? []).filter((s) =>
    [s.name, s.id, skillDetail(s)].join(" ").toLowerCase().includes(search.trim().toLowerCase()),
  );
  const missing = app.ids.filter((id) => !skills?.some((s) => s.id === id));
  return (
    <>
      <input
        aria-label="应用说明"
        placeholder="一句话说明用途（可选）"
        value={app.description}
        onChange={(e) => update({ ...app, description: e.target.value })}
      />
      {!app.fields.length && (
        <p className="text-muted">在提示内容中写入 {"{{变量名}}"}，下方会自动生成输入字段。</p>
      )}
      {app.fields.map((f) => {
        const patch = (changes: Partial<Field>) =>
          update({
            ...app,
            fields: app.fields.map((item) => (item === f ? { ...f, ...changes } : item)),
          });
        return (
          <fieldset key={f.name} className="grid min-w-0 gap-2 border-t border-line pt-3">
            <div className="flex flex-wrap items-center gap-2">
              <strong className="mr-auto wrap-anywhere">{f.name}</strong>
              <div className="compact-select max-w-full">
                <GenieSelect<Field["type"]>
                  label={f.name + "类型"}
                  value={f.type}
                  options={(Object.keys(types) as Field["type"][]).map((value) => ({
                    value,
                    label: types[value],
                  }))}
                  onChange={(type) => patch({ type, value: "", choices: "" })}
                />
              </div>
              <button
                type="button"
                aria-pressed={f.required}
                onClick={() => patch({ required: !f.required })}
              >
                {f.required ? "必填" : "选填"}
              </button>
            </div>
            {f.type === "select" && (
              <input
                aria-label={f.name + "选项"}
                value={f.choices}
                placeholder="选项用逗号分隔"
                onChange={(e) => {
                  const choices = e.target.value;
                  patch({
                    choices,
                    value: options({ ...f, choices }).includes(f.value) ? f.value : "",
                  });
                }}
              />
            )}
            <Input field={f} editing update={(value) => patch({ value })} />
          </fieldset>
        );
      })}
      <div className="grid gap-2 border-t border-line pt-3">
        <strong>仅本次运行生效</strong>
        <ModelChoice
          label="应用模型"
          models={models}
          value={app.model}
          inherit="沿用对话模型"
          onChange={(model) => update({ ...app, model })}
        />
        <GenieSelect<Preset["tools"]>
          label="应用工具"
          value={app.tools}
          onChange={(tools) => update({ ...app, tools, ids: [] })}
          options={[
            { value: "inherit", label: "沿用当前工具" },
            { value: "none", label: "纯聊天" },
            { value: "selected", label: "指定 Skills 或 MCP 服务" },
          ]}
        />
        {app.tools === "selected" && (
          <>
            <input
              type="search"
              aria-label="查找 Skills 或 MCP 工具"
              placeholder="查找 Skills、服务或工具名"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <div className="flex max-h-40 flex-wrap gap-1 overflow-auto">
              {missing.map((id) => (
                <button
                  type="button"
                  key={id}
                  onClick={() => update({ ...app, ids: app.ids.filter((x) => x !== id) })}
                >
                  移除失效项 {id}
                </button>
              ))}
              {matches.map((s) => {
                const picked = app.ids.includes(s.id);
                return (
                  <button
                    key={s.id}
                    title={skillDetail(s)}
                    className="min-w-0 max-w-full"
                    type="button"
                    disabled={!picked && app.ids.length >= 32}
                    aria-pressed={picked}
                    onClick={() =>
                      update({
                        ...app,
                        ids: picked ? app.ids.filter((id) => id !== s.id) : [...app.ids, s.id],
                      })
                    }
                  >
                    <PluginIcon id={s.id} size={15} />
                    <span className="wrap-anywhere">{s.name}</span>
                  </button>
                );
              })}
              {!matches.length && (
                <p className="text-muted">
                  {search.trim() ? "没有匹配的 Skills 或工具" : "暂无可用 Skills 或服务"}
                </p>
              )}
            </div>
          </>
        )}
      </div>
    </>
  );
}
export type RunApp = (prompt: string, preset: Preset) => void;
export function Runner({
  entry,
  app,
  models,
  skills,
  back,
  insert,
  run,
  blocked,
  noTools,
  model,
  ids,
}: Catalog & {
  entry: Entry;
  app: Settings;
  back: () => void;
  insert: (body: string) => void;
  run: RunApp;
  blocked: boolean;
  noTools: boolean;
  model: string;
  ids: string[];
}) {
  const [fields, set] = useState(app.fields);
  const body = render(entry.content, fields);
  const ready = !!body.trim() && !invalid({ ...app, fields }, true);
  const chosen = models.find((m) => m.key === (app.model || model));
  const selected = app.tools === "selected" ? app.ids : app.tools === "inherit" ? ids : [];
  const names = selected.map((id) => skills?.find((s) => s.id === id)?.name);
  const error = !chosen
    ? "模型不可用，请编辑应用。"
    : names.some((n) => !n)
      ? "所选 Skills 或服务不可用，请编辑应用。"
      : blocked
        ? "当前已有草稿、附件或任务，可将结果插入草稿。"
        : noTools && selected.length
          ? "请先退出纯聊天。"
          : agentMention(body.trim())
            ? "指定 Agent 的内容请插入草稿后发送。"
            : "";
  return (
    <form
      className="cc-app flex min-h-0 flex-col"
      onSubmit={(e) => {
        e.preventDefault();
        if (!error && ready) run(body.trim(), app);
      }}
    >
      <div className="grid gap-4 overflow-y-auto px-5 py-3">
        {entry.app?.description && <p className="text-muted">{entry.app.description}</p>}
        {fields.map((f) => (
          <div key={f.name} className="grid min-w-0 gap-1.5">
            <strong className="wrap-anywhere">
              {f.name}
              {!f.required && "（选填）"}
            </strong>
            <Input
              field={f}
              update={(value) => set(fields.map((x) => (x === f ? { ...x, value } : x)))}
            />
          </div>
        ))}
        <div className="grid gap-2 rounded-xl bg-hover p-3 text-[13px]">
          <strong className="wrap-anywhere">
            {chosen?.name} ·{" "}
            {app.tools === "none" || noTools ? "纯聊天" : names.join("、") || "自动选择工具"}
          </strong>
          <p className="max-h-40 overflow-auto leading-6 whitespace-pre-wrap text-muted wrap-anywhere">
            {body}
          </p>
        </div>
        {error && <p className="text-sm text-muted">{error}</p>}
      </div>
      <footer>
        <button type="button" onClick={back}>
          返回
        </button>
        <button type="button" disabled={!ready} onClick={() => insert(body)}>
          仅插入文字
        </button>
        <button className="primary" disabled={!!error || !ready}>
          运行
          <ArrowUp size={15} />
        </button>
      </footer>
    </form>
  );
}
