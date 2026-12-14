import type {
  DiscoveredModel,
  ManagedModel,
  ModelApi,
  ModelConnection,
  ModelConnectionInput,
  ThinkingLevel,
} from "@cocraft/protocol";
import {
  Activity,
  ArrowLeft,
  Brain,
  Check,
  ChevronDown,
  Eye,
  Image as ImageIcon,
  LoaderCircle,
  MessageSquare,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { describeError, effortLevels, request, sendJson, thinkingLabels } from "../api.ts";
import { cx, IconButton, toast } from "../ui.tsx";
import { LabelInput } from "./bencho/LabelInput.tsx";
import { Seek } from "./bencho/Seek.tsx";
import { Toggle } from "./bencho/Toggle.tsx";
import { GenieSelect } from "./leibox/GenieSelect.tsx";

const ROOT = "/admin/model-connections";

export const PROTOCOLS: Record<ModelApi, { title: string; short: string; example: string }> = {
  "openai-completions": {
    title: "OpenAI Chat Completions",
    short: "Chat Completions",
    example: "https://api.openai.com/v1",
  },
  "openai-responses": {
    title: "OpenAI Responses",
    short: "Responses",
    example: "https://api.openai.com/v1",
  },
  "anthropic-messages": {
    title: "Anthropic Messages",
    short: "Anthropic",
    example: "https://api.anthropic.com",
  },
};

export const ghostButton =
  "inline-flex h-10 cursor-pointer items-center justify-center gap-1.5 rounded-xl px-3.5 text-[13px] font-medium text-fg ring-1 ring-line transition-[background-color,transform] duration-150 hover:bg-hover active:scale-[0.97] disabled:pointer-events-none disabled:opacity-50";
export const primaryButton =
  "inline-flex h-10 cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-ink px-4 text-[13px] font-medium text-on-ink transition-[opacity,transform] duration-150 hover:opacity-90 active:scale-[0.97] disabled:pointer-events-none disabled:opacity-50";

/* ---------- Categories ---------- */

type Category = "all" | "chat" | "vision" | "reasoning" | "image";

const CATEGORIES: { id: Category; label: string; icon?: LucideIcon }[] = [
  { id: "all", label: "全部" },
  { id: "chat", label: "对话", icon: MessageSquare },
  { id: "vision", label: "视觉", icon: Eye },
  { id: "reasoning", label: "推理", icon: Brain },
  { id: "image", label: "生图", icon: ImageIcon },
];

const isChat = (model: ManagedModel) => model.kind !== "image";
const seesImages = (model: ManagedModel) =>
  model.kind !== "image" && Boolean(model.input?.includes("image"));
const reasons = (model: ManagedModel) => model.kind !== "image" && model.reasoning;

function inCategory(model: ManagedModel, category: Category) {
  switch (category) {
    case "all":
      return true;
    case "chat":
      return isChat(model);
    case "vision":
      return seesImages(model);
    case "reasoning":
      return reasons(model);
    case "image":
      return model.kind === "image";
  }
}

function tokens(value: number) {
  if (value >= 1_000_000) return `${+(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1000) return `${Math.round(value / 1000)}K`;
  return String(value);
}

function host(url: string) {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function isNonChatModel(model: DiscoveredModel) {
  return Boolean(model.outputModalities?.length && !model.outputModalities.includes("text"));
}

/* Collage paper colors, one per provider, so cards are recognisable at a glance. */
const MARKS = [
  { paper: "#e8551c", ink: "#fffaf3" },
  { paper: "#22304a", ink: "#f6f5f1" },
  { paper: "#2e6b5e", ink: "#f4f1e8" },
  { paper: "#f2c14e", ink: "#1c1b19" },
  { paper: "#7a2e1d", ink: "#fbfaf7" },
];

function ProviderMark({ id, size = "md" }: { id: string; size?: "sm" | "md" }) {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  const mark = MARKS[hash % MARKS.length]!;
  return (
    <span
      aria-hidden="true"
      className={cx(
        "grid shrink-0 place-items-center rounded-xl font-serif font-bold uppercase shadow-soft",
        size === "md" ? "size-10 text-lg" : "size-8 text-sm",
      )}
      style={{ background: mark.paper, color: mark.ink, rotate: `${(hash % 5) - 2}deg` }}
    >
      {id.slice(0, 1)}
    </span>
  );
}

function CapabilityIcons({ model }: { model: ManagedModel }) {
  const items: { icon: LucideIcon; label: string }[] = [];
  if (isChat(model)) items.push({ icon: MessageSquare, label: "对话" });
  if (model.kind === "image") items.push({ icon: ImageIcon, label: "生图" });
  if (seesImages(model)) items.push({ icon: Eye, label: "视觉" });
  if (reasons(model)) items.push({ icon: Brain, label: "推理" });
  return (
    <span className="flex shrink-0 items-center gap-2.5">
      {items.map(({ icon: Icon, label }) => (
        <span
          key={label}
          title={label}
          className="inline-flex items-center gap-1 text-xs text-muted"
        >
          <Icon className="size-3" aria-hidden="true" />
          <span className="max-sm:sr-only">{label}</span>
        </span>
      ))}
    </span>
  );
}

/* ---------- Model test ---------- */

type TestState =
  | { status: "testing" }
  | { status: "ok"; passed: number }
  | {
      status: "failed";
      message: string;
    };

function testInput(connection: ModelConnection, model: ManagedModel): ModelConnectionInput {
  return { api: connection.api, baseUrl: connection.baseUrl, model };
}

/* ---------- Provider card ---------- */

function ProviderCard({
  connection,
  shown,
  test,
  busy,
  onToggle,
  onTest,
  onEdit,
  onRemove,
}: {
  connection: ModelConnection;
  shown: ManagedModel[];
  test?: TestState;
  busy: boolean;
  onToggle: (enabled: boolean) => void;
  onTest: () => void;
  onEdit: () => void;
  onRemove: () => Promise<void>;
}) {
  const [confirm, setConfirm] = useState(false);
  const [removing, setRemoving] = useState(false);
  const enabled = connection.models.filter((model) => model.enabled !== false).length;
  const total = connection.models.length;
  const [expanded, setExpanded] = useState(false);
  const visible = expanded ? shown : shown.slice(0, 4);
  const chatModels = connection.models.filter(isChat).length;
  return (
    <article className="provider-card min-w-0 rounded-2xl border border-line bg-panel">
      <header className="flex items-center gap-3 rounded-t-2xl bg-sidebar px-4 py-3">
        <ProviderMark id={connection.id} />
        <div className="min-w-0 flex-1">
          <h4 className="truncate text-[15px] font-semibold" title={connection.id}>
            {connection.id}
          </h4>
          <p className="truncate text-xs text-muted">{PROTOCOLS[connection.api].short}</p>
        </div>
        <span className="shrink-0 text-xs text-muted">
          {enabled ? `已启用 ${enabled}/${total}` : "已暂停"}
        </span>
        <Toggle
          label={`启用 ${connection.id} 的全部模型`}
          checked={enabled > 0}
          busy={busy}
          onChange={onToggle}
        />
      </header>
      {test && (
        <div className="px-4 py-2" role="status">
          {test?.status === "testing" && (
            <span className="inline-flex items-center gap-1 rounded-full bg-chip px-2.5 py-0.5 text-xs text-muted">
              <LoaderCircle className="size-3 animate-spin" aria-hidden="true" />
              测试中
            </span>
          )}
          {test?.status === "ok" && (
            <span className="inline-flex items-center gap-1 rounded-full bg-chip px-2.5 py-0.5 text-xs text-fg">
              <Check className="size-3 text-accent" aria-hidden="true" />
              连接正常 · {test.passed} 个对话模型
            </span>
          )}
          {test?.status === "failed" && (
            <span
              className="inline-flex max-w-full items-center gap-1 rounded-full bg-danger-soft px-2.5 py-0.5 text-xs text-danger"
              title={test.message}
            >
              <X className="size-3 shrink-0" aria-hidden="true" />
              <span className="truncate">测试失败</span>
            </span>
          )}
        </div>
      )}
      {test?.status === "failed" && (
        <p role="alert" className="mx-4 mb-3 text-xs leading-5 break-words text-danger">
          {test.message}
        </p>
      )}
      <ul className="divide-y divide-line border-t border-line px-4">
        {visible.map((model) => {
          const on = model.enabled !== false;
          return (
            <li
              key={model.id}
              className="flex min-h-11 items-center gap-3 text-sm"
              title={model.id}
            >
              <span
                aria-hidden="true"
                className={cx(
                  "size-1.5 shrink-0 rounded-full",
                  on ? "bg-[#388572]" : "bg-faint/50",
                )}
              />
              <span className={cx("min-w-0 flex-1 truncate", !on && "text-faint")}>
                {model.name || model.id}
                {!on && "（已暂停）"}
              </span>
              <CapabilityIcons model={model} />
              {model.kind !== "image" ? (
                <span className="w-12 shrink-0 text-right font-mono text-xs text-muted">
                  {tokens(model.contextWindow)}
                </span>
              ) : (
                <span className="w-12 text-right text-muted" aria-hidden="true">
                  —
                </span>
              )}
            </li>
          );
        })}
        {shown.length > 4 && (
          <li>
            <button
              type="button"
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
              className="h-10 cursor-pointer text-sm text-muted hover:text-fg"
            >
              {expanded ? "收起" : `展开其余 ${shown.length - 4} 个模型`}
            </button>
          </li>
        )}
      </ul>
      <footer className="flex min-h-11 items-center gap-2 border-t border-line px-3 py-1">
        {confirm ? (
          <>
            <span className="min-w-0 flex-1 truncate text-[13px] text-danger">
              删除服务商和 {total} 个模型？
            </span>
            <button type="button" className={ghostButton} onClick={() => setConfirm(false)}>
              取消
            </button>
            <button
              type="button"
              disabled={removing}
              className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full bg-danger px-3.5 text-[13px] font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50 dark:text-[#1c1b19]"
              onClick={() => {
                setRemoving(true);
                void onRemove().finally(() => setRemoving(false));
              }}
            >
              {removing && <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />}
              删除
            </button>
          </>
        ) : (
          <>
            <span
              className="mr-auto min-w-0 truncate pl-1 font-mono text-xs text-muted"
              title={connection.baseUrl}
            >
              {host(connection.baseUrl)}
            </span>
            <IconButton
              label={chatModels ? "测试对话模型" : "没有可测试的对话模型"}
              size="sm"
              disabled={!chatModels || test?.status === "testing"}
              onClick={onTest}
            >
              <Activity className="size-4" aria-hidden="true" />
            </IconButton>
            <button
              type="button"
              aria-label="编辑服务商"
              className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-[13px] font-medium hover:bg-hover"
              onClick={onEdit}
            >
              <Pencil className="size-3.5" aria-hidden="true" />
              编辑
            </button>
            <IconButton label="删除服务商" size="sm" onClick={() => setConfirm(true)}>
              <Trash2 className="size-4" aria-hidden="true" />
            </IconButton>
          </>
        )}
      </footer>
    </article>
  );
}

/* ---------- Provider editor ---------- */

type DraftModel = {
  key: string;
  id: string;
  name: string;
  kind: "chat" | "image";
  enabled: boolean;
  contextWindow: string;
  maxTokens: string;
  reasoning: boolean;
  acceptsImages: boolean;
  thinking: ThinkingLevel | "";
  output: string;
  /** The saved model this row edits; absent for rows added in this editor. */
  original?: ManagedModel;
};

let nextKey = 1;

function draftModel(model: ManagedModel): DraftModel {
  return {
    key: `m${nextKey++}`,
    id: model.id,
    name: model.name ?? "",
    kind: model.kind ?? "chat",
    enabled: model.enabled !== false,
    contextWindow: model.kind === "image" ? "" : String(model.contextWindow),
    maxTokens: model.kind === "image" ? "" : String(model.maxTokens),
    reasoning: model.kind === "image" ? false : model.reasoning,
    acceptsImages: seesImages(model),
    thinking: model.kind === "image" ? "" : (model.defaults.thinkingLevel ?? ""),
    output:
      model.kind === "image" || !model.defaults.maxTokens ? "" : String(model.defaults.maxTokens),
    original: model,
  };
}

function newModel(id: string, found?: DiscoveredModel, api?: ModelApi): DraftModel {
  const imageOnly =
    Boolean(found?.outputModalities?.includes("image")) &&
    found !== undefined &&
    isNonChatModel(found) &&
    api !== "anthropic-messages";
  return {
    key: `m${nextKey++}`,
    id,
    name: found?.name && found.name !== id ? found.name.slice(0, 120) : "",
    kind: imageOnly ? "image" : "chat",
    enabled: true,
    contextWindow: found?.contextWindow ? String(found.contextWindow) : "",
    maxTokens: found?.maxTokens ? String(found.maxTokens) : "",
    reasoning: false,
    acceptsImages: Boolean(found?.inputModalities?.includes("image")),
    thinking: "",
    output: "",
  };
}

/** Validate one row and turn it into the server's model shape. */
function managedOf(row: DraftModel): ManagedModel {
  const id = row.id.trim();
  if (!id) throw new Error("请填写模型 ID。");
  const shared = {
    id,
    ...(row.name.trim() ? { name: row.name.trim() } : {}),
    enabled: row.enabled,
  };
  if (row.kind === "image") return { ...shared, kind: "image" };
  const contextWindow = Number(row.contextWindow);
  const maxTokens = Number(row.maxTokens);
  if (!Number.isInteger(contextWindow) || contextWindow < 1)
    throw new Error("上下文窗口需要是正整数。");
  if (!Number.isInteger(maxTokens) || maxTokens < 1) throw new Error("最大输出需要是正整数。");
  if (maxTokens > contextWindow) throw new Error("最大输出不能超过上下文窗口。");
  const output = row.output ? Number(row.output) : undefined;
  if (output !== undefined && (!Number.isInteger(output) || output < 1 || output > maxTokens))
    throw new Error("默认输出需要是不超过最大输出的正整数。");
  return {
    ...shared,
    kind: "chat",
    contextWindow,
    maxTokens,
    reasoning: row.reasoning,
    ...(row.acceptsImages ? { input: ["text", "image"] as const } : {}),
    defaults: {
      ...(row.reasoning && row.thinking ? { thinkingLevel: row.thinking } : {}),
      ...(output ? { maxTokens: output } : {}),
    },
  } as ManagedModel;
}

/** Compare after normalising the saved model through the same draft round-trip. */
function unchanged(original: ManagedModel, model: ManagedModel) {
  try {
    return JSON.stringify(managedOf(draftModel(original))) === JSON.stringify(model);
  } catch {
    return false;
  }
}

function omit<T>(record: Record<string, T>, key: string): Record<string, T> {
  const next = { ...record };
  delete next[key];
  return next;
}

/** A select laid out like LabelInput: same height, radius, ring and lifted label. */
function SelectField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="select-field">
      <span className="select-field-label">{label}</span>
      {children}
    </div>
  );
}

function CapabilityChip({
  icon: Icon,
  label,
  pressed,
  onPress,
  disabled,
}: {
  icon: LucideIcon;
  label: string;
  pressed: boolean;
  onPress: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onPress}
      className={cx(
        "inline-flex h-7 cursor-pointer items-center gap-1 rounded-full px-2.5 text-xs font-medium ring-1 transition-[background-color,color,transform] duration-150 active:scale-95 disabled:cursor-not-allowed disabled:opacity-50",
        pressed
          ? "bg-ink text-on-ink ring-ink"
          : "text-muted ring-line hover:bg-hover hover:text-fg",
      )}
    >
      <Icon className="size-3.5" aria-hidden="true" />
      {label}
    </button>
  );
}

function ModelRow({
  row,
  api,
  error,
  test,
  open,
  onOpen,
  onChange,
  onRemove,
  onTest,
  disabled,
}: {
  row: DraftModel;
  api: ModelApi;
  error?: string;
  test?: TestState;
  open: boolean;
  onOpen: (open: boolean) => void;
  onChange: (patch: Partial<DraftModel>) => void;
  onRemove: () => void;
  onTest: () => void;
  disabled: boolean;
}) {
  const chat = row.kind === "chat";
  return (
    <li
      className={cx(
        "rise-in rounded-xl bg-panel ring-1 transition-shadow",
        error ? "ring-danger" : "ring-line",
      )}
    >
      <div className="flex min-h-12 items-center gap-2 py-1.5 pr-1.5 pl-3">
        <Toggle
          size="sm"
          label={`启用 ${row.id}`}
          checked={row.enabled}
          disabled={disabled}
          onChange={(enabled) => onChange({ enabled })}
        />
        <button
          type="button"
          aria-expanded={open}
          onClick={() => onOpen(!open)}
          className="flex min-w-0 flex-1 cursor-pointer flex-col items-start rounded-md py-1 text-left"
        >
          <span className="w-full truncate text-sm font-medium" title={row.id}>
            {row.name || row.id}
          </span>
          <span className="w-full truncate font-mono text-xs text-muted">
            {[
              row.name && row.name !== row.id ? row.id : "",
              chat && row.contextWindow ? `上下文 ${tokens(Number(row.contextWindow))}` : "",
              row.original ? "" : "新添加",
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </button>
        <IconButton
          label={
            test?.status === "testing" ? "测试中" : chat ? "测试连接" : "测试生图（会生成一张图片）"
          }
          size="sm"
          disabled={disabled || test?.status === "testing"}
          onClick={onTest}
          className={cx(
            test?.status === "ok" && "text-accent",
            test?.status === "failed" && "text-danger",
          )}
        >
          {test?.status === "testing" ? (
            <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
          ) : test?.status === "ok" ? (
            <Check className="size-4" aria-hidden="true" />
          ) : test?.status === "failed" ? (
            <X className="size-4" aria-hidden="true" />
          ) : (
            <Activity className="size-4" aria-hidden="true" />
          )}
        </IconButton>
        <IconButton label={open ? "收起设置" : "展开设置"} size="sm" onClick={() => onOpen(!open)}>
          <ChevronDown
            className={cx("size-4 transition-transform", open && "rotate-180")}
            aria-hidden="true"
          />
        </IconButton>
        <IconButton label={`移除 ${row.id}`} size="sm" disabled={disabled} onClick={onRemove}>
          <X className="size-4" aria-hidden="true" />
        </IconButton>
      </div>
      <div className="flex flex-wrap items-center gap-1.5 px-3 pb-3 sm:pl-14">
        <CapabilityChip
          icon={MessageSquare}
          label="对话"
          pressed={chat}
          disabled={disabled}
          onPress={() => onChange({ kind: "chat" })}
        />
        <CapabilityChip
          icon={ImageIcon}
          label="生图"
          pressed={!chat}
          disabled={disabled || api === "anthropic-messages"}
          onPress={() => onChange({ kind: "image" })}
        />
        {chat && (
          <>
            <span className="mx-1 h-4 w-px bg-line" aria-hidden="true" />
            <CapabilityChip
              icon={Eye}
              label="视觉"
              pressed={row.acceptsImages}
              disabled={disabled}
              onPress={() => onChange({ acceptsImages: !row.acceptsImages })}
            />
            <CapabilityChip
              icon={Brain}
              label="推理"
              pressed={row.reasoning}
              disabled={disabled}
              onPress={() => onChange({ reasoning: !row.reasoning })}
            />
          </>
        )}
      </div>
      {(error || test?.status === "failed") && (
        <p role="alert" className="px-3 pb-2.5 text-xs leading-5 break-words text-danger">
          {error ?? (test?.status === "failed" ? test.message : "")}
        </p>
      )}
      <div
        className={cx(
          "grid transition-[grid-template-rows] duration-300 ease-[cubic-bezier(0.2,0,0,1)]",
          open ? "grid-rows-[1fr]" : "grid-rows-[0fr]",
        )}
      >
        <div className="overflow-hidden" inert={!open}>
          <fieldset
            disabled={disabled}
            className="grid gap-3 border-t border-line px-3 pt-3 pb-3.5 sm:grid-cols-2"
          >
            <LabelInput
              size="sm"
              label="显示名称"
              value={row.name}
              placeholder="留空则使用模型 ID"
              maxLength={120}
              onValue={(name) => onChange({ name })}
            />
            {chat ? (
              <>
                <LabelInput
                  size="sm"
                  mono
                  label="上下文窗口"
                  inputMode="numeric"
                  value={row.contextWindow}
                  placeholder="128000"
                  required
                  onValue={(contextWindow) => onChange({ contextWindow })}
                />
                <LabelInput
                  size="sm"
                  mono
                  label="最大输出"
                  inputMode="numeric"
                  value={row.maxTokens}
                  placeholder="8192"
                  required
                  hint="按供应商的输出上限填写。"
                  onValue={(maxTokens) => onChange({ maxTokens })}
                />
                <LabelInput
                  size="sm"
                  mono
                  label="默认输出"
                  inputMode="numeric"
                  value={row.output}
                  placeholder="留空"
                  hint="留空时每次使用 4096 或更低的模型上限。"
                  onValue={(output) => onChange({ output })}
                />
                <div className="sm:col-span-2">
                  <SelectField label="默认思考档位">
                    <GenieSelect
                      label="默认思考档位"
                      value={
                        row.reasoning && effortLevels.some((level) => level === row.thinking)
                          ? (row.thinking as ThinkingLevel)
                          : null
                      }
                      placeholder={row.reasoning ? "未指定" : "先开启「推理」"}
                      disabled={!row.reasoning || disabled}
                      onChange={(thinking) => onChange({ thinking })}
                      options={effortLevels.map((value) => ({
                        value,
                        label: thinkingLabels[value],
                      }))}
                    />
                  </SelectField>
                </div>
              </>
            ) : (
              <p className="self-center text-xs leading-5 text-muted">
                支持 OpenAI 兼容生图和 ModelScope 异步生图。测试会实际生成一张图片。
              </p>
            )}
          </fieldset>
        </div>
      </div>
    </li>
  );
}

function ProviderEditor({
  editing,
  onDone,
}: {
  editing: ModelConnection | null;
  onDone: (changed: boolean) => void;
}) {
  const [id, setId] = useState(editing?.id ?? "");
  const [api, setApi] = useState<ModelApi>(editing?.api ?? "openai-completions");
  const [baseUrl, setBaseUrl] = useState(editing?.baseUrl ?? "");
  const [apiKey, setApiKey] = useState("");
  const [clearKey, setClearKey] = useState(false);
  const [rows, setRows] = useState<DraftModel[]>(() => editing?.models.map(draftModel) ?? []);
  const [openRow, setOpenRow] = useState<string | null>(null);
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
  const [tests, setTests] = useState<Record<string, TestState>>({});
  const [manual, setManual] = useState("");
  const [catalog, setCatalog] = useState<DiscoveredModel[] | null>(null);
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [catalogQuery, setCatalogQuery] = useState("");
  const [busy, setBusy] = useState<"" | "discover" | "save">("");
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  const resetCatalog = () => {
    setCatalog(null);
    setCatalogOpen(false);
  };

  const address = () => {
    const key = clearKey ? null : apiKey.trim() || undefined;
    return { api, baseUrl: baseUrl.trim(), ...(key !== undefined && { apiKey: key }) };
  };

  const connectionId = () => {
    const value = editing?.id ?? id.trim();
    if (!/^[a-z][a-z0-9-]{0,47}$/.test(value))
      throw new Error("服务商标识用小写字母开头，只含小写字母、数字和连字符。");
    return value;
  };

  const patchRow = (key: string, patch: Partial<DraftModel>) => {
    setRows((current) => current.map((row) => (row.key === key ? { ...row, ...patch } : row)));
    setRowErrors((current) => omit(current, key));
    setTests((current) => omit(current, key));
    setError("");
  };

  const addRow = (row: DraftModel, reveal = false) => {
    if (rows.some((item) => item.id === row.id)) {
      toast("info", `${row.id} 已在列表中。`);
      return;
    }
    setRows((current) => [...current, row]);
    if (reveal || (row.kind === "chat" && (!row.contextWindow || !row.maxTokens))) {
      setOpenRow(row.key);
    }
    setError("");
  };

  const removeRow = (key: string) => {
    setRows((current) => current.filter((row) => row.key !== key));
    setRowErrors((current) => omit(current, key));
  };

  const discover = async () => {
    setError("");
    if (!baseUrl.trim()) {
      setError("先填写 Base URL。");
      return;
    }
    setBusy("discover");
    try {
      const { models } = await request<{ models: DiscoveredModel[] }>(
        ROOT + "/discover",
        sendJson("POST", { ...(editing ? { id: editing.id } : {}), ...address() }),
      );
      setCatalog(models);
      setCatalogQuery("");
      setCatalogOpen(models.length > 0);
      toast(
        "info",
        models.length
          ? `已获取 ${models.length} 个模型，勾选需要的即可。`
          : "服务没有返回模型目录，请手动添加模型 ID。",
      );
    } catch (failure) {
      setError(describeError(failure));
    } finally {
      setBusy("");
    }
  };

  const toggleFromCatalog = (model: DiscoveredModel) => {
    const existing = rows.find((row) => row.id === model.id);
    if (existing) removeRow(existing.key);
    else addRow(newModel(model.id, model, api));
  };

  const testRow = async (row: DraftModel) => {
    let input: ModelConnectionInput;
    let connection: string;
    try {
      connection = connectionId();
      input = { ...address(), model: managedOf(row) };
    } catch (failure) {
      setRowErrors((current) => ({ ...current, [row.key]: describeError(failure) }));
      setOpenRow(row.key);
      return;
    }
    setTests((current) => ({ ...current, [row.key]: { status: "testing" } }));
    try {
      await request(`${ROOT}/${connection}/test`, sendJson("POST", input));
      setTests((current) => ({ ...current, [row.key]: { status: "ok", passed: 1 } }));
      toast(
        "success",
        row.kind === "image" ? `${row.id} 已返回图片。` : `${row.id} 已收到流式回复。`,
      );
    } catch (failure) {
      setTests((current) => ({
        ...current,
        [row.key]: { status: "failed", message: describeError(failure) },
      }));
    }
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setError("");
    let connection: string;
    try {
      connection = connectionId();
      if (!baseUrl.trim()) throw new Error("请填写 Base URL。");
      if (rows.length === 0) throw new Error("至少添加一个模型。");
      if (api === "anthropic-messages" && rows.some((row) => row.kind === "image"))
        throw new Error("Anthropic Messages 不支持生图模型。");
      if (catalog) {
        const nonChat = rows.find(
          (row) =>
            row.kind === "chat" &&
            catalog.some((item) => item.id === row.id && isNonChatModel(item)),
        );
        if (nonChat) throw new Error(`${nonChat.id} 不输出文本，请切换为生图。`);
      }
    } catch (failure) {
      setError(describeError(failure));
      return;
    }
    const prepared: { row: DraftModel; model: ManagedModel }[] = [];
    const errors: Record<string, string> = {};
    for (const row of rows) {
      try {
        prepared.push({ row, model: managedOf(row) });
      } catch (failure) {
        errors[row.key] = describeError(failure);
      }
    }
    if (Object.keys(errors).length) {
      setRowErrors(errors);
      setOpenRow(Object.keys(errors)[0]!);
      setError("请先修正标红的模型。");
      return;
    }
    const addressChanged =
      !editing ||
      editing.api !== api ||
      editing.baseUrl !== baseUrl.trim() ||
      clearKey ||
      Boolean(apiKey.trim());
    const writes = prepared.filter(
      ({ row, model }) => !row.original || !unchanged(row.original, model),
    );
    if (addressChanged && writes.length === 0) writes.push(prepared[0]!);
    const kept = new Set(prepared.map(({ row }) => row.original?.id).filter(Boolean));
    const removals = (editing?.models ?? []).filter((model) => !kept.has(model.id));

    setBusy("save");
    let done = 0;
    try {
      // The first write carries the address and key; later writes reuse what it saved.
      for (const [index, { row, model }] of writes.entries()) {
        const body: ModelConnectionInput = {
          ...(index === 0 ? address() : { api, baseUrl: baseUrl.trim() }),
          model,
          ...(row.original ? { previousModelId: row.original.id } : {}),
        };
        try {
          await request(`${ROOT}/${connection}`, sendJson("PUT", body));
        } catch (failure) {
          setRowErrors({ [row.key]: describeError(failure) });
          setOpenRow(row.key);
          throw failure;
        }
        done++;
        setSaved(true);
      }
      for (const model of removals) {
        await request(`${ROOT}/${connection}/models`, sendJson("DELETE", { modelId: model.id }));
        done++;
        setSaved(true);
      }
      toast("success", editing ? "服务商已更新。" : "服务商已添加。");
      onDone(true);
    } catch (failure) {
      setError(
        (done ? `已保存 ${done} 项，其余未保存：` : "") +
          describeError(failure) +
          (done ? " 返回列表可查看已保存的状态。" : ""),
      );
    } finally {
      setBusy("");
    }
  };

  const selected = new Set(rows.map((row) => row.id));
  const filteredCatalog = (catalog ?? []).filter((model) =>
    [model.id, model.name].some((value) =>
      value?.toLowerCase().includes(catalogQuery.trim().toLowerCase()),
    ),
  );
  const removing = (editing?.models ?? []).filter(
    (model) => !rows.some((row) => row.original?.id === model.id),
  ).length;
  const locked = busy !== "";

  return (
    <form onSubmit={(event) => void save(event)} className="flex min-h-full flex-col gap-5">
      <div className="flex items-center gap-2">
        <IconButton label="返回服务商列表" onClick={() => onDone(saved)}>
          <ArrowLeft className="size-[18px]" aria-hidden="true" />
        </IconButton>
        {editing && <ProviderMark id={editing.id} size="sm" />}
        <div className="min-w-0">
          <h3 className="truncate text-xl font-semibold">
            {editing ? `编辑 ${editing.id}` : "添加服务商"}
          </h3>
        </div>
      </div>

      <fieldset disabled={locked} className="grid min-w-0 gap-4 md:grid-cols-2">
        <legend className="mb-3 text-[15px] font-semibold">连接配置</legend>
        <LabelInput
          label="服务商标识"
          mono
          value={editing?.id ?? id}
          disabled={Boolean(editing)}
          placeholder="例如 modelscope"
          hint={editing ? "标识保存后不能修改。" : "用作模型前缀，小写字母开头。"}
          required
          onValue={(value) => {
            setId(value);
            setError("");
          }}
        />
        <SelectField label="接口协议">
          <GenieSelect
            label="接口协议"
            value={api}
            disabled={locked}
            onChange={(value) => {
              setApi(value);
              resetCatalog();
              if (value === "anthropic-messages")
                setRows((current) => current.map((row) => ({ ...row, kind: "chat" as const })));
            }}
            options={(Object.keys(PROTOCOLS) as ModelApi[]).map((value) => ({
              value,
              label: PROTOCOLS[value].title,
            }))}
          />
        </SelectField>
        <LabelInput
          className="md:col-span-2"
          label="接口地址 · Base URL"
          mono
          value={baseUrl}
          placeholder={PROTOCOLS[api].example}
          required
          onValue={(value) => {
            setBaseUrl(value);
            resetCatalog();
          }}
        />
        <div className="flex flex-col gap-2 md:col-span-2">
          <LabelInput
            label="密钥 · API Key"
            secret
            mono
            autoComplete="off"
            value={apiKey}
            disabled={clearKey}
            placeholder={editing?.hasKey ? "输入新密钥以替换" : "sk-…"}
            hint={
              editing?.hasKey
                ? "留空将沿用已保存的密钥。"
                : "密钥加密后保存在服务端，不会再返回到页面。"
            }
            onValue={(value) => {
              setApiKey(value);
              resetCatalog();
            }}
          />
          {editing?.hasKey && (
            <label className="inline-flex w-fit cursor-pointer items-center gap-2.5 text-[13px] text-muted">
              <Toggle
                size="sm"
                label="清除已保存的密钥"
                checked={clearKey}
                onChange={(value) => {
                  setClearKey(value);
                  resetCatalog();
                }}
              />
              清除已保存的密钥（免 Key 网关）
            </label>
          )}
        </div>
      </fieldset>

      <section className="flex flex-col gap-3 border-t border-line pt-5">
        <div className="flex items-center gap-2">
          <h4 className="text-[15px] font-semibold">模型列表</h4>
          <span className="rounded-full bg-accent-soft px-2 py-0.5 text-xs font-medium">
            已选 {rows.length}
          </span>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Seek
            keepOpen
            className="flex-1 max-[430px]:basis-full"
            label="手动添加模型 ID"
            icon={<Plus aria-hidden="true" />}
            align="end"
            width={800}
            value={manual}
            onValue={setManual}
            placeholder="手动输入模型 ID"
            submitLabel="添加"
            disabled={locked}
            onSubmit={(value) => {
              addRow(
                newModel(
                  value,
                  catalog?.find((item) => item.id === value),
                  api,
                ),
              );
              setManual("");
            }}
          />
          <button
            type="button"
            className={ghostButton}
            disabled={locked}
            onClick={() => (catalog?.length ? setCatalogOpen((v) => !v) : void discover())}
          >
            {busy === "discover" ? (
              <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
            ) : (
              <RefreshCw className="size-4" aria-hidden="true" />
            )}
            {catalog?.length ? (catalogOpen ? "收起模型列表" : "打开模型列表") : "获取模型列表"}
          </button>
        </div>
        <div
          className={cx(
            "grid transition-[grid-template-rows,opacity] duration-300 ease-[cubic-bezier(0.2,0,0,1)]",
            catalogOpen ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
          )}
        >
          <div className="overflow-hidden" inert={!catalogOpen}>
            <div className="rounded-2xl bg-sidebar p-2 ring-1 ring-line">
              <div className="flex items-center gap-2 px-1 pb-2">
                <Search className="ml-1.5 size-4 shrink-0 text-faint" aria-hidden="true" />
                <input
                  value={catalogQuery}
                  onChange={(event) => setCatalogQuery(event.target.value)}
                  placeholder={`在 ${catalog?.length ?? 0} 个模型中筛选`}
                  aria-label="筛选模型列表"
                  className="h-9 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-faint"
                />
              </div>
              <ul className="max-h-64 overflow-y-auto" aria-label="可添加的模型">
                {filteredCatalog.map((model) => {
                  const unusable =
                    isNonChatModel(model) &&
                    (!model.outputModalities?.includes("image") || api === "anthropic-messages");
                  const checked = selected.has(model.id);
                  return (
                    <li key={model.id}>
                      <label
                        className={cx(
                          "flex min-h-10 items-center gap-3 rounded-lg px-2.5 py-1.5 text-sm",
                          unusable
                            ? "cursor-not-allowed text-faint"
                            : "cursor-pointer hover:bg-hover",
                        )}
                      >
                        <input
                          type="checkbox"
                          className="pick-box"
                          checked={checked}
                          disabled={unusable || locked}
                          onChange={() => toggleFromCatalog(model)}
                        />
                        <span
                          className="min-w-0 flex-1 truncate font-mono text-[13px]"
                          title={model.id}
                        >
                          {model.id}
                        </span>
                        {model.inputModalities?.includes("image") && !isNonChatModel(model) && (
                          <span className="shrink-0 text-xs text-muted">视觉</span>
                        )}
                        {isNonChatModel(model) && (
                          <span className="shrink-0 text-xs text-muted">
                            {model.outputModalities?.includes("image") ? "仅生图" : "非对话"}
                          </span>
                        )}
                        {model.contextWindow && (
                          <span className="w-12 shrink-0 text-right font-mono text-xs text-muted">
                            {tokens(model.contextWindow)}
                          </span>
                        )}
                      </label>
                    </li>
                  );
                })}
                {filteredCatalog.length === 0 && (
                  <li className="px-3 py-3 text-sm text-muted">
                    无匹配项，可用上方输入框手动添加。
                  </li>
                )}
              </ul>
            </div>
          </div>
        </div>

        {rows.length === 0 ? (
          <p className="rounded-2xl border border-dashed border-line px-4 py-6 text-center text-sm leading-6 text-muted">
            还没有模型。获取模型列表后勾选，或手动输入模型 ID。
          </p>
        ) : (
          <ul className="flex flex-col gap-2">
            {rows.map((row) => (
              <ModelRow
                key={row.key}
                row={row}
                api={api}
                error={rowErrors[row.key]}
                test={tests[row.key]}
                open={openRow === row.key}
                onOpen={(open) => setOpenRow(open ? row.key : null)}
                onChange={(patch) => patchRow(row.key, patch)}
                onRemove={() => removeRow(row.key)}
                onTest={() => void testRow(row)}
                disabled={locked}
              />
            ))}
          </ul>
        )}
      </section>

      {error && (
        <p
          role="alert"
          className="rounded-xl bg-danger-soft px-3.5 py-2.5 text-sm leading-5 text-danger"
        >
          {error}
        </p>
      )}
      <div className="sticky -bottom-4 z-10 -mx-4 mt-auto -mb-4 flex flex-wrap items-center gap-2 border-t border-line bg-panel/95 px-4 py-3 backdrop-blur sm:-bottom-6 sm:-mx-6 sm:-mb-6 sm:px-6">
        {removing > 0 && (
          <span className="text-xs text-danger">保存时将移除 {removing} 个模型</span>
        )}
        <span className="flex-1" />
        <button type="button" className={ghostButton} onClick={() => onDone(saved)}>
          取消
        </button>
        <button type="submit" className={primaryButton} disabled={locked}>
          {busy === "save" && <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />}
          保存
        </button>
      </div>
    </form>
  );
}

/* ---------- Panel ---------- */

export function ModelsPanel({ onChange }: { onChange: () => void }) {
  const [connections, setConnections] = useState<ModelConnection[] | null>(null);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<{ connection: ModelConnection | null }>();
  const [category, setCategory] = useState<Category>("all");
  const [query, setQuery] = useState("");
  const [tests, setTests] = useState<Record<string, TestState>>({});
  const [toggling, setToggling] = useState<string | null>(null);

  const load = () => {
    setError("");
    request<{ connections: ModelConnection[] }>(ROOT)
      .then(({ connections }) => setConnections(connections))
      .catch((failure: unknown) => setError(describeError(failure)));
  };
  useEffect(load, []);

  const replace = (updated: ModelConnection) =>
    setConnections(
      (current) => current?.map((item) => (item.id === updated.id ? updated : item)) ?? null,
    );

  const toggle = async (connection: ModelConnection, enabled: boolean) => {
    setToggling(connection.id);
    try {
      replace(
        await request<ModelConnection>(`${ROOT}/${connection.id}`, sendJson("PATCH", { enabled })),
      );
      onChange();
      toast("success", enabled ? `${connection.id} 已启用` : `${connection.id} 已暂停`);
    } catch (failure) {
      toast("error", describeError(failure));
    } finally {
      setToggling(null);
    }
  };

  const test = async (connection: ModelConnection) => {
    const chats = connection.models.filter(isChat);
    setTests((current) => ({ ...current, [connection.id]: { status: "testing" } }));
    for (const model of chats) {
      try {
        await request(
          `${ROOT}/${connection.id}/test`,
          sendJson("POST", testInput(connection, model)),
        );
      } catch (failure) {
        setTests((current) => ({
          ...current,
          [connection.id]: { status: "failed", message: `${model.id}：${describeError(failure)}` },
        }));
        return;
      }
    }
    setTests((current) => ({
      ...current,
      [connection.id]: { status: "ok", passed: chats.length },
    }));
  };

  const remove = async (connection: ModelConnection) => {
    try {
      await request(`${ROOT}/${connection.id}`, sendJson("DELETE"));
      setConnections((current) => current?.filter((item) => item.id !== connection.id) ?? null);
      onChange();
      toast("success", `${connection.id} 已删除`);
    } catch (failure) {
      toast("error", describeError(failure));
    }
  };

  const counts = useMemo(() => {
    const all = (connections ?? []).flatMap((connection) => connection.models);
    return Object.fromEntries(
      CATEGORIES.map(({ id }) => [id, all.filter((model) => inCategory(model, id)).length]),
    ) as Record<Category, number>;
  }, [connections]);

  if (editing) {
    return (
      <ProviderEditor
        key={editing.connection?.id ?? "new"}
        editing={editing.connection}
        onDone={(changed) => {
          setEditing(undefined);
          if (changed) {
            load();
            onChange();
          }
        }}
      />
    );
  }

  const needle = query.trim().toLowerCase();
  const visible = (connections ?? []).flatMap((connection) => {
    const match = [connection.id, connection.baseUrl].some((value) =>
      value.toLowerCase().includes(needle),
    );
    const shown = connection.models.filter(
      (model) =>
        inCategory(model, category) &&
        (match || [model.id, model.name].some((value) => value?.toLowerCase().includes(needle))),
    );
    return shown.length ? [{ connection, shown }] : [];
  });

  return (
    <section className="flex min-w-0 flex-col gap-5">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <h3 className="text-xl font-semibold">模型服务</h3>
          {connections && (
            <p className="mt-1 text-[13px] text-muted">
              {connections.length} 个服务商 · {counts.all} 个模型
            </p>
          )}
        </div>
        <Seek
          keepOpen
          className="order-last w-full lg:order-none lg:w-56"
          label="搜索服务商或模型"
          icon={<Search aria-hidden="true" />}
          width={800}
          value={query}
          onValue={setQuery}
          placeholder="搜索服务商或模型"
        />
        <button
          type="button"
          className={primaryButton}
          onClick={() => setEditing({ connection: null })}
          disabled={connections === null}
        >
          <Plus className="size-4" aria-hidden="true" />
          添加服务商
        </button>
      </div>

      <div role="tablist" aria-label="模型类别" className="category-tabs">
        {CATEGORIES.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={category === id}
            onClick={() => setCategory(id)}
            className="category-tab"
          >
            {Icon && <Icon className="size-3.5" aria-hidden="true" />}
            {label}
            <span className="category-count">{counts[id]}</span>
          </button>
        ))}
      </div>

      {error && (
        <p
          role="alert"
          className="flex flex-wrap items-center gap-3 rounded-xl bg-danger-soft px-3.5 py-2.5 text-sm leading-5 text-danger"
        >
          {error}
          <button type="button" className={ghostButton} onClick={load}>
            重试
          </button>
        </p>
      )}
      {!connections && !error && (
        <div className="grid gap-4" aria-label="正在读取模型">
          {[0, 1].map((item) => (
            <div key={item} className="h-56 animate-pulse rounded-2xl bg-hover" />
          ))}
        </div>
      )}
      {connections?.length === 0 && (
        <button
          type="button"
          onClick={() => setEditing({ connection: null })}
          className="flex cursor-pointer flex-col items-center gap-2 rounded-2xl border border-dashed border-line px-6 py-10 text-center transition-colors hover:bg-hover"
        >
          <span className="grid size-11 place-items-center rounded-2xl bg-accent-soft text-accent">
            <Plus className="size-5" aria-hidden="true" />
          </span>
          <span className="text-sm font-medium">添加第一个服务商</span>
          <span className="text-xs text-muted">
            填写地址和密钥，然后从模型列表中勾选需要的模型。
          </span>
        </button>
      )}
      {connections && connections.length > 0 && visible.length === 0 && (
        <p className="rounded-2xl border border-dashed border-line px-4 py-8 text-center text-sm text-muted">
          {needle ? "没有匹配的服务商或模型。" : "这个类别下还没有模型。"}
        </p>
      )}
      <div className="grid gap-4">
        {visible.map(({ connection, shown }) => (
          <ProviderCard
            key={connection.id}
            connection={connection}
            shown={shown}
            test={tests[connection.id]}
            busy={toggling === connection.id}
            onToggle={(enabled) => void toggle(connection, enabled)}
            onTest={() => void test(connection)}
            onEdit={() => setEditing({ connection })}
            onRemove={() => remove(connection)}
          />
        ))}
      </div>
    </section>
  );
}
