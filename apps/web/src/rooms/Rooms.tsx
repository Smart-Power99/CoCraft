import { DesignGallery } from "./DesignGallery.tsx";
import type { TextEdit } from "./edit-text.ts";
import { CanvasShare } from "./CanvasShare.tsx";
import { selectedFile, uploadRoomCopy, type CanvasSource } from "./canvas-share.ts";
import { ChatComposer } from "./ChatComposer.tsx";
import { RoomEditor } from "./RoomEditor.tsx";
import { AssistantMark, ideas } from "./RoomStart.tsx";
import { ResizeHandle } from "../components/ResizeHandle.tsx";
import { useEffect, useRef, useState, useMemo } from "react";
import {
  X,
  Trash2,
  PinOff,
  ArrowLeftRight,
  Search,
  ArrowLeft,
  Check,
  Download,
  ArrowUpRight,
  Copy,
  LayoutTemplate,
  PanelsTopLeft,
  Paintbrush,
  PanelRightOpen,
  FolderOpen,
  MessageCircle,
  PanelLeftClose,
  Plus,
  UsersRound,
  UserPlus,
  Pin,
} from "lucide-react";
import { App, type RoomChatHandle } from "../App.tsx";
import { api, describeError, request, sendJson, sessionFileUrl } from "../api.ts";
import { useAccount } from "../Account.tsx";
import { copyText, toast } from "../ui.tsx";

import { ChoiceStrip } from "../components/ChoiceStrip.tsx";
import { Wordmark } from "../components/Header.tsx";

