import { HomeSky } from "./components/HomeSky.tsx";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { ApiRequestError, request, sendJson } from "./api.ts";
import { ChatDrafts } from "./lib/chat-drafts.ts";
import type { SkillSummary } from "@cocraft/protocol";
import { PluginPicker, SkillTokens } from "./components/PluginPicker.tsx";
import { ArrowRight, Eye, EyeOff, X, ArrowUpRight } from "lucide-react";
import { Dialog } from "@base-ui/react/dialog";
import { appendPrompt, HomeIntro, Starters } from "./components/Home.tsx";

import { Wordmark } from "./components/Header.tsx";
import { LeiBoxComposer, type LeiBoxComposerHandle } from "./components/leibox/LeiBoxComposer.tsx";
import { toast, useMedia } from "./ui.tsx";

export const states = {
  online: { name: "在线", color: "bg-emerald-500" },
  focus: { name: "专注", color: "bg-violet-500" },
  dnd: { name: "勿扰", color: "bg-rose-500" },
};
export type Presence = keyof typeof states;
type User = { id: string; username: string; admin: boolean; presence: Presence };
const Account = createContext<{
  user: User;
  drafts: ChatDrafts;
  change: (value: Presence) => void;
  logout: () => void;
  busy: boolean;
} | null>(null);
export function useAccount() {
  const value = useContext(Account);
  if (!value) throw Error("Missing account");
  return value;
}
function broadcast() {
  try {
    localStorage.setItem("cocraft.login", String(Date.now()));
  } catch {
    /* storage unavailable */
  }
}
type GuestCatalog = {
  providers?: string[];
  models: string[];
  images: string[];
  skills: SkillSummary[];
};
export type GuestDraft = {
  text: string;
  model: { name: string; provider?: string; index: number } | undefined;
  skillIds: string[];
};
export function AccountGate({ children }: { children: (draft: GuestDraft) => ReactNode }) {
  const [drafts] = useState(() => new ChatDrafts());
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (!drafts.hasSourceDrafts) return;
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [drafts]);
  const [user, setUser] = useState<User | null>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const username = useRef<HTMLInputElement>(null);
  const composer = useRef<LeiBoxComposerHandle>(null);
  const enterSends = useMedia("(min-width: 768px) and (hover: hover)");
  const [draft, setDraft] = useState("");
  const [catalog, setCatalog] = useState<GuestCatalog>();
  const [catalogError, setCatalogError] = useState(false);
  const [retry, setRetry] = useState(0);
  const [model, setModel] = useState<string>();
  const choices =
    catalog?.models.map((name, i) => ({
      key: String(i),
      name,
      provider: catalog.providers?.[i],
    })) ?? [];
  const chosen = model !== undefined ? choices[Number(model)] : undefined;
  const [skillIds, setSkillIds] = useState<string[]>([]);
  useEffect(() => {
    // The workbench consumes the signed-out draft once on sign-in.
    if (user) {
      setDraft("");
      setSkillIds([]);
      setModel(undefined);
    }
  }, [user?.id]);
  useEffect(() => {
    if (user !== null) return;
    const controller = new AbortController();
    setCatalogError(false);
    request<GuestCatalog>("/guest/catalog", { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) setCatalog(data);
      })
      .catch(() => {
        if (!controller.signal.aborted) setCatalogError(true);
      });
    return () => controller.abort();
  }, [user, retry]);
  const [open, setOpen] = useState(
    () =>
      location.hash.startsWith("#room") ||
      location.pathname.startsWith(import.meta.env.BASE_URL + "c/") ||
      new URLSearchParams(location.search).has("session"),
  );
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    let active = true;
    request<User>("/auth/me")
      .then((value) => {
        if (active) setUser(value);
      })
      .catch((err) => {
        if (!active) return;
        if (!(err instanceof ApiRequestError && err.status === 401))
          setError("无法连接服务，请稍后重试");
        setUser(null);
      });
    const reset = () => {
      drafts.clearSourceDrafts();
      location.replace(import.meta.env.BASE_URL);
    };
    const sync = (e: StorageEvent) => {
      if (e.key === "cocraft.login") reset();
    };
    window.addEventListener("storage", sync);
    window.addEventListener("cocraft-expired", reset);
    return () => {
      active = false;
      window.removeEventListener("storage", sync);
      window.removeEventListener("cocraft-expired", reset);
    };
  }, [drafts]);
  async function change(presence: Presence) {
    if (busy || presence === user?.presence) return;
    setBusy(true);
    try {
      setUser(await request<User>("/auth/presence", sendJson("PATCH", { presence })));
    } catch {
      toast("error", "状态更新失败，请重试");
    } finally {
      setBusy(false);
    }
  }
  async function logout() {
    if (busy) return;
    if (drafts.hasSourceDrafts && !window.confirm("退出将清空本页的作品修改，确定退出？")) return;
    setBusy(true);
    try {
      await request("/auth/logout", { method: "POST" });
      drafts.clearSourceDrafts();
      broadcast();
      location.replace(import.meta.env.BASE_URL);
    } catch {
      toast("error", "退出失败，请重试");
      setBusy(false);
    }
  }
  if (user)
    return (
      <Account.Provider value={{ user, change, logout, busy, drafts }}>
        {children({
          text: draft,
          model: chosen
            ? { name: chosen.name, provider: chosen.provider, index: Number(chosen.key) }
            : undefined,
          skillIds,
        })}
      </Account.Provider>
    );
  if (user === undefined)
    return <main className="grid h-dvh place-items-center bg-bg text-muted">正在连接…</main>;
  function start(prompt: string, id: string) {
    setSkillIds((current) => [...new Set([...current, id])]);
    const next = appendPrompt(draft, prompt);
    setDraft(next);
    requestAnimationFrame(() => {
      composer.current?.focus();
      document.querySelector(".composer-dock")?.scrollIntoView({ block: "nearest" });
    });
  }
  function login() {
    setOpen(true);
  }
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(value) => {
        if (!busy) {
          setOpen(value);
          if (!value) {
            setVisible(false);
            setError("");
          }
        }
      }}
    >
      <div className="studio-home relative flex min-h-dvh flex-col bg-bg text-fg">
        <HomeSky />
        <header className="garden-header relative flex shrink-0 items-center justify-between">
          <button
            type="button"
            className="cursor-pointer"
            title="历史会话"
            aria-label="历史会话"
            onClick={login}
          >
            <Wordmark />
          </button>
          <Dialog.Trigger className="garden-login">
            登录
            <ArrowUpRight size={16} />
          </Dialog.Trigger>
        </header>
        <main className="relative flex flex-1 flex-col">
          <HomeIntro />
          <div className="workbench-column workbench-home mb-auto pb-8 sm:pb-12">
            <div className="composer-dock guest-composer">
              <LeiBoxComposer
                handle={composer}
                options={{
                  text: draft,
                  onTextChange: setDraft,
                  beforeSubmit: () => {
                    login();
                    return false;
                  },
                  onMode: login,
                  onFiles: login,
                  enterSends,
                  placeholder: "写下想法，或从下方选择…",
                  sendLabel: "登录后继续创作",
                  models: choices.map((m) => m.key),
                  modelInfo: choices,
                  selectedModel: chosen?.key ?? choices[0]?.key ?? "",
                  onModelChange: setModel,
                  hideModelSelector: !catalog?.models.length,
                  prefix: (
                    <SkillTokens ids={skillIds} skills={catalog?.skills} select={setSkillIds} />
                  ),
                  removePrefix: skillIds.length
                    ? () => setSkillIds(skillIds.slice(0, -1))
                    : undefined,
                  hidePermission: true,
                  hideContext: true,
                  hideAttach: true,
                  efforts: [],
                  toolbarAction: () => (
                    <PluginPicker
                      guest
                      skills={catalog?.skills ?? null}
                      current={skillIds}
                      plan={false}
                      onMode={login}
                      manage={undefined}
                      attach={login}
                      full={false}
                      busy={false}
                      select={(ids) => {
                        setSkillIds(ids);
                        requestAnimationFrame(() => composer.current?.focus());
                      }}
                    />
                  ),
                }}
              />
            </div>
            {catalogError && (
              <button
                onClick={() => setRetry((n) => n + 1)}
                className="mt-3 text-sm text-muted underline"
              >
                模型和 Skills 加载失败，点击重试
              </button>
            )}
            <Starters skills={catalog?.skills ?? []} imageName={catalog?.images[0]} edit={start} />
          </div>
        </main>
      </div>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-[#201d19]/25 backdrop-blur-[3px] transition-opacity duration-200 data-[starting-style]:opacity-0 data-[ending-style]:opacity-0 dark:bg-black/45" />
        <Dialog.Popup
          initialFocus={username}
          className="fixed top-1/2 left-1/2 z-50 max-h-[calc(100dvh-24px)] w-[min(390px,calc(100vw-28px))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-[26px] bg-panel px-6 pt-9 pb-7 text-fg shadow-lift ring-1 ring-line outline-none motion-safe:transition-[opacity,scale] motion-safe:duration-200 data-[starting-style]:scale-95 data-[starting-style]:opacity-0 data-[ending-style]:opacity-0 sm:px-8 sm:pb-8"
        >
          <Dialog.Close
            disabled={busy}
            aria-label="关闭登录"
            className="absolute top-2 right-2 grid size-10 cursor-pointer place-items-center rounded-full text-muted hover:bg-hover"
          >
            <X size={18} />
          </Dialog.Close>
          <Dialog.Title className="flex justify-center" aria-label="登录 CoCraft">
            <Wordmark />
          </Dialog.Title>
          <Dialog.Description className="mt-4 mb-6 text-center text-sm text-muted">
            {draft.trim() ? "登录后，接着写你的想法" : "登录后继续创作"}
          </Dialog.Description>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (busy) return;
              const data = new FormData(e.currentTarget);
              setError("");
              setBusy(true);
              try {
                const next = await request<User>(
                  "/auth/login",
                  sendJson("POST", {
                    username: data.get("username"),
                    password: data.get("password"),
                  }),
                );
                broadcast();
                setUser(next);
              } catch (err) {
                setError(err instanceof ApiRequestError ? err.message : "服务连接失败，请重试");
              } finally {
                setBusy(false);
              }
            }}
          >
            <label className="block text-sm font-medium" htmlFor="username">
              用户名
            </label>
            <input
              ref={username}
              id="username"
              name="username"
              autoCapitalize="none"
              autoComplete="username"
              required
              maxLength={40}
              className="mt-2 mb-5 h-12 w-full rounded-xl border border-line bg-sidebar px-3 focus-visible:outline-none focus:border-muted focus:ring-2 focus:ring-muted/15"
            />
            <label className="block text-sm font-medium" htmlFor="password">
              密码
            </label>
            <div className="relative mt-2">
              <input
                id="password"
                name="password"
                type={visible ? "text" : "password"}
                autoComplete="current-password"
                required
                maxLength={256}
                className="h-12 w-full rounded-xl border border-line bg-sidebar pr-12 pl-3 focus-visible:outline-none focus:border-muted focus:ring-2 focus:ring-muted/15"
              />
              <button
                type="button"
                aria-label={visible ? "隐藏密码" : "显示密码"}
                onClick={() => setVisible(!visible)}
                className="absolute top-0 right-0 grid size-12 cursor-pointer place-items-center text-muted hover:text-fg"
              >
                {visible ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </div>
            {error && (
              <p role="alert" className="mt-3 text-sm text-danger">
                {error}
              </p>
            )}
            <button
              disabled={busy}
              className="primary-action mt-7 flex h-12 w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-ink font-medium text-on-ink hover:opacity-90 disabled:opacity-60"
            >
              {busy ? "正在登录…" : "继续创作"}
              <ArrowRight size={18} />
            </button>
          </form>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
