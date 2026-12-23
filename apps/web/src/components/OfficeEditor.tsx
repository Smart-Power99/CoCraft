import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api, request } from "../api.ts";
import type { SessionFile } from "@cocraft/protocol";
import { OfficePreview } from "./OfficePreview.tsx";

type Setup = { enabled: boolean; origin: string; config: object; canEdit: boolean };
type Versions = {
  sessionId: string;
  busy: boolean;
  refresh: () => void;
  open: (file: SessionFile) => void;
};

export function OfficeEditor({
  url,
  kind,
  controls,
  active,
  versions,
}: {
  url: string;
  kind: "docx" | "xlsx";
  controls: HTMLElement | null;
  active: (value: boolean) => void;
  versions?: Versions;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [setup, setSetup] = useState<Setup>();
  const [mode, setMode] = useState<"view" | "edit" | "save">("view");
  const [error, fail] = useState("");
  const [sync, setSync] = useState(false);
  const [loaded, ready] = useState(false);
  const endpoint = url + "/office";
  const latest = useRef(versions);
  useEffect(() => {
    latest.current = versions;
  }, [versions]);
  useEffect(() => {
    active(mode !== "view");
    return () => active(false);
  }, [mode, active]);
  useEffect(() => {
    if (mode === "save") return;
    const abort = new AbortController();
    request<Setup>(endpoint + (mode === "edit" ? "?edit=1" : ""), { signal: abort.signal })
      .then((data) => {
        if (!abort.signal.aborted) setSetup(data);
      })
      .catch(() => {
        if (!abort.signal.aborted) fail("暂时无法连接在线编辑器。");
      });
    return () => abort.abort();
  }, [endpoint, mode]);
  useEffect(() => {
    if (!setup?.enabled || mode === "save") return;
    const timeout = window.setTimeout(() => fail("在线编辑器加载超时。"), 45000);
    function receive(event: MessageEvent) {
      const target = frame.current?.contentWindow;
      if (!target || event.source !== target || event.origin !== setup?.origin) return;
      if (event.data === "ready") target.postMessage(setup.config, setup.origin);
      if (event.data === "loaded") {
        clearTimeout(timeout);
        ready(true);
      }
      if (event.data === "dirty" || event.data === "synced") setSync(event.data === "dirty");
      if (event.data === "failed") {
        clearTimeout(timeout);
        fail("在线编辑器遇到问题，请检查连接。");
      }
    }
    window.addEventListener("message", receive);
    return () => {
      window.removeEventListener("message", receive);
      clearTimeout(timeout);
    };
  }, [setup, mode]);
  function switchMode(next: typeof mode) {
    setSetup(undefined);
    ready(false);
    setSync(false);
    fail("");
    setMode(next);
  }
  useEffect(() => {
    if (mode !== "save") return;
    const abort = new AbortController();
    let attempts = 0;
    let timer: number;
    async function poll() {
      try {
        const { result } = await request<{ result: string }>(endpoint + "?status=1", {
          signal: abort.signal,
        });
        if (abort.signal.aborted) return;
        if (result === "unchanged") {
          switchMode("view");
          return;
        }
        if (result === "failed") throw new Error();
        if (result !== "waiting" && latest.current) {
          const { files } = await api.sessionFiles(latest.current.sessionId);
          const saved = files.find((f) => f.id === result);
          if (saved && !abort.signal.aborted) {
            latest.current.refresh();
            latest.current.open(saved);
            return;
          }
        }
        if (++attempts >= 45) throw new Error();
        timer = window.setTimeout(poll, 1000);
      } catch {
        if (!abort.signal.aborted) fail("尚未确认新版本已保存，请检查版本记录。");
      }
    }
    timer = window.setTimeout(poll, 1000);
    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, [mode, endpoint]);
  if (mode === "view" && (error || setup?.enabled === false))
    return (
      <>
        {error && (
          <p className="p-2 text-sm text-muted" role="status">
            {error}已切换到只读预览。
          </p>
        )}
        <OfficePreview kind={kind} url={url} />
      </>
    );
  return (
    <>
      {controls &&
        createPortal(
          mode === "view" ? (
            setup?.canEdit && versions && !versions.busy && loaded && (
              <button onClick={() => switchMode("edit")}>编辑</button>
            )
          ) : mode === "edit" ? (
            <button disabled={sync && !error} onClick={() => switchMode(loaded ? "save" : "view")}>
              {sync && !error ? "同步中…" : loaded ? "完成编辑" : "返回"}
            </button>
          ) : error ? (
            <button
              onClick={() => {
                versions?.refresh();
                switchMode("view");
              }}
            >
              返回预览
            </button>
          ) : null,
          controls,
        )}
      {error ? (
        <p role="alert" className="p-4 text-sm">
          {error}
        </p>
      ) : (
        !loaded && (
          <p role="status" className="p-4 text-sm text-muted">
            {mode === "save" ? "正在保存新版本…" : "正在打开文档…"}
          </p>
        )
      )}
      {setup?.enabled && (
        <iframe
          ref={frame}
          title={kind === "xlsx" ? "工作表" : "文档"}
          referrerPolicy="origin"
          className="office-frame"
          src={setup.origin + "/editor.html"}
          allow="clipboard-read; clipboard-write"
        />
      )}
    </>
  );
}
