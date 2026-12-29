import type { TextEdit } from "./edit-text.ts";
import { GenieSelect } from "../components/leibox/GenieSelect.tsx";
import { ChoiceStrip } from "../components/ChoiceStrip.tsx";
import {
  keyOf,
  kindOf,
  nameOf,
  previewSequence,
  type FileScope,
  type RoomLibrary,
  type PersonalFiles,
  type Selection,
} from "./room-library.ts";
import { WebPage } from "./WebPage.tsx";
import { useState, useEffect, useRef, useLayoutEffect } from "react";
import {
  ChevronRight,
  ChevronLeft,
  Maximize2,
  Minimize2,
  ArrowDownAZ,
  Clock3,
  Layers,
  FolderOpen,
  Folder,
  Search,
  Upload,
  X,
  LockKeyhole,
  Download,
  LocateFixed,
  Pin,
  Pencil,
  PinOff,
  Ellipsis,
} from "lucide-react";
import { fileHistory, isSessionImage } from "@cocraft/protocol";
import { sessionFileUrl } from "../api.ts";
import { Markdown } from "../components/Markdown.tsx";
import { FileMark, roomFile } from "./RoomFile.tsx";
import { FileView, RoomImage } from "./FileView.tsx";
import { route, type Controls, type Item, type Room } from "./Board.tsx";
import { Icon, Pane, Button } from "./glass.tsx";

