import type {
  DiscoveredModel,
  ManagedModel,
  ModelApi,
  ModelConnection,
  ModelConnectionInput,
  ThinkingLevel,
  SkillId,
  SkillSummary,
} from "@cocraft/protocol";
import { Autocomplete } from "@base-ui/react/autocomplete";
import { Dialog } from "@base-ui/react/dialog";
import {
  ArrowLeft,
  Blocks,
  ChevronDown,
  ChevronRight,
  KeyRound,
  LoaderCircle,
  Plug,
  Plus,
  Sparkles,
  X,
} from "lucide-react";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { describeError, effortLevels, request, sendJson, thinkingLabels } from "../api.ts";
import { cx, toast, Toasts } from "../ui.tsx";
import type { SettingsTab } from "./Header.tsx";
import { GenieSelect } from "./leibox/GenieSelect.tsx";

const PROTOCOLS: Record<ModelApi, { title: string; example: string }> = {
  "openai-completions": { title: "OpenAI Chat Completions", example: "https://api.openai.com/v1" },
  "openai-responses": { title: "OpenAI Responses", example: "https://api.openai.com/v1" },
  "anthropic-messages": { title: "Anthropic Messages", example: "https://api.anthropic.com" },
};
function isNonChatModel(model: DiscoveredModel) {
  return Boolean(model.outputModalities?.length && !model.outputModalities.includes("text"));
}

const field =
  "h-9 w-full rounded-lg bg-bg px-3 text-[13px] text-fg ring-1 ring-line outline-none transition-shadow placeholder:text-faint focus:ring-2 focus:ring-accent disabled:opacity-60";
const ghostButton =
  "inline-flex h-9 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-3 text-[13px] font-medium text-fg ring-1 ring-line transition-[background-color,transform] duration-150 hover:bg-hover active:scale-[0.97] disabled:pointer-events-none disabled:opacity-50";
const primaryButton =
  "inline-flex h-9 cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-ink px-4 text-[13px] font-medium text-on-ink transition-[opacity,transform] duration-150 hover:opacity-90 active:scale-[0.97] disabled:pointer-events-none disabled:opacity-50";

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="flex min-w-0 flex-col gap-1.5">
      <span className="text-[13px] font-medium text-muted">{label}</span>
      {children}
      {hint && <span className="text-xs leading-5 text-faint">{hint}</span>}
    </label>
  );
}

/* ---------- Models ---------- */

type Draft = {
  id: string;
  api: ModelApi;
  baseUrl: string;
  apiKey: string;
  clearKey: boolean;
  modelId: string;
  kind: "chat" | "image";
  modelName: string;
  enabled: boolean;
  contextWindow: string;
  maxTokens: string;
  reasoning: boolean;
  acceptsImages: boolean;
  thinking: ThinkingLevel | "";
  output: string;
};

const EMPTY: Draft = {
  id: "",
  api: "openai-completions",
  baseUrl: "",
  apiKey: "",
  clearKey: false,
  modelId: "",
  kind: "chat",
  modelName: "",
  enabled: true,
  contextWindow: "",
  maxTokens: "",
  reasoning: false,
  acceptsImages: false,
  thinking: "",
  output: "",
};

function draftOf(connection: ModelConnection | null, model?: ManagedModel): Draft {
  return {
    ...EMPTY,
    ...(connection ? { id: connection.id, api: connection.api, baseUrl: connection.baseUrl } : {}),
    ...(model
      ? {
          modelId: model.id,
          kind: model.kind ?? "chat",
          modelName: model.name ?? "",
          enabled: model.enabled !== false,
        }
      : {}),
    ...(model && model.kind !== "image"
      ? {
          contextWindow: String(model.contextWindow),
          maxTokens: String(model.maxTokens),
          reasoning: model.reasoning,
          acceptsImages: model.input?.includes("image") ?? false,
          thinking: model.defaults.thinkingLevel ?? "",
          output: model.defaults.maxTokens ? String(model.defaults.maxTokens) : "",
        }
      : {}),
  };
}

