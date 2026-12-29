import { replaceText, type TextEdit } from "./edit-text.ts";
import { useEffect, useState } from "react";
import { Pencil, Eye, Upload } from "lucide-react";
import { sessionFileKind } from "@cocraft/protocol";
import { api, describeError, request, sendJson, sessionFileUrl } from "../api.ts";
import { generateClientId } from "../lib/id.ts";
import { Markdown } from "../components/Markdown.tsx";
import { Button, Modal } from "./glass.tsx";
import { route, type Room, type Item } from "./Board.tsx";
import type { Selection } from "./room-library.ts";
import { StaticPage } from "./WebPage.tsx";

function LivePage({ draft }: { draft: string }) {
  const [html, update] = useState(draft);
  useEffect(() => {
    const timer = window.setTimeout(() => update(draft), 300);
    return () => window.clearTimeout(timer);
  }, [draft]);
  return (
    <div className="ccRead">
      <StaticPage html={html} />
    </div>
  );
}

export function RoomEditor({
  room,
  entry,
  close,
  saved,
  quick,
}: {
  room: Room;
  entry: Selection;
  quick?: TextEdit;
  close: () => void;
  saved: (selection: Selection) => void;
}) {
  const [wide, setWide] = useState(() => window.matchMedia("(min-width: 960px)").matches);
  useEffect(() => {
    const screen = window.matchMedia("(min-width: 960px)");
    const resize = () => setWide(screen.matches);
    screen.addEventListener("change", resize);
    return () => screen.removeEventListener("change", resize);
  }, []);
  const personal = "file" in entry;
  const name = personal ? entry.file.name : entry.title,
    kind = personal ? entry.file.kind : entry.kind;
  const inline = !kind || kind === "text" || kind === "html";
  const url = personal ? sessionFileUrl(entry.sessionId, entry.file.id) : route(room, entry);
  const [title, setTitle] = useState(name),
    [initial, setInitial] = useState<string>(),
    [draft, write] = useState(""),
    [preview, toggle] = useState(false),
    [file, replace] = useState<File>(),
    [error, fail] = useState(""),
    [saving, wait] = useState(false);
  const [value, change] = useState(quick?.text ?? "");
  const dirty = !!file || (initial !== undefined && (initial !== draft || title !== name));
  const stale = !personal && room.cards.find((i) => i.id === entry.id)?.version !== entry.version;
  useEffect(() => {
    if (quick) {
      setInitial(quick.html);
      write(quick.html);
      return;
    }
    if (!kind && !personal) {
      setInitial(entry.body);
      write(entry.body);
      return;
    }
    if (!inline) return;
    const ctrl = new AbortController();
    fetch(url, { signal: ctrl.signal, cache: "no-store" })
      .then(async (r) => {
        if (!r.ok) throw new Error("读取文件失败，请关闭后重试。");
        const raw = await r.text();
        if (!ctrl.signal.aborted) {
          setInitial(raw);
          write(raw);
        }
      })
      .catch((e) => {
        if (!ctrl.signal.aborted) fail(describeError(e));
      });
    return () => ctrl.abort();
  }, [entry, url, kind, personal, inline, quick]);
  useEffect(() => {
    if (!dirty) return;
    function warn(e: BeforeUnloadEvent) {
      e.preventDefault();
      e.returnValue = true;
    }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  function cancel() {
    if (!saving && (!dirty || confirm("放弃尚未保存的修改？"))) close();
  }
  async function save() {
    if (saving || stale || !dirty) return;
    wait(true);
    fail("");
    try {
      if (!kind && !personal) {
        saved(
          await request<Item>(
            url + "/content",
            sendJson("PUT", { version: entry.version, title, body: draft }),
          ),
        );
        return;
      }
      const source =
        file ?? new File([draft], name, { type: kind === "html" ? "text/html" : "text/plain" });
      if (personal) {
        const copy = await api.uploadFile(
          entry.sessionId,
          generateClientId(),
          new File([source], name, { type: source.type }),
          kind === "text",
          true,
        );
        saved({ sessionId: entry.sessionId, file: copy });
        return;
      }
      const session = await api.createSession();
      let result: Item;
      try {
        const uploaded = await api.uploadFile(
          session.id,
          generateClientId(),
          source,
          kind === "text",
        );
        if (uploaded.kind !== kind) throw new Error("请使用相同格式的文件。");
        result = await request<Item>(
          url + "/content",
          sendJson("PUT", { version: entry.version, session: session.id, file: uploaded.id }),
        );
      } finally {
        await api.deleteSession(session.id);
      }
      saved(result);
    } catch (e) {
      fail(describeError(e));
      wait(false);
    }
  }
  return (
    <Modal close={cancel} title={quick ? "修改文字" : inline ? "编辑内容" : "替换文件"}>
      <div
        className="ccEditor"
        data-quick={!!quick || undefined}
        data-web={(!quick && kind === "html") || undefined}
      >
        {!kind ? (
          <input
            aria-label="便签标题"
            maxLength={100}
            value={title}
            disabled={saving}
            onChange={(e) => setTitle(e.target.value)}
          />
        ) : (
          <b className="truncate">{name}</b>
        )}
        {inline ? (
          initial === undefined ? (
            !error && <p>正在读取全文…</p>
          ) : quick ? (
            <>
              <textarea
                aria-label="新文字"
                autoFocus
                onFocus={(e) => e.target.select()}
                disabled={saving}
                value={value}
                onChange={(e) => {
                  change(e.target.value);
                  write(replaceText(quick, e.target.value));
                }}
              />
              <LivePage draft={draft} />
            </>
          ) : preview ? (
            <div className="ccRead">
              {kind === "html" ? (
                <StaticPage html={draft} />
              ) : !kind || /\.md(x|own)?$/i.test(name) ? (
                <Markdown text={draft} />
              ) : (
                <pre>{draft}</pre>
              )}
            </div>
          ) : (
            <div className={kind === "html" && wide ? "ccSplitEdit" : "ccSingleEdit"}>
              <textarea
                aria-label="编辑正文"
                disabled={saving}
                spellCheck={false}
                maxLength={kind ? undefined : 100000}
                value={draft}
                onChange={(e) => write(e.target.value)}
              />
              {kind === "html" && wide && <LivePage draft={draft} />}
            </div>
          )
        ) : (
          <>
            <a className="ccLink" href={url} download={name}>
              下载原件
            </a>
            <label>
              <Upload /> {file?.name || "选择编辑后的同格式文件"}
              <input
                aria-label="选择替换文件"
                type="file"
                disabled={saving}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (!f) return;
                  if (sessionFileKind(f.name, f.type) !== kind) {
                    fail("文件格式不匹配，请重新选择。");
                    replace(undefined);
                    return;
                  }
                  replace(f);
                  fail("");
                }}
              />
            </label>
          </>
        )}
        {stale ? (
          <p role="alert">内容已被修改或删除。请先保留草稿，再重新打开最新版本。</p>
        ) : (
          <small>
            {personal ? "另存为私人副本，原件保留。" : "保存后，所有房间成员都将看到修改。"}
          </small>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="bar">
          {quick ? (
            <Button
              size="sm"
              disabled={saving || !dirty}
              onClick={() => {
                change(quick.text);
                write(quick.html);
              }}
            >
              还原文字
            </Button>
          ) : inline && initial !== undefined ? (
            <Button size="sm" onClick={() => toggle(!preview)}>
              {preview ? <Pencil /> : <Eye />}
              {preview ? "继续编辑" : kind === "html" && wide ? "放大预览" : "预览"}
            </Button>
          ) : (
            <span />
          )}
          {stale && inline ? (
            <a
              className="ccLink"
              download={kind ? name : title + ".md"}
              href={"data:text/plain;charset=utf-8," + encodeURIComponent(draft)}
            >
              下载草稿
            </a>
          ) : (
            <Button
              disabled={
                (!!quick && !value.trim()) ||
                !dirty ||
                saving ||
                stale ||
                !title.trim() ||
                (inline && !draft.trim())
              }
              className="ccInvite bg-fg text-panel"
              material="tinted"
              onClick={save}
            >
              {saving ? "保存中…" : personal ? "另存副本" : "保存修改"}
            </Button>
          )}
        </div>
      </div>
    </Modal>
  );
}