export function RoomFiles({
  library,
  sort,
  sortBy,
  locate,
  query,
  search,
  scope,
  setScope,
  visible,
  restore,
  controls,
  room,
  personal,
  selected,
  choose,
  close,
  upload,
  busy,
}: {
  room: Room;
  library: RoomLibrary;
  sort: "recent" | "name";
  sortBy: (sort: "recent" | "name") => void;
  locate: (entry: Item) => void;
  query: string;
  search: (value: string) => void;
  scope: FileScope;
  setScope: (value: FileScope) => void;
  visible: boolean;
  restore?: string;
  controls: Controls;
  personal?: PersonalFiles;
  selected?: Selection;
  choose: (entry: Selection) => void;
  close: () => void;
  upload: () => void;
  busy: boolean;
}) {
  const q = query.trim();
  const [fold, setFold] = useState<string[]>([]);
  const [opened, openSeries] = useState<string[]>([]);
  const { groups, privateFiles, hints, replaced, revisions } = library;
  const tree = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const current = selected && keyOf(selected);
  useLayoutEffect(() => {
    if (tree.current) tree.current.scrollTop = 0;
  }, [query, scope]);
  useLayoutEffect(() => {
    if (!visible || !tree.current) return;
    if (restore && !current) {
      const row = Array.from(tree.current.querySelectorAll<HTMLButtonElement>("[data-entry]")).find(
        (b) => b.dataset.entry === restore,
      );
      (row ?? input.current)?.focus({ preventScroll: true });
      row?.scrollIntoView({ block: "nearest" });
    } else if (current)
      tree.current.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest" });
  }, [visible, restore, current]);
  const scopes: { id: FileScope; label: string }[] = [{ id: "all", label: "全部" }];
  if (library.canvas.length || scope === "canvas") scopes.push({ id: "canvas", label: "画布" });
  if (room.cards.length > library.canvas.length || scope === "removed")
    scopes.push({ id: "removed", label: "已移出" });
  if (personal?.files.length || scope === "private") scopes.push({ id: "private", label: "个人" });
  const [unfolded, unfold] = useState<Record<string, boolean>>({});
  useEffect(() => {
    unfold({});
  }, [scope, query, current, restore]);
  const total = library.shared.length + privateFiles.length;
  function clear() {
    search("");
    setScope("all");
    input.current?.focus();
  }
  function row(i: Selection, nested = false) {
    const title = nameOf(i);
    const active = !!selected && keyOf(i) === keyOf(selected);
    const byline =
      "file" in i
        ? Math.ceil(i.file.size / 1024) + " KB"
        : (library.authors.get(i.author) ?? "成员") +
          " · " +
          new Date(i.createdAt).toLocaleString("zh-CN", {
            month: "numeric",
            day: "numeric",
            hour: "2-digit",
            minute: "2-digit",
            second: nested ? "2-digit" : undefined,
          });
    const hint = hints.get(keyOf(i)) ?? byline;
    const older = "file" in i && !q ? revisions.get(i.file.id) : undefined;
    const expanded = opened.includes(keyOf(i));
    return (
      <div key={keyOf(i)}>
        <div className="rfLine">
          <button
            className="rfRow"
            data-entry={keyOf(i)}
            title={title + " · " + byline}
            aria-label={title + " · " + byline}
            aria-current={active ? "true" : undefined}
            onClick={() => choose(i)}
          >
            {!nested && <FileMark kind={kindOf(i)} title={title} />}
            <span className="rfRowText">
              <span>{nested ? byline : title}</span>
              {(!nested || hint !== byline) && <small>{hint}</small>}
            </span>
            {!("file" in i) && !i.onCanvas && (
              <small title="已移出画布">
                <PinOff aria-label="已移出画布" />
              </small>
            )}
            {"file" in i && replaced.has(i.file.id) && <small>旧版</small>}
          </button>
          {!("file" in i) && i.onCanvas && (
            <button
              className="rfMore rfLocate"
              title="在画布中定位"
              aria-label={"定位 " + title + " · " + byline}
              onClick={() => locate(i)}
            >
              <LocateFixed />
            </button>
          )}
          {older && (
            <button
              className="rfVersions"
              aria-label={title + " 的历史版本"}
              aria-expanded={expanded}
              onClick={() =>
                openSeries((prev) =>
                  expanded ? prev.filter((k) => k !== keyOf(i)) : [...prev, keyOf(i)],
                )
              }
            >
              v{older.length + 1}
              <ChevronRight className={expanded ? "rotate-90" : ""} />
            </button>
          )}
          {!("file" in i) && controls.allowed(i) && (
            <button
              className="rfMore"
              aria-label={"管理 " + title}
              title="管理房间内容"
              onClick={() => controls.manage(i)}
            >
              <Ellipsis />
            </button>
          )}
        </div>
        {expanded && older && personal && (
          <div className="rfHistory">
            {older.map((file, n) => (
              <button
                key={file.id}
                data-entry={keyOf({ sessionId: personal.sessionId, file })}
                aria-current={
                  selected && keyOf(selected) === keyOf({ sessionId: personal.sessionId, file })
                    ? "true"
                    : undefined
                }
                onClick={() => choose({ sessionId: personal.sessionId, file })}
              >
                <small>v{older.length - n}</small>
                <span className="truncate">{file.name}</span>
                <small>{Math.ceil(file.size / 1024)} KB</small>
              </button>
            ))}
          </div>
        )}
      </div>
    );
  }
  function folder(name: string, filtered: Selection[], locked = false) {
    if (!filtered.length) return null;
    const expanded = !fold.includes(name);
    return (
      <section key={name}>
        <button
          className="rfFolder"
          aria-expanded={expanded}
          onClick={() =>
            setFold((prev) =>
              prev.includes(name) ? prev.filter((n) => n !== name) : [...prev, name],
            )
          }
        >
          <ChevronRight className={expanded ? "rotate-90" : ""} />
          {locked ? (
            <LockKeyhole />
          ) : expanded ? (
            <FolderOpen className="treeFolder" />
          ) : (
            <Folder className="treeFolder" />
          )}
          <span>{name}</span>
          <small>{filtered.length}</small>
        </button>
        {expanded &&
          (locked
            ? filtered.map((i) => row(i))
            : library.stacks.get(name)?.map((stack) => {
                const head = stack[0]!;
                if (stack.length === 1) return row(head);
                const key = JSON.stringify([head.kind, head.title]);
                const active = stack.some((item) => item.id === (current ?? restore));
                const reveal = unfolded[key] ?? (active || !!q);
                return (
                  <div key={key} className="rfStack">
                    <button
                      className="rfBundle"
                      aria-expanded={reveal}
                      onClick={() => unfold((prev) => ({ ...prev, [key]: !reveal }))}
                    >
                      <FileMark kind={head.kind} title={head.title} />
                      <span className="rfRowText">
                        <span>{head.title}</span>
                        <small>
                          <Layers />
                          同名文件 · {stack.length} 份
                        </small>
                      </span>
                      <ChevronRight className={reveal ? "rotate-90" : ""} />
                    </button>
                    {reveal && <div className="rfCopies">{stack.map((i) => row(i, true))}</div>}
                  </div>
                );
              }))}
      </section>
    );
  }
  const shared = [...groups].map(([name, entries]) => folder(name, entries)).filter(Boolean);
  const mine = folder("个人 · 仅自己可见", privateFiles, true);
  return (
    <Pane tint={0.91} className="rfPanel">
      <aside
        aria-label="房间文件"
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.defaultPrevented || e.key !== "Escape") return;
          e.preventDefault();
          e.stopPropagation();
          if (query) search("");
          else if (scope !== "all") setScope("all");
          else close();
        }}
      >
        <div className="bar">
          <strong>房间文件</strong>
          <small className="rfCount" role="status">
            {total} 项
          </small>
          <div className="rfActions">
            <Icon
              label={sort === "recent" ? "按名称排序" : "按最新排序"}
              act={() => sortBy(sort === "recent" ? "name" : "recent")}
            >
              {sort === "recent" ? <ArrowDownAZ /> : <Clock3 />}
            </Icon>
            <Icon label="上传到房间" disabled={busy} act={upload}>
              <Upload />
            </Icon>
            <Icon label="关闭文件栏" act={close}>
              <X />
            </Icon>
          </div>
        </div>
        <div className="rfSearch">
          <Search />
          <input
            type="search"
            placeholder="文件名、成员或便签内容"
            ref={input}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.key !== "Enter") return;
              const first = library.shared[0] ?? privateFiles[0];
              setFold([]);
              if (first) {
                e.preventDefault();
                choose(first);
              }
            }}
            aria-label="搜索文件"
            value={query}
            onChange={(e) => {
              search(e.target.value);
              setFold([]);
            }}
          />
          {query && (
            <button
              aria-label="清除搜索"
              onClick={() => {
                search("");
                input.current?.focus();
              }}
            >
              <X />
            </button>
          )}
        </div>
        {(scopes.length > 2 || scope !== "all") && (
          <ChoiceStrip
            label="文件范围"
            className="rfScopes"
            wrap
            value={scope}
            items={scopes}
            onSelect={(v) => {
              setScope(v);
              setFold([]);
            }}
          />
        )}
        <div
          className="rfTree"
          ref={tree}
          onKeyDown={(e) => {
            if (e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
            const rows = Array.from(
              e.currentTarget.querySelectorAll<HTMLButtonElement>(
                ".rfFolder,.rfRow,.rfBundle,.rfHistory button",
              ),
            );
            const button = e.target as HTMLButtonElement;
            const index = rows.indexOf(button);
            if (index < 0) return;
            if (e.key === "ArrowUp" || e.key === "ArrowDown") {
              e.preventDefault();
              rows[index + (e.key === "ArrowDown" ? 1 : -1)]?.focus();
            } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
              e.preventDefault();
              if (
                button.hasAttribute("aria-expanded") &&
                (button.getAttribute("aria-expanded") === "true") === (e.key === "ArrowLeft")
              )
                button.click();
              else if (e.key === "ArrowLeft")
                button.closest("section")?.querySelector<HTMLButtonElement>(".rfFolder")?.focus();
              else if (button.hasAttribute("aria-expanded")) rows[index + 1]?.focus();
            }
          }}
        >
          {shared.length > 0 && <>{shared}</>}
          {!q && scope === "all" && !room.cards.length && !mine && (
            <div className="rfEmpty">
              <FolderOpen />
              <p>还没有共享文件</p>
              <button disabled={busy} onClick={upload}>
                上传文件
              </button>
            </div>
          )}
          {mine && <div className="rfPrivate">{mine}</div>}
          {(q || scope !== "all") && !total && (
            <div className="rfEmpty">
              <Search />
              <p>{q ? "没有匹配的文件" : "此范围内暂无文件"}</p>
              <button onClick={clear}>查看全部文件</button>
            </div>
          )}
        </div>
      </aside>
    </Pane>
  );
}