function ConnectionForm({
  editing,
  model,
  onDone,
}: {
  editing: ModelConnection | null;
  model?: ManagedModel;
  onDone: (changed: boolean) => void;
}) {
  const [draft, setDraft] = useState<Draft>(() => draftOf(editing, model));
  const [catalog, setCatalog] = useState<DiscoveredModel[]>([]);
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [catalogQuery, setCatalogQuery] = useState("");
  const [busy, setBusy] = useState<"" | "discover" | "test" | "save" | "remove">("");
  const [error, setError] = useState("");
  const [confirmRemove, setConfirmRemove] = useState(false);

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    setDraft((current) => ({
      ...current,
      [key]: value,
      ...(key === "api" && value === "anthropic-messages" ? { kind: "chat" as const } : {}),
    }));
    if (key === "api" || key === "baseUrl" || key === "apiKey" || key === "clearKey") {
      setCatalog([]);
      setCatalogOpen(false);
    }
    setError("");
  };

  const address = () => {
    const apiKey = draft.clearKey ? null : draft.apiKey.trim() || undefined;
    return {
      api: draft.api,
      baseUrl: draft.baseUrl.trim(),
      ...(apiKey !== undefined && { apiKey }),
    };
  };

  const input = (): ModelConnectionInput => {
    const contextWindow = Number(draft.contextWindow);
    const maxTokens = Number(draft.maxTokens);
    const modelId = draft.modelId.trim();
    if (!modelId) throw new Error("请填写模型 ID。");
    if (editing?.models.some((item) => item.id === modelId && item.id !== model?.id)) {
      throw new Error("该连接已添加此模型。");
    }
    const shared = {
      id: modelId,
      ...(draft.modelName.trim() ? { name: draft.modelName.trim() } : {}),
      enabled: draft.enabled,
    };
    const connection = { ...address(), ...(model ? { previousModelId: model.id } : {}) };
    if (draft.kind === "image") {
      return { ...connection, model: { ...shared, kind: "image" } };
    }
    if (catalog.some((item) => item.id === modelId && isNonChatModel(item))) {
      throw new Error("该模型不输出文本，可切换到生图类型。");
    }
    if (!Number.isInteger(contextWindow) || contextWindow < 1)
      throw new Error("上下文窗口需要是正整数。");
    if (!Number.isInteger(maxTokens) || maxTokens < 1) throw new Error("最大输出需要是正整数。");
    const output = draft.output ? Number(draft.output) : undefined;
    if (output !== undefined && (!Number.isInteger(output) || output < 1 || output > maxTokens))
      throw new Error("默认输出需要是不超过最大输出的正整数。");
    return {
      ...connection,
      model: {
        ...shared,
        kind: "chat",
        contextWindow,
        maxTokens,
        reasoning: draft.reasoning,
        ...(draft.acceptsImages ? { input: ["text", "image"] as const } : {}),
        defaults: {
          ...(draft.reasoning && draft.thinking ? { thinkingLevel: draft.thinking } : {}),
          ...(output ? { maxTokens: output } : {}),
        },
      },
    };
  };

  const connectionId = () => {
    const id = editing?.id ?? draft.id.trim();
    if (!/^[a-z][a-z0-9-]{0,47}$/.test(id))
      throw new Error("连接 ID 用小写字母开头，只含小写字母、数字和连字符。");
    return id;
  };

  const run = async (kind: typeof busy, action: () => Promise<void>) => {
    setBusy(kind);
    setError("");
    try {
      await action();
    } catch (failure) {
      setError(describeError(failure));
    } finally {
      setBusy("");
    }
  };

  const discover = () =>
    run("discover", async () => {
      if (!draft.baseUrl.trim()) throw new Error("先填写 Base URL。");
      const { models } = await request<{ models: DiscoveredModel[] }>(
        "/admin/model-connections/discover",
        sendJson("POST", { ...(editing ? { id: editing.id } : {}), ...address() }),
      );
      setCatalog(models);
      setCatalogQuery("");
      setCatalogOpen(models.length > 0);
      toast(
        "info",
        models.length
          ? "已获取 " + models.length + " 个模型"
          : "服务没有返回模型目录，请手动填写模型 ID。",
      );
    });

  const pick = (id: string) => {
    const found = catalog.find((model) => model.id === id);
    setError("");
    setDraft((current) => ({
      ...current,
      modelId: id,
      modelName: current.modelName || found?.name?.slice(0, 120) || "",
      kind:
        found?.outputModalities?.includes("image") &&
        isNonChatModel(found) &&
        current.api !== "anthropic-messages"
          ? "image"
          : current.kind,
      ...(found?.inputModalities?.length
        ? { acceptsImages: found.inputModalities.includes("image") }
        : {}),
      ...(found?.contextWindow ? { contextWindow: String(found.contextWindow) } : {}),
      ...(found?.maxTokens ? { maxTokens: String(found.maxTokens) } : {}),
    }));
  };

  const test = () =>
    run("test", async () => {
      await request(`/admin/model-connections/${connectionId()}/test`, sendJson("POST", input()));
      toast(
        "success",
        draft.kind === "image" ? "连接正常，已返回图片。" : "连接正常，已收到流式回复。",
      );
    });

  const save = (event: FormEvent) => {
    event.preventDefault();
    void run("save", async () => {
      await request(`/admin/model-connections/${connectionId()}`, sendJson("PUT", input()));
      toast("success", draft.kind === "image" ? "生图模型已保存。" : "对话模型已保存。");
      onDone(true);
    });
  };

  const remove = () =>
    run("remove", async () => {
      if (!model || !editing) return;
      await request(
        "/admin/model-connections/" + editing.id + "/models",
        sendJson("DELETE", { modelId: model.id }),
      );
      toast("success", "模型已删除。");
      onDone(true);
    });

  return (
    <form onSubmit={save} className="model-form flex flex-col gap-4">
      <button
        type="button"
        onClick={() => onDone(false)}
        className="-ml-2 inline-flex h-9 w-fit cursor-pointer items-center gap-1.5 rounded-full px-2.5 text-sm text-muted transition-colors hover:bg-hover hover:text-fg"
      >
        <ArrowLeft className="size-4" aria-hidden="true" />
        返回模型列表
      </button>
      <fieldset disabled={busy !== ""} className="grid min-w-0 gap-3 sm:grid-cols-2">
        {editing && (!model || editing.models.length > 1) && (
          <p className="text-xs text-muted sm:col-span-2">
            此连接的协议、地址和密钥由组内模型共用。
          </p>
        )}
        <Field label="连接 ID" hint="用作模型前缀，保存后不能修改。">
          <input
            className={field}
            value={editing?.id ?? draft.id}
            disabled={Boolean(editing)}
            placeholder="例如 deepseek"
            onChange={(event) => set("id", event.target.value)}
            required
          />
        </Field>
        <div className="flex min-w-0 flex-col gap-1.5">
          <span className="text-[13px] font-medium text-muted">接口协议</span>
          <GenieSelect
            label="接口协议"
            value={draft.api}
            onChange={(value) => set("api", value)}
            disabled={busy !== ""}
            options={(Object.keys(PROTOCOLS) as ModelApi[]).map((value) => ({
              value,
              label: PROTOCOLS[value].title,
            }))}
          />
        </div>
        <div className="sm:col-span-2">
          <Field label="Base URL">
            <input
              className={field}
              value={draft.baseUrl}
              placeholder={PROTOCOLS[draft.api].example}
              onChange={(event) => set("baseUrl", event.target.value)}
              required
            />
          </Field>
        </div>
        <div className="sm:col-span-2">
          <Field
            label="API Key"
            hint={
              editing?.hasKey
                ? "已保存密钥。留空表示继续使用原密钥。"
                : "密钥加密后保存在服务端，不会再返回到页面。"
            }
          >
            <div className="relative">
              <KeyRound
                className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-faint"
                aria-hidden="true"
              />
              <input
                className={cx(field, "pl-10")}
                type="password"
                autoComplete="off"
                value={draft.apiKey}
                disabled={draft.clearKey}
                placeholder={editing?.hasKey ? "••••••••（不修改）" : "sk-…"}
                onChange={(event) => set("apiKey", event.target.value)}
              />
            </div>
          </Field>
          {editing?.hasKey && (
            <label className="mt-2 inline-flex cursor-pointer items-center gap-2 text-sm text-muted">
              <input
                type="checkbox"
                checked={draft.clearKey}
                onChange={(event) => set("clearKey", event.target.checked)}
                className="size-4 accent-[var(--accent)]"
              />
              清除已保存的密钥（免 Key 网关）
            </label>
          )}
        </div>
        <div className="sm:col-span-2">
          <Autocomplete.Root
            value={draft.modelId}
            items={catalog}
            filteredItems={catalog.filter((model) =>
              [model.id, model.name].some((value) =>
                value?.toLowerCase().includes(catalogQuery.toLowerCase()),
              ),
            )}
            open={catalogOpen}
            openOnInputClick={catalog.length > 0}
            onOpenChange={(open) => setCatalogOpen(open && catalog.length > 0)}
            itemToStringValue={(model) => model.id}
            disabled={busy !== ""}
            onValueChange={(value, details) => {
              if (details.reason === "item-press") {
                pick(value);
                return;
              }
              set("modelId", value);
              setCatalogQuery(value);
            }}
          >
            <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-end gap-2">
              <div className="flex min-w-0 flex-col gap-1.5">
                <label htmlFor="connection-model-id" className="text-[13px] font-medium text-muted">
                  模型 ID
                </label>
                <Autocomplete.InputGroup className="relative">
                  <Autocomplete.Input
                    id="connection-model-id"
                    className={cx(field, catalog.length > 0 && "pr-11")}
                    placeholder="输入模型 ID 或获取目录"
                    required
                  />
                  {catalog.length > 0 && (
                    <Autocomplete.Trigger
                      aria-label="打开模型目录"
                      className="absolute inset-y-0 right-0 grid w-10 place-items-center rounded-r-xl text-muted hover:text-fg"
                      onClick={() => setCatalogQuery("")}
                    >
                      <ChevronDown className="size-4" aria-hidden="true" />
                    </Autocomplete.Trigger>
                  )}
                </Autocomplete.InputGroup>
              </div>
              <button
                type="button"
                className={cx(ghostButton, "mb-0.5 shrink-0")}
                onClick={() => void discover()}
              >
                {busy === "discover" && (
                  <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
                )}
                获取目录
              </button>
            </div>
            <Autocomplete.Portal>
              <Autocomplete.Positioner
                sideOffset={4}
                collisionPadding={12}
                align="start"
                className="genie-field-positioner"
              >
                <Autocomplete.Popup className="genie-popup genie-options">
                  <Autocomplete.Empty className="px-3 py-2.5 text-sm text-muted empty:hidden">
                    无匹配项，可直接输入模型 ID。
                  </Autocomplete.Empty>
                  <Autocomplete.List className="genie-options-list empty:hidden">
                    {(model: DiscoveredModel) => (
                      <Autocomplete.Item
                        key={model.id}
                        value={model}
                        disabled={
                          isNonChatModel(model) &&
                          (!model.outputModalities?.includes("image") ||
                            draft.api === "anthropic-messages")
                        }
                        onClick={() => pick(model.id)}
                        className="flex min-h-10 cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-sm data-[highlighted]:bg-hover data-[disabled]:cursor-not-allowed data-[disabled]:text-muted"
                      >
                        <span className="min-w-0 break-all">{model.id}</span>
                        {isNonChatModel(model) ? (
                          <span className="shrink-0 text-xs text-muted">
                            {model.outputModalities?.includes("image") ? "仅生图" : "非对话"}
                          </span>
                        ) : model.name && model.name !== model.id ? (
                          <span className="hidden max-w-40 truncate text-xs text-muted sm:block">
                            {model.name}
                          </span>
                        ) : null}
                      </Autocomplete.Item>
                    )}
                  </Autocomplete.List>
                </Autocomplete.Popup>
              </Autocomplete.Positioner>
            </Autocomplete.Portal>
          </Autocomplete.Root>
        </div>
        <div>
          <Field label="显示名称">
            <input
              className={field}
              value={draft.modelName}
              placeholder="留空则使用模型 ID"
              maxLength={120}
              onChange={(event) => set("modelName", event.target.value)}
            />
          </Field>
        </div>
        <div className="flex min-w-0 flex-col gap-1.5">
          <span className="text-[13px] font-medium text-muted">模型类型</span>
          <GenieSelect<"chat" | "image">
            label="模型类型"
            value={draft.kind}
            disabled={busy !== "" || draft.api === "anthropic-messages"}
            onChange={(value) => set("kind", value)}
            options={[
              { value: "chat", label: "对话" },
              { value: "image", label: "生图" },
            ]}
          />
        </div>
        {draft.kind === "image" ? (
          <p className="text-xs leading-5 text-muted sm:col-span-2">
            支持 OpenAI 兼容生图和 ModelScope 异步生图。测试会生成一张图片。
          </p>
        ) : (
          <>
            <Field label="上下文窗口（token）">
              <input
                className={field}
                inputMode="numeric"
                value={draft.contextWindow}
                placeholder="128000"
                onChange={(event) => set("contextWindow", event.target.value)}
                required
              />
            </Field>
            <Field label="最大输出（token）" hint="按供应商的输出上限填写。">
              <input
                className={field}
                inputMode="numeric"
                value={draft.maxTokens}
                placeholder="8192"
                onChange={(event) => set("maxTokens", event.target.value)}
                required
              />
            </Field>
            <Field label="默认输出（token）" hint="留空时每次使用 4096 或更低的模型上限。">
              <input
                className={field}
                inputMode="numeric"
                value={draft.output}
                placeholder="留空"
                onChange={(event) => set("output", event.target.value)}
              />
            </Field>
            <div className="flex min-w-0 flex-col gap-1.5">
              <span className="text-[13px] font-medium text-muted">默认思考档位</span>
              <GenieSelect
                label="默认思考档位"
                value={
                  draft.reasoning && effortLevels.some((level) => level === draft.thinking)
                    ? (draft.thinking as ThinkingLevel)
                    : null
                }
                placeholder={draft.reasoning ? "未指定" : "未开启思考"}
                disabled={!draft.reasoning || busy !== ""}
                onChange={(value) => set("thinking", value)}
                options={effortLevels.map((value) => ({ value, label: thinkingLabels[value] }))}
              />
            </div>
            <label className="inline-flex cursor-pointer items-center gap-2.5 text-sm text-fg sm:col-span-2">
              <input
                type="checkbox"
                checked={draft.reasoning}
                onChange={(event) => set("reasoning", event.target.checked)}
                className="size-4 accent-[var(--accent)]"
              />
              模型支持思考
            </label>
            <label className="inline-flex cursor-pointer items-center gap-2.5 text-sm text-fg sm:col-span-2">
              <input
                type="checkbox"
                checked={draft.acceptsImages}
                onChange={(event) => set("acceptsImages", event.target.checked)}
                className="size-4 accent-[var(--accent)]"
              />
              模型支持图片输入
            </label>
          </>
        )}
      </fieldset>
      {error && (
        <p
          role="alert"
          className="rounded-xl bg-danger-soft px-3.5 py-2.5 text-sm leading-5 text-danger"
        >
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2 border-t border-line pt-4">
        {model &&
          (confirmRemove ? (
            <span className="flex items-center gap-2 text-sm text-danger">
              确认删除这个模型？
              <button type="button" className={ghostButton} onClick={() => setConfirmRemove(false)}>
                取消
              </button>
              <button
                type="button"
                className={cx(ghostButton, "text-danger")}
                onClick={() => void remove()}
                disabled={busy !== ""}
              >
                删除
              </button>
            </span>
          ) : (
            <button
              type="button"
              className={cx(ghostButton, "text-danger")}
              onClick={() => setConfirmRemove(true)}
            >
              删除模型
            </button>
          ))}
        <span className="flex-1" />
        <button
          type="button"
          className={ghostButton}
          onClick={() => void test()}
          disabled={busy !== ""}
        >
          {busy === "test" && <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />}
          测试连接
        </button>
        <button type="submit" className={primaryButton} disabled={busy !== ""}>
          {busy === "save" && <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />}
          保存
        </button>
      </div>
    </form>
  );
}

function ModelsPanel({ onChange }: { onChange: () => void }) {
  const [connections, setConnections] = useState<ModelConnection[] | null>(null);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<{
    connection: ModelConnection | null;
    model?: ManagedModel;
  }>();
  const [toggling, setToggling] = useState(false);

  const load = () => {
    setError("");
    setConnections(null);
    request<{ connections: ModelConnection[] }>("/admin/model-connections")
      .then(({ connections }) => setConnections(connections))
      .catch((failure: unknown) => setError(describeError(failure)));
  };
  useEffect(load, []);

  const toggle = async (connection: ModelConnection, model: ManagedModel) => {
    setToggling(true);
    try {
      const updated = await request<ModelConnection>(
        "/admin/model-connections/" + connection.id,
        sendJson("PATCH", { modelId: model.id, enabled: model.enabled === false }),
      );
      setConnections(
        (current) => current?.map((item) => (item.id === updated.id ? updated : item)) ?? null,
      );
      onChange();
      toast("success", model.enabled === false ? "模型已启用" : "模型已暂停");
    } catch (failure) {
      toast("error", describeError(failure));
    } finally {
      setToggling(false);
    }
  };

  if (editing !== undefined) {
    return (
      <ConnectionForm
        editing={editing.connection}
        model={editing.model}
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

  return (
    <section>
      <div className="mb-3 flex items-center justify-between gap-3">
        <h3 className="text-sm font-semibold">模型连接</h3>
        <button
          type="button"
          className={cx(ghostButton, "bg-sidebar")}
          onClick={() => setEditing({ connection: null })}
          disabled={connections === null}
        >
          <Plus className="size-4" aria-hidden="true" />
          添加连接
        </button>
      </div>
      {error && (
        <p
          role="alert"
          className="rounded-xl bg-danger-soft px-3.5 py-2.5 text-sm leading-5 text-danger"
        >
          {error}
        </p>
      )}
      {!connections && !error && (
        <LoaderCircle className="size-5 animate-spin text-faint" aria-label="加载中" />
      )}
      {connections?.length === 0 && <p className="py-5 text-sm text-muted">还没有添加模型。</p>}
      <div className="space-y-4">
        {connections?.map((connection) => (
          <section key={connection.id} className="rounded-xl border border-line">
            <div className="flex min-h-10 items-center justify-between gap-2 border-b border-line px-2.5">
              <h4 className="min-w-0 truncate text-[13px] font-medium">{connection.id}</h4>
              <button
                type="button"
                onClick={() => setEditing({ connection })}
                className="inline-flex min-h-8 shrink-0 cursor-pointer items-center gap-1 rounded-md px-2 text-xs text-muted hover:bg-hover hover:text-fg"
              >
                <Plus className="size-3.5" aria-hidden="true" />
                添加模型
              </button>
            </div>
            <ul className="divide-y divide-line px-2">
              {connection.models.map((model) => {
                const name = model.name || model.id;
                const enabled = model.enabled !== false;
                return (
                  <li key={model.id} className="flex min-h-10 items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setEditing({ connection, model })}
                      className="flex min-h-9 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-2 text-left text-[13px] hover:bg-hover"
                      title={name}
                    >
                      <span className={cx("min-w-0 flex-1 truncate", !enabled && "text-muted")}>
                        {name}
                      </span>
                      <span className="shrink-0 text-xs text-muted">
                        {model.kind === "image" ? "生图" : "对话"}
                      </span>
                      <ChevronRight className="size-3.5 shrink-0 text-muted" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      role="switch"
                      aria-label={"启用 " + name}
                      aria-checked={enabled}
                      disabled={toggling}
                      onClick={() => void toggle(connection, model)}
                      className="grid size-9 shrink-0 cursor-pointer place-items-center rounded-md disabled:opacity-60"
                    >
                      <span
                        aria-hidden="true"
                        className={cx(
                          "flex h-4 w-7 items-center rounded-full px-0.5 transition-colors",
                          enabled ? "bg-ink" : "bg-chip",
                        )}
                      >
                        <span
                          className={cx(
                            "size-3 rounded-full transition-transform",
                            enabled ? "translate-x-3 bg-on-ink" : "bg-faint",
                          )}
                        />
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
    </section>
  );
}

/* ---------- MCP and skills ---------- */

interface ToolInfo {
  name: string;
  server: string | null;
  description: string;
}

function McpPanel() {
  const [tools, setTools] = useState<ToolInfo[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    request<{ tools: ToolInfo[] }>("/tools")
      .then(({ tools }) => setTools(tools))
      .catch((failure: unknown) => setError(describeError(failure)));
  }, []);
  const servers = new Map<string, ToolInfo[]>();
  for (const tool of tools ?? []) {
    const key = tool.server ?? "其他";
    servers.set(key, [...(servers.get(key) ?? []), tool]);
  }
  return (
    <div className="flex flex-col gap-4">
      <p className="rounded-2xl bg-bg px-4 py-3 text-sm leading-6 text-muted ring-1 ring-line">
        MCP 服务在服务端 <code className="font-mono text-[13px]">cocraft.config.json</code> 的{" "}
        <code className="font-mono text-[13px]">mcpServers</code>{" "}
        中配置，重启服务后生效。这里列出当前已连接、模型可以调用的工具。
      </p>
      {error && (
        <p role="alert" className="rounded-xl bg-danger-soft px-3.5 py-2.5 text-sm text-danger">
          {error}
        </p>
      )}
      {!tools && !error && (
        <LoaderCircle className="size-5 animate-spin text-faint" aria-label="加载中" />
      )}
      {tools?.length === 0 && <p className="text-sm text-faint">当前没有连接任何 MCP 服务。</p>}
      {[...servers].map(([server, items]) => (
        <section key={server} className="rounded-2xl bg-bg p-4 ring-1 ring-line">
          <h3 className="flex items-center gap-2 text-[15px] font-semibold">
            <Plug className="size-4 text-accent" aria-hidden="true" />
            {server}
            <span className="ml-auto rounded-full bg-chip px-2.5 py-0.5 text-xs font-normal text-muted">
              已连接 · {items.length} 个工具
            </span>
          </h3>
          <ul className="mt-3 space-y-2">
            {items.map((tool) => (
              <li key={tool.name} className="text-sm leading-6">
                <code className="font-mono text-[13px] text-fg">
                  {tool.name.replace(/^mcp__.+?__/, "")}
                </code>
                {tool.description && <span className="text-muted"> — {tool.description}</span>}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function SkillsPanel({
  skills,
  selected,
  error,
  onUse,
  onRetry,
}: {
  skills: SkillSummary[] | null;
  selected: SkillId | undefined;
  error: string | null;
  onUse: (skillId: SkillId) => void;
  onRetry: () => void;
}) {
  if (error) {
    return (
      <div className="flex flex-wrap items-center gap-3" role="alert">
        <span className="text-sm text-danger">技能读取失败。{error}</span>
        <button type="button" className={ghostButton} onClick={onRetry}>
          重试
        </button>
      </div>
    );
  }
  if (!skills)
    return <LoaderCircle className="size-5 animate-spin text-faint" aria-label="加载中" />;
  if (skills.length === 0) return <p className="text-sm text-muted">当前没有可用技能。</p>;
  return (
    <ul className="grid gap-3 sm:grid-cols-2">
      {skills.map((skill) => (
        <li
          key={skill.id}
          className="flex flex-col items-start gap-3 rounded-2xl border border-line bg-bg p-4"
        >
          <div>
            <h3 className="text-[15px] font-semibold">{skill.name}</h3>
            <p className="mt-1 text-sm leading-6 text-muted">{skill.description}</p>
          </div>
          <button
            type="button"
            className={cx(ghostButton, "mt-auto")}
            onClick={() => onUse(skill.id)}
          >
            {selected === skill.id ? "已选，回到对话" : "用于下一条消息"}
          </button>
        </li>
      ))}
    </ul>
  );
}

/* ---------- Dialog ---------- */

const TABS: { id: SettingsTab; label: string; icon: ReactNode }[] = [
  { id: "models", label: "模型", icon: <Sparkles className="size-4" aria-hidden="true" /> },
  { id: "skills", label: "技能", icon: <Blocks className="size-4" aria-hidden="true" /> },
  { id: "mcp", label: "MCP 服务", icon: <Plug className="size-4" aria-hidden="true" /> },
];

export function SettingsDialog({
  tab,
  onTab,
  onClose,
  onModelsChange,
  skills,
  selectedSkill,
  skillsError,
  onUseSkill,
  onRetrySkills,
}: {
  tab: SettingsTab | null;
  onTab: (tab: SettingsTab) => void;
  onClose: () => void;
  onModelsChange: () => void;
  skills: SkillSummary[] | null;
  selectedSkill: SkillId | undefined;
  skillsError: string | null;
  onUseSkill: (skillId: SkillId) => void;
  onRetrySkills: () => void;
}) {
  return (
    <Dialog.Root open={tab !== null} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-[#1c1b19]/25 transition-opacity duration-200 data-[ending-style]:opacity-0 data-[starting-style]:opacity-0 dark:bg-black/55" />
        <Dialog.Popup className="fixed top-1/2 left-1/2 z-50 flex h-[min(680px,calc(100dvh-32px))] w-[min(880px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-3xl bg-panel shadow-lift ring-1 ring-line transition-[opacity,scale] duration-200 outline-none data-[ending-style]:scale-[0.97] data-[ending-style]:opacity-0 data-[starting-style]:scale-[0.97] data-[starting-style]:opacity-0 max-sm:inset-0 max-sm:h-dvh max-sm:w-screen max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-none">
          {tab && <Toasts inDialog />}
          <div className="flex h-16 shrink-0 items-center justify-between border-b border-line pr-3 pl-6">
            <Dialog.Title className="font-serif text-xl font-bold">设置</Dialog.Title>
            <Dialog.Close
              aria-label="关闭设置"
              className="inline-flex size-10 cursor-pointer items-center justify-center rounded-full text-muted transition-[background-color,transform] hover:bg-hover hover:text-fg active:scale-95"
            >
              <X className="size-5" aria-hidden="true" />
            </Dialog.Close>
          </div>
          <div className="flex min-h-0 flex-1 max-sm:flex-col">
            <nav
              aria-label="设置分类"
              className="flex shrink-0 gap-1 p-3 sm:w-48 sm:flex-col sm:border-r sm:border-line max-sm:border-b max-sm:border-line max-sm:overflow-x-auto"
            >
              {TABS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  aria-current={tab === item.id ? "page" : undefined}
                  onClick={() => onTab(item.id)}
                  className={cx(
                    "flex h-10 shrink-0 cursor-pointer items-center gap-2.5 rounded-full px-4 text-sm transition-colors",
                    tab === item.id
                      ? "bg-accent-soft font-medium text-fg"
                      : "text-muted hover:bg-hover hover:text-fg",
                  )}
                >
                  {item.icon}
                  {item.label}
                </button>
              ))}
            </nav>
            <div className="min-h-0 flex-1 overflow-y-auto p-5 sm:p-6">
              {tab === "models" && <ModelsPanel onChange={onModelsChange} />}
              {tab === "skills" && (
                <SkillsPanel
                  skills={skills}
                  selected={selectedSkill}
                  error={skillsError}
                  onUse={onUseSkill}
                  onRetry={onRetrySkills}
                />
              )}
              {tab === "mcp" && <McpPanel />}
            </div>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