import { RoomFiles, RoomPreview } from "./RoomFiles.tsx";
import {
  roomLibrary,
  keyOf,
  type Selection,
  type PersonalFiles,
  type FileScope,
} from "./room-library.ts";
import { route, Board, type Room, type Item } from "./Board.tsx";
import { Pane, Button, Icon, Modal, Tabs, GlassSlideToConfirm } from "./glass.tsx";
import "./room.css";
const base = "/workbench/#rooms";
const post = <T,>(url: string, b: object) => request<T>(url, sendJson("POST", b));
type Summary = Pick<Room, "id" | "name" | "ownerId">;
function enter(r: Summary) {
  location.hash = "rooms/" + r.id;
}
function Directory({ current, create }: { current?: string; create: () => void }) {
  const { user } = useAccount();
  const [rooms, set] = useState<Summary[]>(),
    [query, search] = useState(""),
    [filter, setFilter] = useState("全部"),
    [error, fail] = useState(""),
    [attempt, retry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    fail("");
    request<Summary[]>("/rooms", { signal: controller.signal })
      .then(set)
      .catch((e) => {
        if (!controller.signal.aborted) fail(describeError(e));
      });
    return () => controller.abort();
  }, [attempt]);
  const matches = rooms?.filter(
    (r) =>
      (filter === "全部" || (filter === "我创建的") === (r.ownerId === user.id)) &&
      r.name.toLowerCase().includes(query.trim().toLowerCase()),
  );
  return (
    <section className="ccDirectory">
      <div className="bar ccDirectoryTop">
        {!current && <h1>我的房间</h1>}
        <button className="ccNewRoom" onClick={create}>
          <Plus />
          新建房间
        </button>
      </div>
      {!!rooms?.length && (
        <div className="ccFilters">
          <ChoiceStrip
            label="房间范围"
            value={filter}
            onSelect={setFilter}
            items={["全部", "我创建的", "我加入的"].map((id) => ({ id, label: id }))}
          />
          <label className="ccRoomSearch">
            <Search aria-hidden="true" />
            <input
              type="search"
              value={query}
              aria-label="搜索房间"
              placeholder="搜索房间"
              onChange={(e) => search(e.target.value)}
            />
          </label>
        </div>
      )}
      {error ? (
        <p role="alert">
          {error} <button onClick={() => retry(attempt + 1)}>重新加载</button>
        </p>
      ) : !matches ? (
        <p role="status">正在读取房间…</p>
      ) : !rooms?.length ? (
        <div className="ccNoRooms">
          <UsersRound />
          <h2>还没有房间</h2>
          <p>新建一个房间，或通过邀请链接加入。</p>
        </div>
      ) : !matches.length ? (
        <p>没有匹配的房间</p>
      ) : (
        <nav className="ccRoomList" aria-label="房间列表">
          {matches.map((r) => {
            const active = current === r.id;
            const mine = user.id === r.ownerId;
            return (
              <a
                key={r.id}
                href={base + "/" + r.id}
                className="ccEntry"
                title={r.name}
                aria-current={active ? "page" : undefined}
                onClick={active ? (e) => e.preventDefault() : undefined}
              >
                <span className="ccFolder" data-owned={mine} aria-hidden="true">
                  <svg viewBox="0 0 48 40" fill="currentColor">
                    <path d="M2 8Q2 4 6 4H18L23 9H41Q45 9 45 13V32Q45 36 41 36H6Q2 36 2 32Z" />
                    <rect
                      x="7"
                      y="11"
                      width="33"
                      height="20"
                      rx="2"
                      fill="white"
                      transform="rotate(-5 24 21)"
                    />
                    <path
                      d="M2 18Q2 14 6 14H42Q46 14 46 18V32Q46 36 42 36H6Q2 36 2 32Z"
                      fill="color-mix(in srgb, currentColor 66%, white)"
                    />
                  </svg>
                </span>
                <h2>{r.name}</h2>
                <small>{mine ? "我创建的" : "我加入的"}</small>
                {active ? <Check aria-label="当前房间" /> : <ArrowUpRight aria-hidden="true" />}
              </a>
            );
          })}
        </nav>
      )}
    </section>
  );
}
function CreateRoom({ close, invite }: { close: () => void; invite?: string }) {
  const [name, rename] = useState(""),
    [busy, wait] = useState(false),
    [error, fail] = useState("");
  async function start() {
    if (busy || (!invite && !name.trim())) return;
    wait(true);
    try {
      const r = await post<Summary>(
        invite ? "/rooms/join" : "/rooms",
        invite ? { invite } : { name: name.trim() },
      );
      if (!invite) close();
      if (invite) {
        location.replace(base + "/" + r.id);
      } else enter(r);
    } catch (e) {
      fail(describeError(e));
      wait(false);
    }
  }
  return (
    <Modal title={invite ? "加入共创房间" : "新建房间"} close={close}>
      <form
        className="ccCreate"
        onSubmit={(e) => {
          e.preventDefault();
          void start();
        }}
      >
        {invite ? (
          <p>加入后可查看群聊记录，与成员一起整理画布。</p>
        ) : (
          <input
            autoFocus
            aria-label="房间名称"
            placeholder="输入房间名称"
            required
            maxLength={100}
            value={name}
            onChange={(e) => rename(e.target.value)}
          />
        )}
        {error && <p role="alert">{error}</p>}
        <Button
          type="submit"
          material="tinted"
          className="bg-fg text-panel"
          disabled={busy || (!invite && !name.trim())}
        >
          {invite ? "确认加入" : "创建"}
        </Button>
      </form>
    </Modal>
  );
}
export default function Rooms() {
  const [route, setRoute] = useState(location.hash),
    [creating, create] = useState(false);
  useEffect(() => {
    function change() {
      setRoute(location.hash);
      create(false);
    }
    addEventListener("hashchange", change);
    return () => removeEventListener("hashchange", change);
  }, []);
  const [, id, invite] = route.split("/");
  return (
    <div className="ccRoom" data-studio={(!!id && id !== "join") || undefined}>
      {id && id !== "join" ? (
        <Studio key={id} id={id} />
      ) : (
        <>
          <div className="bar ccBrand">
            <a href="/workbench/">
              <Wordmark />
            </a>
            <a href="/workbench/">
              <ArrowLeft />
              返回首页
            </a>
          </div>
          <Directory create={() => create(true)} />
          {(creating || invite) && (
            <CreateRoom
              invite={invite}
              close={() => {
                create(false);
                if (invite) location.replace(base);
              }}
            />
          )}
        </>
      )}
    </div>
  );
}
function Studio({ id }: { id: string }) {
  const { user, drafts } = useAccount(),
    url = "/rooms/" + encodeURIComponent(id);
  const [room, set] = useState<Room>(),
    [offline, disconnect] = useState(""),
    [error, alert] = useState("");
  const [launch, setLaunch] = useState<Item>();
  const [sharing, share] = useState<CanvasSource>();
  const [editing, setEditing] = useState<{ entry: Selection; quick?: TextEdit }>();
  function edit(entry?: Selection, quick?: TextEdit) {
    setEditing(entry ? { entry, quick } : undefined);
  }
  const [seed, shuffle] = useState(0),
    [working, setWorking] = useState(false),
    [fileRevision, reloadFiles] = useState(0);
  const [panel, toggle] = useState(() => innerWidth > 740),
    [group, setGroup] = useState(false),
    [tab, setTab] = useState("群聊"),
    [sending, setSending] = useState(false),
    [dialog, open] = useState(""),
    [selection, show] = useState<Selection>(),
    [target, selectTarget] = useState<Item>(),
    [personal, setPersonal] = useState<PersonalFiles>(),
    [filesOpen, setFilesOpen] = useState(false),
    [focus, locate] = useState<Item>();
  const [query, search] = useState("");
  const [sort, sortBy] = useState<"name" | "recent">("recent");
  const [scope, setScope] = useState<FileScope>("all");
  const [fromFiles, browseFiles] = useState(false);
  const [restore, returnTo] = useState<string>();
  const library = useMemo(
    () => room && roomLibrary(room, personal, query, scope, sort),
    [room, personal, query, scope, sort],
  );
  const [link, invite] = useState(""),
    [copied, copy] = useState(false),
    [chat, say] = useState(""),
    [photo, attach] = useState<File>(),
    [zoom, enlarge] = useState<Item>(),
    [title, label] = useState(""),
    [body, write] = useState("");
  const key = "cc.room.ai." + user.id + "." + id;
  const stage = useRef<HTMLDivElement>(null);
  // The last control (for example "close preview") may be gone by resize time.
  const lastPane = useRef<"assistant" | "files" | "group" | "preview" | null>(null);
  function rememberPane({ target }: { target: EventTarget }) {
    if (!(target instanceof Element)) return;
    if (target.closest(".ccAssistant,.ccFloat,.ccOpen")) lastPane.current = "assistant";
    else if (target.closest(".rfPanel")) lastPane.current = "files";
    else if (target.closest(".ccDiscussion")) lastPane.current = "group";
    else if (target.closest(".rfPreview")) lastPane.current = "preview";
  }
  const [width, measure] = useState(innerWidth);
  useEffect(() => {
    const narrow = matchMedia("(max-width: 740px)");
    const keepActiveViewVisible = () => {
      if (!narrow.matches) return;
      const active = lastPane.current;
      if ((active === "files" && filesOpen && !group) || (active === "group" && group)) return;
      if (active === "assistant" && panel && !editing) {
        setGroup(false);
        setFilesOpen(false);
        show(undefined);
        return;
      }
      const assistant = stage.current?.querySelector(".ccAssistant");
      const reading =
        assistant?.contains(document.activeElement) || assistant?.querySelector(".thread-find");
      if (selection || (panel && (working || reading))) setFilesOpen(false);
    };
    narrow.addEventListener("change", keepActiveViewVisible);
    return () => narrow.removeEventListener("change", keepActiveViewVisible);
  }, [selection, working, panel, filesOpen, group, editing]);
  const [chatPreferred, resizeChat] = useState(
    () => Number(localStorage.getItem(key + ".groupWidth")) || 0,
  );
  const [preferred, resize] = useState(() => Number(localStorage.getItem(key + ".width")) || 0);
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const observer = new ResizeObserver(() => measure(el.clientWidth));
    observer.observe(el);
    return () => observer.disconnect();
  }, [!!room]);
  useEffect(() => {
    const timer = setTimeout(() => localStorage.setItem(key + ".width", String(preferred)), 200);
    return () => clearTimeout(timer);
  }, [preferred, key]);
  useEffect(() => {
    const timer = setTimeout(
      () => localStorage.setItem(key + ".groupWidth", String(chatPreferred)),
      180,
    );
    return () => clearTimeout(timer);
  }, [chatPreferred, key]);
  const maxChat = Math.max(
    300,
    Math.min(780, width - (innerWidth >= 1100 ? 358 : 28) - (panel ? 340 : 0)),
  );
  const chatWidth = Math.max(300, Math.min(maxChat, chatPreferred || 385));
  const rail =
    innerWidth < 1100
      ? 0
      : group
        ? chatWidth + 14
        : filesOpen
          ? Math.ceil(Math.min(330, Math.max(260, innerWidth * 0.21))) + 14
          : 0;
  const maxWidth = Math.max(
    340,
    Math.min(820, width - rail - 344, group && innerWidth < 1100 ? width - chatWidth - 20 : width),
  );
  const normal = Math.round(Math.min(maxWidth, 460, Math.max(352, width * 0.315)));
  const side = Math.max(340, Math.min(preferred || normal, maxWidth));
  const insertRef = useRef<RoomChatHandle>(null);
  const [findSlot, setFindSlot] = useState<HTMLSpanElement | null>(null);
  const [busy, wait] = useState(false);
  const [seen, read] = useState(() => localStorage.getItem(key + ".seen") ?? ""),
    file = useRef<HTMLInputElement>(null),
    end = useRef<HTMLDivElement>(null),
    revision = useRef(-1);
  function fail(e: unknown) {
    alert(describeError(e));
  }
  async function refresh() {
    try {
      const r = await request<Room | undefined>(url + "?revision=" + revision.current);
      if (r && r.revision >= revision.current) {
        revision.current = r.revision;
        set(r);
      }
      disconnect("");
    } catch (e) {
      disconnect(describeError(e));
    }
  }
  useEffect(() => {
    void refresh();
    const t = setInterval(() => {
      if (!document.hidden) void refresh();
    }, 2000);
    return () => clearInterval(t);
  }, []);
  const chatting = group && tab === "群聊",
    latest = room?.messages.at(-1)?.id;
  useEffect(() => {
    if (chatting && latest) {
      read(latest);
      localStorage.setItem(key + ".seen", latest);
      end.current?.scrollIntoView({ block: "nearest" });
    }
  }, [latest, chatting]);
  useEffect(() => {
    if (!error) return;
    const t = setTimeout(() => alert(""), 6000);
    return () => clearTimeout(t);
  }, [error]);
  if (!room || !library)
    return (
      <Pane className="ccConnecting">
        <a href="/workbench/">
          <ArrowLeft />
          返回首页
        </a>
        <p>{offline || "正在连接房间…"}</p>
      </Pane>
    );
  const preview =
    selection && !("file" in selection) ? room.cards.find((i) => i.id === selection.id) : selection;
  const owner = user.id === room.ownerId;
  const controls = {
    allowed: (i: Item) => owner || i.author === user.id,
    manage: (i: Item) => {
      selectTarget(i);
      open("管理");
    },
  };
  function changeItem(current: Room, i: Item, remove = false) {
    return action(async () => {
      const endpoint = route(current, i);
      const updated = remove
        ? await request<void>(endpoint + "?version=" + i.version, sendJson("DELETE"))
        : await request<Item>(
            endpoint,
            sendJson("PATCH", { version: i.version, onCanvas: !i.onCanvas }),
          );
      close();
      if (updated?.onCanvas) focusCard(updated);
      else if (preview && !("file" in preview) && preview.id === i.id) show(undefined);
      await refresh();
    });
  }
  const name = (id: string) => room.people.find((p) => p.id === id)?.name ?? "成员";
  const members = room.people.map((p) => (
    <div key={p.id} className="ccMember">
      <span aria-hidden="true">{Array.from(p.name)[0]?.toUpperCase()}</span>
      <b>{p.name}</b>
      <small>{p.id === room.ownerId ? "房主" : "共建者"}</small>
    </div>
  ));
  function close() {
    open("");
    alert("");
  }
  async function action(fn: () => Promise<void>) {
    if (busy) return;
    wait(true);
    alert("");
    try {
      await fn();
    } catch (e) {
      fail(e);
    } finally {
      wait(false);
    }
  }
  function pick(entry: Selection, run = false, files = false) {
    browseFiles(files);
    returnTo(undefined);
    lastPane.current = "preview";
    setLaunch(run && !("file" in entry) ? entry : undefined);
    show(entry);
    setFilesOpen(false);
  }
  function closeReader() {
    show(undefined);
    if (fromFiles && preview) {
      returnTo(keyOf(preview));
      setFilesOpen(true);
      setGroup(false);
      lastPane.current = "files";
    }
  }
  function reuse(text: string, source?: File) {
    insertRef.current?.insert(text, source);
    if (!source || innerWidth <= 740) show(undefined);
    lastPane.current = "assistant";
    toggle(true);
    setGroup(false);
    setFilesOpen(false);
  }
  function focusCard(item: Item) {
    show(undefined);
    locate({ ...item });
    if (innerWidth <= 740) toggle(false);
    setFilesOpen(false);
    setGroup(false);
  }
  function shareFile(session: string, file: string, onPublished?: () => void) {
    return action(async () => {
      const files =
        personal?.sessionId === session && personal.files.some((f) => f.id === file)
          ? personal.files
          : (await api.sessionFiles(session)).files;
      share({
        ...selectedFile(session, files, file),
        draft: drafts.sourceDrafts(key, session).get(sessionFileUrl(session, file)),
        onPublished,
      });
    });
  }
  async function publishCopy(value: File | { session: string; file: string }, publishId: string) {
    const send = (ref: { session: string; file: string }) =>
      publish({ type: "file", ...ref, publishId });
    if (value instanceof File) await uploadRoomCopy(value, send, alert);
    else await send(value);
    toast("success", "已共享到画布");
  }
  async function publish(data: object) {
    const item = await request<Item>(url + "/items", {
      ...sendJson("POST", data),
      ...("publishId" in data ? { signal: AbortSignal.timeout(30000) } : {}),
    });
    await refresh();
    if (item.title) {
      focusCard(item);
    }
    close();
  }
  async function getLink(rotate: boolean) {
    const r = await post<{ invite: string }>(url + "/invite", { rotate });
    invite(location.origin + base + "/join/" + r.invite);
    copy(false);
  }
  function note(text = "") {
    label(
      text
        .replace(/^#+\s*/, "")
        .split("\n")[0]
        ?.slice(0, 38) ?? "",
    );
    write(text);
    open("便签");
  }
  async function sendChat() {
    if (sending || (!chat.trim() && !photo)) return;
    setSending(true);
    try {
      const body = chat.trim();
      if (photo) {
        const ext = photo.type === "image/jpeg" ? "jpg" : photo.type.slice(6);
        await uploadRoomCopy(
          new File([photo], "chat." + ext, { type: photo.type }),
          (ref) => post<void>(url + "/items", { type: "chat-image", body, ...ref }),
          alert,
        );
        attach(undefined);
      } else await post(url + "/items", { type: "chat", body });
      say("");
      await refresh();
    } catch (e) {
      fail(e);
    } finally {
      setSending(false);
    }
  }
  return (
    <>
      <Pane className="ccHead rounded-full" tint={0.78}>
        <Icon
          label="返回房间列表"
          act={() => {
            location.hash = "rooms";
          }}
        >
          <PanelsTopLeft />
        </Icon>
        <button
          className="ccTitle"
          aria-label={"切换房间 · " + room.name}
          aria-haspopup="dialog"
          onClick={() => open("房间")}
          title="切换房间"
        >
          <span className="truncate">{room.name}</span>
          <ArrowLeftRight />
        </button>
        <button
          className="rfToggle sampleLaunch"
          aria-label="设计样稿"
          title="设计样稿"
          onClick={() => open("样稿")}
        >
          <LayoutTemplate />
        </button>
        {!filesOpen && (preview || (panel && width <= 740) || group) && (
          <button
            type="button"
            className="rfToggle"
            aria-label="房间文件"
            title="房间文件"
            onClick={() => {
              show(undefined);
              setGroup(false);
              setFilesOpen(true);
              lastPane.current = "files";
            }}
          >
            <FolderOpen />
          </button>
        )}
        {(preview || filesOpen || group || (panel && width <= 740)) && (
          <button
            className="rfToggle"
            aria-label="打开画布"
            title="打开画布"
            onClick={() => {
              show(undefined);
              setGroup(false);
              setFilesOpen(false);
              if (innerWidth <= 740) toggle(false);
            }}
          >
            <PanelRightOpen />
            <span>打开画布</span>
          </button>
        )}
        <button
          type="button"
          className="ccGroup"
          aria-label="群聊"
          aria-expanded={group}
          onClick={() => {
            lastPane.current = group ? null : "group";
            setFilesOpen(false);
            setGroup(!group);
            setTab("群聊");
          }}
        >
          <MessageCircle />
          <span>群聊</span>
          {latest && seen !== latest && <i />}
        </button>
        <button className="ccPeople" aria-label="房间成员" onClick={() => open("成员")}>
          {room.people.slice(0, 4).map((p) => (
            <span key={p.id} title={p.name}>
              {Array.from(p.name)[0]?.toUpperCase()}
            </span>
          ))}
          <small>{room.people.length} 人</small>
        </button>
        {owner && (
          <Button
            size="sm"
            className="ccInvite bg-fg text-panel"
            material="tinted"
            onClick={() => {
              open("成员");
              getLink(false).catch(fail);
            }}
          >
            <UserPlus />
            邀请
          </Button>
        )}
      </Pane>
      <div
        ref={stage}
        onPointerDownCapture={rememberPane}
        onFocusCapture={rememberPane}
        style={
          { "--assistant": side + "px", "--discussion": chatWidth + "px" } as React.CSSProperties
        }
        className={
          "ccStage " +
          (panel ? "expanded" : "") +
          (group ? " discussing" : filesOpen ? " with-files" : "") +
          (preview ? " reading" : "")
        }
      >
        {!preview && !group && (
          <nav className="ccWorkTabs" aria-label="房间工作区">
            <button
              aria-label="房间文件"
              aria-pressed={filesOpen && !group}
              onClick={() => {
                setGroup(false);
                setFilesOpen(true);
                lastPane.current = "files";
              }}
            >
              <FolderOpen />
              文件
            </button>
            <button
              aria-label="设计画布"
              aria-pressed={!filesOpen || group}
              onClick={() => {
                setFilesOpen(false);
                if (innerWidth <= 740) toggle(false);
              }}
            >
              <Paintbrush />
              设计
            </button>
          </nav>
        )}
        <Board
          obscured={!!preview || filesOpen || (group && innerWidth < 1100)}
          floating={!panel}
          room={room}
          author={name}
          controls={controls}
          focus={focus}
          show={pick}
          edit={edit}
          reuse={reuse}

          gallery={() => open("样稿")}
          note={() => note()}
          upload={() => file.current?.click()}
          refresh={refresh}
          fail={fail}
        />
        {!panel && (
          <Button className="ccOpen" onClick={() => toggle(true)}>
            <MessageCircle />与 AI 共创
          </Button>
        )}
        <Pane
          className={panel ? "ccChat ccAssistant" : "ccFloat rounded-[26px]"}
          tint={panel ? 0.83 : 0.7}
        >
          {panel && (
            <div className="ccCollapse">
              <AssistantMark
                working={working}
                shuffle={() => {
                  if (!document.querySelector(".ccAssistant .ccStart"))
                    insertRef.current?.insert(ideas[seed % ideas.length]!);
                  shuffle((n) => n + 1);
                }}
              />
              <span className="ml-auto flex" ref={setFindSlot} />
              <Icon label="收起对话" act={() => toggle(false)}>
                <PanelLeftClose />
              </Icon>
            </div>
          )}
          {panel && (
            <ResizeHandle
              side="left"
              size={side}
              min={340}
              max={maxWidth}
              reset={normal}
              setSize={resize}
            />
          )}
          <App
            initialDraft={{ text: "", model: undefined, skillIds: [] }}
            room={{
              start: { space: room, seed, pick },
              working: setWorking,
              fileRevision,
              storageKey: key,
              expanded: panel,
              expand: () => {
                lastPane.current = "assistant";
                toggle(true);
              },
              insertRef,
              findSlot,
              pin: note,
              shareFile,
              shareWork: share,
              onFiles: setPersonal,
            }}
          />
        </Pane>
        <div hidden={!filesOpen || group} className="rfPanelHost">
          <RoomFiles
            library={library}
            sort={sort}
            sortBy={sortBy}
            locate={focusCard}
            visible={filesOpen && !group}
            query={query}
            search={search}
            scope={scope}
            setScope={setScope}
            restore={restore}
            controls={controls}
            room={room}
            personal={personal}
            selected={preview}
            choose={(i) => pick(i, false, true)}
            busy={busy}
            upload={() => file.current?.click()}
            close={() => setFilesOpen(false)}
          />
        </div>
        {preview && (
          <RoomPreview
            library={library}
            fromFiles={fromFiles}
            personal={personal}
            choose={(i) => {
              if (!fromFiles && !("file" in i)) locate({ ...i });
              pick(i, false, fromFiles);
            }}
            start={
              !!launch &&
              !("file" in preview) &&
              launch.id === preview.id &&
              launch.version === preview.version
            }
            controls={controls}
            room={room}
            edit={edit}
            note={note}
            entry={preview}
            close={closeReader}
            locate={focusCard}
            busy={busy}
            share={shareFile}
            reuse={reuse}
          />
        )}
        {group && (
          <Pane tint={0.95} className="ccChat ccDiscussion">
            <ResizeHandle
              side="right"
              min={300}
              max={maxChat}
              size={chatWidth}
              reset={Math.min(385, maxChat)}
              setSize={resizeChat}
            />
            <div className="bar ccDiscussionHead">
              <Tabs mode={tab} set={setTab} count={room.people.length} />
              <Icon label="关闭群聊" act={() => setGroup(false)}>
                <X />
              </Icon>
            </div>
            <div className="ccFeed">
              {chatting ? (
                <>
                  {!room.messages.length && (
                    <div className="ccIntro">
                      <MessageCircle />
                      <b>一起讨论</b>
                      <p>{owner ? "邀请伙伴加入，聊聊你们想做什么。" : "发一条消息，开始讨论。"}</p>
                    </div>
                  )}
                  {room.messages.map((m) => (
                    <article key={m.id} className={m.author === user.id ? "mine" : ""}>
                      <div className="ccMessageMeta">
                        {m.author !== user.id && <b>{name(m.author)}</b>}
                        <small>
                          {new Date(m.createdAt).toLocaleTimeString("zh-CN", {
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                        </small>
                        {m.body && (
                          <button
                            title="转为画布便签"
                            aria-label="转为画布便签"
                            onClick={() => note(m.body)}
                          >
                            <Pin />
                          </button>
                        )}
                      </div>
                      {m.kind && (
                        <button
                          className="ccPhoto"
                          aria-label="查看群聊图片"
                          onClick={() => enlarge(m)}
                        >
                          <img
                            loading="lazy"
                            onLoad={(e) => {
                              const feed = e.currentTarget.closest(".ccFeed");
                              if (
                                feed &&
                                feed.scrollHeight - feed.clientHeight - feed.scrollTop <=
                                  e.currentTarget.height + 12
                              )
                                feed.scrollTop = feed.scrollHeight;
                            }}
                            src={route(room, m)}
                            alt={name(m.author) + " 发来的图片"}
                          />
                        </button>
                      )}
                      {m.body && <p>{m.body}</p>}
                    </article>
                  ))}
                  <div ref={end} />
                </>
              ) : (
                members
              )}
            </div>
            {chatting && (
              <ChatComposer
                text={chat}
                write={say}
                photo={photo}
                attach={attach}
                sending={sending}
                send={sendChat}
                fail={fail}
              />
            )}
          </Pane>
        )}
      </div>
      <input
        hidden
        ref={file}
        type="file"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (!f) return;
          void action(() => uploadRoomCopy(f, (ref) => publish({ type: "file", ...ref }), alert));
        }}
      />
      {dialog === "样稿" && (
        <DesignGallery
          close={close}
          share={share}
          draft={(text, file) => {
            show(undefined);
            setFilesOpen(false);
            reuse(text, file);
          }}
        />
      )}
      {sharing && (
        <CanvasShare
          source={sharing}
          roomName={room.name}
          close={() => share(undefined)}
          publish={publishCopy}
        />
      )}
      {zoom && (
        <Modal title="群聊图片" close={() => enlarge(undefined)}>
          <img
            className="ccLargePhoto"
            src={route(room, zoom)}
            alt={name(zoom.author) + " 发来的图片"}
          />
          <div className="bar">
            <small>{name(zoom.author)}</small>
            <a
              className="ccLink"
              href={route(room, zoom)}
              download={"chat-" + zoom.id + "." + zoom.kind}
            >
              <Download />
              下载原图
            </a>
          </div>
        </Modal>
      )}
      {editing && (
        <RoomEditor
          entry={editing.entry}
          quick={editing.quick}
          room={room}
          close={() => edit(undefined)}
          saved={(updated) => {
            edit(undefined);
            if ("file" in updated) reloadFiles((n) => n + 1);
            else void refresh();
            show(updated);
          }}
        />
      )}
      {target && (dialog === "管理" || dialog === "删除") && (
        <Modal
          title={dialog === "管理" ? "管理房间内容" : target.kind ? "删除房间文件？" : "删除便签？"}
          close={close}
        >
          <div className="ccManageTitle">
            {target.title}
            <small>
              {name(target.author)} · {new Date(target.createdAt).toLocaleString("zh-CN")}
            </small>
          </div>
          {dialog === "管理" ? (
            <>
              <p>
                {target.onCanvas
                  ? "移出后，所有成员仍可在房间文件中查看。"
                  : "放回后，所有成员都能在画布上看到它。"}
              </p>
              <Button disabled={busy} onClick={() => changeItem(room, target)}>
                {target.onCanvas ? <PinOff /> : <Pin />}
                {target.onCanvas ? "移出画布" : "放回画布"}
              </Button>
              <Button className="ccDanger" disabled={busy} onClick={() => open("删除")}>
                <Trash2 />
                {target.kind ? "删除文件" : "删除便签"}
              </Button>
            </>
          ) : (
            <>
              <p>
                将从所有成员的画布和房间文件中永久删除，无法恢复。
                {target.kind ? "个人会话中的原文件不会受到影响。" : "原始对话不会受到影响。"}
              </p>
              <div className="ccManageActions">
                <Button disabled={busy} onClick={close}>
                  取消
                </Button>
                <Button
                  className="ccDanger"
                  disabled={busy}
                  onClick={() => changeItem(room, target, true)}
                >
                  <Trash2 />
                  确认删除
                </Button>
              </div>
            </>
          )}
          {error && <p role="alert">{error}</p>}
        </Modal>
      )}
      {dialog === "房间" && (
        <Modal title="切换房间" close={close}>
          <Directory current={id} create={() => open("新建")} />
        </Modal>
      )}
      {dialog === "新建" && <CreateRoom close={close} />}
      {dialog === "成员" && (
        <Modal title={"房间成员 · " + room.people.length} close={close}>
          {members}
          {owner &&
            (link ? (
              <>
                <p>登录后可通过链接加入，查看群聊记录和画布。重置链接不会移除已有成员。</p>
                <input
                  readOnly
                  value={link}
                  aria-label="邀请链接"
                  onFocus={(e) => e.currentTarget.select()}
                />
                <Button
                  onClick={async () => {
                    if (await copyText(link)) copy(true);
                    else alert("请选中链接手动复制");
                  }}
                >
                  <Copy />
                  {copied ? "已复制" : "复制邀请链接"}
                </Button>
                <GlassSlideToConfirm
                  onConfirm={() => getLink(true)}
                  onConfirmError={fail}
                  successLabel="已重置"
                >
                  滑动重置邀请链接
                </GlassSlideToConfirm>
              </>
            ) : (
              <Button onClick={() => getLink(false).catch(fail)}>获取邀请链接</Button>
            ))}
          {error && <p role="alert">{error}</p>}
        </Modal>
      )}
      {dialog === "便签" && (
        <Modal title="添加到画布" close={close}>
          <input
            placeholder="标题"
            aria-label="便签标题"
            maxLength={100}
            value={title}
            onChange={(e) => label(e.target.value)}
          />
          <textarea
            rows={8}
            maxLength={100000}
            placeholder="写下想法，支持 Markdown"
            aria-label="便签正文"
            value={body}
            onChange={(e) => write(e.target.value)}
          />
          <Button
            disabled={busy || !body.trim()}
            onClick={() =>
              action(() =>
                publish({ type: "note", title: title.trim() || body.trim().slice(0, 26), body }),
              )
            }
          >
            发布到画布
          </Button>
          {error && <p role="alert">{error}</p>}
        </Modal>
      )}
      {(offline || (error && !dialog)) && (
        <div role="alert" className="ccError">
          {offline || error}
        </div>
      )}
    </>
  );
}
