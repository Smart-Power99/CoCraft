// Placeholder syntax adapted from yetone/alma 975c362 postmortem/023-prompt-apps.md (MIT, see LICENSE).
import type { Prompt } from "./prompt.ts";
export const types = { text: "单行文本", textarea: "多行文本", select: "下拉选择", number: "数字" };
type Field = {
  name: string;
  type: keyof typeof types;
  required: boolean;
  value: string;
  choices: string;
};
export type Preset = { model: string; tools: "inherit" | "none" | "selected"; ids: string[] };
export type Settings = Preset & { description: string; fields: Field[] };
export type Entry = Prompt & { app?: Settings };
export const defaults: Settings = {
  description: "",
  fields: [],
  model: "",
  tools: "inherit",
  ids: [],
};
const token = /(?:\{\{|｛｛)[ \t]*([^{}｛｝\r\n]{1,64}?)[ \t]*(?:\}\}|｝｝)/gu;
export function scan(content: string, previous: Field[] = []): Field[] {
  const names = new Set(Array.from(content.matchAll(token), (m) => m[1]!.trim()).filter(Boolean));
  return Array.from(
    names,
    (name) =>
      previous.find((f) => f.name === name) ?? {
        name,
        type: "text",
        required: true,
        value: "",
        choices: "",
      },
  );
}
export function options(field: Field) {
  return [
    ...new Set(
      field.choices
        .split(/[,，\n]/)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
}
export function render(template: string, fields: Field[]) {
  const values = new Map(fields.map((f) => [f.name, f.value]));
  return template.replace(token, (whole, key: string) => values.get(key.trim()) ?? whole);
}
export function invalid(app: Settings, run = false) {
  if (!app.fields.length) return "请在正文中加入 {{变量名}}。";
  if (app.fields.length > 32) return "最多支持 32 个变量。";
  if (app.tools === "selected" && (!app.ids.length || app.ids.length > 32))
    return "请选择 1 到 32 项技能或 MCP 服务。";
  for (const f of app.fields) {
    if (f.type === "select" && (!options(f).length || (f.value && !options(f).includes(f.value))))
      return "请检查「" + f.name + "」的选项和默认值。";
    if (
      f.type === "number" &&
      f.value &&
      !/^-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(f.value)
    )
      return "请为「" + f.name + "」填写数字。";
    if (run && f.required && !f.value.trim()) return "请填写「" + f.name + "」。";
  }
}
export function isSettings(app: Settings) {
  return (
    !!app &&
    typeof app.description === "string" &&
    typeof app.model === "string" &&
    ["inherit", "none", "selected"].includes(app.tools) &&
    Array.isArray(app.ids) &&
    app.ids.length <= 32 &&
    app.ids.every((x) => typeof x === "string" && /^[a-z][a-z0-9-]{0,70}$/.test(x)) &&
    new Set(app.ids).size === app.ids.length &&
    Array.isArray(app.fields) &&
    app.fields.length <= 32 &&
    app.fields.every(
      (f) =>
        f &&
        typeof f.name === "string" &&
        typeof f.type === "string" &&
        Object.hasOwn(types, f.type) &&
        typeof f.value === "string" &&
        typeof f.choices === "string" &&
        typeof f.required === "boolean",
    )
  );
}
export function serialize(entry: Entry) {
  return JSON.stringify(
    {
      format: "cocraft.prompt.v1",
      name: entry.name,
      promptTemplate: entry.content,
      app: entry.app,
    },
    null,
    2,
  );
}
export function parse(text: string): Entry {
  const data = JSON.parse(text);
  if (
    data?.format !== "cocraft.prompt.v1" ||
    typeof data.name !== "string" ||
    data.name.length > 60 ||
    !data.name.trim() ||
    typeof data.promptTemplate !== "string" ||
    !data.promptTemplate.trim() ||
    (data.app !== undefined && !isSettings(data.app))
  )
    throw Error("无效的提示文件");
  const content: string = data.promptTemplate;
  const app: Settings | undefined = data.app;
  if (app) {
    const names = scan(content);
    if (
      invalid(app) ||
      names.length !== app.fields.length ||
      names.some((f, i) => f.name !== app.fields[i]?.name)
    )
      throw Error("模板变量不匹配");
  }
  return { id: "", name: data.name, content, app, createdAt: "", updatedAt: "", sortOrder: 0 };
}
export const example: Entry = {
  id: "example-rewrite",
  name: "改写文案",
  content: "请面向{{读者}}，用{{风格}}的语气改写以下内容，保留原意和事实。\n\n{{原文}}",
  createdAt: "",
  updatedAt: "",
  sortOrder: 0,
  app: {
    ...defaults,
    description: "指定读者和语气，保留原意",
    fields: [
      { name: "读者", type: "text", required: true, value: "普通读者", choices: "" },
      { name: "风格", type: "select", required: true, value: "简洁", choices: "简洁，正式，轻松" },
      { name: "原文", type: "textarea", required: true, value: "", choices: "" },
    ],
  },
};
