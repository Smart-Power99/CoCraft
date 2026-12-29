import { Download } from "lucide-react";
import { defaults, invalid, scan, serialize, type Entry } from "../alma/prompt-app.ts";
import { downloadText } from "../ui.tsx";
import { generateClientId } from "../lib/id.ts";
import { Configure } from "./PromptApp.tsx";
import type { SkillSummary } from "@cocraft/protocol";
import type { ModelProfile } from "../api.ts";

export function PromptEditor({
  editing,
  edit,
  prompts,
  models,
  skills,
  reset,
  save,
  fail,
}: {
  editing: Entry;
  edit: (item: Entry) => void;
  prompts: Entry[];
  models: ModelProfile[];
  skills: SkillSummary[] | null;
  reset: () => void;
  save: (items: Entry[]) => void;
  fail: (message: string) => void;
}) {
  return (
    <form
      className="cc-app flex min-h-0 flex-col"
      onSubmit={(e) => {
        e.preventDefault();
        const name = editing.name.trim();
        if (!name || !editing.content.trim()) return fail("请填写名称和内容");
        if (prompts?.some((p) => p.id !== editing.id && p.name === name)) return fail("名称已使用");
        if (editing.app) {
          const problem = invalid(editing.app);
          if (problem) return fail(problem);
          if (editing.app.model && !models.some((m) => m.key === editing.app?.model))
            return fail("请重新选择可用模型。");
          if (editing.app.ids.some((id) => !skills?.some((s) => s.id === id)))
            return fail("请移除失效的 Skills 或服务。");
        }
        const now = new Date().toISOString();
        const item = {
          ...editing,
          name,
          id: editing.id || generateClientId(),
          createdAt: editing.createdAt || now,
          updatedAt: now,
        };
        save(editing.id ? prompts.map((p) => (p.id === item.id ? item : p)) : [item, ...prompts]);
      }}
    >
      <div className="grid auto-rows-max grid-cols-1 gap-3 overflow-y-auto p-4">
        <input
          autoFocus
          placeholder="提示名称"
          maxLength={60}
          value={editing.name}
          onChange={(e) => edit({ ...editing, name: e.target.value })}
        />
        <textarea
          aria-label="提示内容"
          placeholder={editing.app ? "例如，面向 {{读者}} 改写 {{原文}}" : "提示内容"}
          rows={editing.app ? 3 : 7}
          value={editing.content}
          onChange={(e) => {
            const content = e.target.value;
            edit({
              ...editing,
              content,
              app: editing.app
                ? { ...editing.app, fields: scan(content, editing.app.fields) }
                : undefined,
            });
            fail("");
          }}
        />
        {editing.app && (
          <Configure
            app={editing.app}
            models={models}
            skills={skills}
            update={(app) => {
              edit({ ...editing, app });
              fail("");
            }}
          />
        )}
      </div>
      <footer className="flex-wrap">
        <button
          type="button"
          aria-pressed={!!editing.app}
          onClick={() => {
            edit({
              ...editing,
              app: editing.app ? undefined : { ...defaults, fields: scan(editing.content) },
            });
            fail("");
          }}
        >
          变量表单
        </button>
        {editing.id && (
          <button
            type="button"
            aria-label="导出 JSON"
            title="导出已保存的模板与默认值"
            onClick={() =>
              downloadText(
                "prompt.json",
                serialize(prompts.find((p) => p.id === editing.id)!),
                "application/json",
              )
            }
          >
            <Download size={16} />
          </button>
        )}
        {editing.id && (
          <button
            type="button"
            className="text-danger"
            onClick={() => {
              if (window.confirm("删除这条快捷提示？"))
                save(prompts.filter((p) => p.id !== editing.id));
            }}
          >
            删除
          </button>
        )}
        <button type="button" className="ml-auto" onClick={reset}>
          取消
        </button>
        <button className="primary">保存</button>
      </footer>
    </form>
  );
}