export function RoomPreview({
  note,
  library,
  fromFiles,
  personal,
  choose,
  start,
  edit,
  controls,
  room,
  entry,
  close,
  locate,
  reuse,
  share,
  busy,
}: {
  room: Room;
  controls: Controls;
  library: RoomLibrary;
  fromFiles: boolean;
  entry: Selection;
  note: (text: string) => void;
  start: boolean;
  personal?: PersonalFiles;
  choose: (entry: Selection) => void;
  edit: (item: Selection, quick?: TextEdit) => void;
  close: () => void;
  locate: (item: Item) => void;
  reuse: (text: string, source?: File) => void;
  share: (session: string, id: string) => void;
  busy: boolean;
}) {
  const [wide, expand] = useState(false);
  const title = nameOf(entry),
    kind = kindOf(entry),
    privateFile = "file" in entry;
  const url = privateFile ? sessionFileUrl(entry.sessionId, entry.file.id) : route(room, entry);
  const versions =
    privateFile && personal?.sessionId === entry.sessionId
      ? fileHistory(personal.files, entry.file.id)
      : [];
  const { type } = roomFile(kind, title);
  const body = privateFile ? "" : entry.body;
  const author = !privateFile && room.people.find((person) => person.id === entry.author);
  const sequence = previewSequence(library, entry, fromFiles);
  const header = useRef<HTMLDivElement>(null);
  const [tools, setTools] = useState<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    header.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    function navigate(e: KeyboardEvent) {
      if (
        e.isComposing ||
        e.defaultPrevented ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        e.shiftKey ||
        document.querySelector('dialog[open],[role="dialog"],[role="listbox"]')
      )
        return;
      if (
        e.target !== document.body &&
        (!(e.target instanceof Element) ||
          !e.target.closest(".rfPreview") ||
          e.target.closest("input,textarea,select,[contenteditable=true],[role=combobox]"))
      )
        return;
      if (!header.current || getComputedStyle(header.current).visibility === "hidden") return;
      if (e.key === "Escape") {
        if (header.current?.querySelector("details[open]")) return;
        e.preventDefault();
        close();
      } else if (sequence && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
        e.preventDefault();
        choose(e.key === "ArrowLeft" ? sequence.previous : sequence.next);
      }
    }
    window.addEventListener("keydown", navigate, true);
    return () => window.removeEventListener("keydown", navigate, true);
  }, [choose, close, sequence]);
  return (
    <Pane tint={0.97} className={"rfPreview" + (wide ? " rfWide" : "")}>
      <div className="bar rfReaderHead" ref={header} tabIndex={-1} aria-label="文件预览">
        <div className="rfTitle" aria-live="polite">
          <strong
            title={
              title +
              " · " +
              (privateFile
                ? "仅自己可见"
                : (author ? author.name + " · " : "") +
                  new Date(entry.createdAt).toLocaleString("zh-CN"))
            }
          >
            {title}
          </strong>
        </div>
        <div className="readerTools" ref={setTools} />
        {sequence && (
          <Pane
            tint={0.92}
            className="rfStep rounded-full"
            role="group"
            aria-label={fromFiles ? "浏览文件列表" : "浏览画布作品"}
          >
            <Icon label="上一个文件" act={() => choose(sequence.previous)}>
              <ChevronLeft />
            </Icon>
            <span aria-live="polite">
              {sequence.index + 1} / {sequence.total}
            </span>
            <Icon label="下一个文件" act={() => choose(sequence.next)}>
              <ChevronRight />
            </Icon>
          </Pane>
        )}
        <details
          className="readerMore"
          onPointerDown={(e) => {
            if ((e.target as Element).closest("button,a")) e.preventDefault();
          }}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false;
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              e.currentTarget.open = false;
            }
          }}
        >
          <summary title="文件操作" aria-label="文件操作">
            <Ellipsis />
          </summary>
          <div
            className="rfFooter"
            onClick={(e) => {
              if ((e.target as Element).closest("button,a"))
                e.currentTarget.closest("details")!.open = false;
            }}
          >
            {privateFile ? (
              <Button
                size="sm"
                disabled={busy}
                onClick={() => share(entry.sessionId, entry.file.id)}
              >
                <Pin />
                共享到画布
              </Button>
            ) : !entry.onCanvas ? (
              <small>已移出画布</small>
            ) : (
              <Button size="sm" onClick={() => locate(entry)}>
                <LocateFixed />
                在画布中定位
              </Button>
            )}
            {(privateFile || controls.allowed(entry)) && (
              <Button size="sm" disabled={busy} onClick={() => edit(entry)}>
                <Pencil />
                {!kind || kind === "html" || kind === "text" ? "编辑" : "替换文件"}
              </Button>
            )}
            {!privateFile && controls.allowed(entry) && (
              <Button
                aria-label="管理"
                title="管理"
                size="sm"
                disabled={busy}
                onClick={() => controls.manage(entry)}
              >
                <Ellipsis />
                <span className="rfManageText">管理</span>
              </Button>
            )}
            {!kind && (
              <Button size="sm" onClick={() => reuse(body)}>
                带入 AI 对话
              </Button>
            )}
            <a
              className="ccLink"
              aria-label="下载"
              title="下载"
              href={kind ? url : "data:text/markdown;charset=utf-8," + encodeURIComponent(body)}
              download={kind ? title : title + ".md"}
            >
              <Download />
              <span>下载</span>
            </a>
          </div>
        </details>
        <Icon label={wide ? "退出放大" : "放大预览"} act={() => expand(!wide)}>
          {wide ? <Minimize2 /> : <Maximize2 />}
        </Icon>
        <Icon label="关闭预览" act={close}>
          <X />
        </Icon>
      </div>
      {privateFile && versions.length > 1 && (
        <div className="compact-select max-w-[55%]">
          <GenieSelect
            label="切换文件版本"
            value={entry.file.id}
            onChange={(id) => {
              const file = versions.find((f) => f.id === id);
              if (file) choose({ sessionId: entry.sessionId, file });
            }}
            options={versions.map((file, n) => ({
              value: file.id,
              label: "第 " + (n + 1) + " 版" + (n === versions.length - 1 ? " · 最新" : ""),
            }))}
          />
        </div>
      )}
      <div className="ccRead" data-format={type} key={url + (privateFile ? "" : entry.version)}>
        {!kind ? (
          <Markdown text={body} />
        ) : isSessionImage(kind) ? (
          <RoomImage src={url} alt={title} preview />
        ) : kind === "html" ? (
          <WebPage
            tools={tools}
            url={url}
            interactive
            start={start}
            name={title}
            quick={
              privateFile || controls.allowed(entry) ? (value) => edit(entry, value) : undefined
            }
            reuse={(text, file) => {
              expand(false);
              reuse(text, file);
            }}
            note={note}
          />
        ) : (
          <FileView format={type} url={url + (privateFile ? "/preview" : "")} />
        )}
      </div>
    </Pane>
  );
}
