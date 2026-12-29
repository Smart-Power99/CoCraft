import type { Session } from "@cocraft/protocol";
import {
  Folder,
  Layers,
  MessageSquare,
  PanelLeftClose,
  PencilLine,
  Search,
  Settings2,
  SquarePen,
  UsersRound,
} from "lucide-react";
import { Wordmark, type SettingsTab } from "./Header.tsx";
import { groupSessions } from "../lib/session-list.ts";
import { SessionTime } from "./SessionTime.tsx";
import { Dialog } from "@base-ui/react/dialog";

export function WorkspaceNav({
  opened,
  hide,
  current,
  directory,
  sessions,
  error,
  retry,
  summary,
  open,
  create,
  history,
  settings,
}: {
  opened: boolean;
  hide: () => void;
  current: string | null;
  directory: boolean;
  sessions: Session[] | null;
  error: string | null;
  retry: () => void;
  summary: (id: string | null) => string;
  open: (id: string) => void;
  create: () => void;
  history: (view: "recent" | "projects") => void;
  settings: (tab: SettingsTab) => void;
}) {
  if (!opened) return null;
  const groups = groupSessions(sessions ?? []);
  const body = (
    <nav aria-label="工作台导航" className="workspace-nav">
      <div className="nav-top">
        <Wordmark />
        <button type="button" title="收起侧栏" aria-label="收起侧栏" onClick={hide}>
          <PanelLeftClose />
        </button>
      </div>
      <div className="nav-actions">
        <button aria-current={!current && !directory ? "page" : undefined} onClick={create}>
          <SquarePen />
          新对话{current && summary(null) && <small>草稿</small>}
        </button>
        <button onClick={() => history("recent")}>
          <Search />
          搜索对话
        </button>
        <button onClick={() => history("projects")}>
          <Folder />
          项目
        </button>
        <a
          href="/workbench/#rooms"
          onClick={hide}
          target={directory ? undefined : "_blank"}
          rel="noopener"
          aria-current={directory ? "page" : undefined}
        >
          <UsersRound />
          共创房间
        </a>
        <button onClick={() => settings("skills")}>
          <Layers />
          技能库
        </button>
      </div>
      <div className="nav-history">
        {error && <button onClick={retry}>加载失败，重试</button>}
        {!error && !sessions && <p role="status">正在读取对话…</p>}
        {!error && sessions?.length === 0 && <p>开始对话后，可以在这里继续。</p>}
        {groups.map((group) => (
          <section key={group.label}>
            <h2>{group.label}</h2>
            {group.items.map((session) => {
              const draft = summary(session.id);
              const name = session.title || "新对话";
              return (
                <button
                  key={session.id}
                  aria-current={session.id === current && !directory ? "page" : undefined}
                  title={[session.projectName, name].filter(Boolean).join(" / ")}
                  onClick={() => open(session.id)}
                >
                  {draft ? <PencilLine aria-label="草稿" /> : <MessageSquare aria-hidden="true" />}
                  <span className="truncate">{name}</span>
                  {session.running && <SessionTime session={session} />}
                </button>
              );
            })}
          </section>
        ))}
      </div>
      <div className="nav-foot">
        <button onClick={() => history("recent")}>全部对话</button>
        <button onClick={() => settings("team")}>
          <Settings2 />
          设置
        </button>
      </div>
    </nav>
  );
  return (
    <Dialog.Root
      open={opened}
      onOpenChange={(v) => {
        if (!v) hide();
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-black/25" />
        <Dialog.Popup className="fixed inset-y-0 left-0 z-50 w-[min(288px,90vw)] outline-none">
          <Dialog.Title className="sr-only">工作台导航</Dialog.Title>
          {body}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
