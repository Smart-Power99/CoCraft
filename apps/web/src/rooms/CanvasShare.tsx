import { useMemo, useState, useRef, useEffect } from "react";
import { isSessionImage, sessionFileMaxBytes, sessionFileMaxMiB } from "@cocraft/protocol";
import { UsersRound, Pin, FileCheck2, PencilLine, CodeXml, Eye } from "lucide-react";
import { ChoiceStrip } from "../components/ChoiceStrip.tsx";
import { compileArtifact } from "../components/Artifact.tsx";
import { Markdown } from "../components/Markdown.tsx";
import { describeError, sessionFileUrl } from "../api.ts";
import { generateClientId } from "../lib/id.ts";
import { FileMark, roomFile } from "./RoomFile.tsx";
import { Modal, Button, Icon } from "./glass.tsx";
import { StaticPage, WebPage } from "./WebPage.tsx";
import { FileView, RoomImage } from "./FileView.tsx";
import { canvasSnapshot, type CanvasSource } from "./canvas-share.ts";

export function CanvasShare({
  source,
  roomName,
  close,
  publish,
}: {
  source: CanvasSource;
  roomName: string;
  close: () => void;
  publish: (value: File | { session: string; file: string }, publishId: string) => Promise<void>;
}) {
  const [modified, choose] = useState(source.draft !== undefined);
  const [busy, wait] = useState(false);
  const [error, fail] = useState("");
  const [raw, showRaw] = useState(false);
  const [keys] = useState(() => ({ edited: generateClientId(), original: generateClientId() }));
  const sending = useRef(false);
  const copy = useMemo(() => canvasSnapshot(source, modified), [source, modified]);
  const { kind, name } = copy;
  const { type, label } = roomFile(kind, name);
  const url = copy.ref && sessionFileUrl(copy.ref.session, copy.ref.file);
  const empty = copy.text !== undefined && !copy.text.trim();
  const [render, setRender] = useState<{ copy: typeof copy; html?: string; error?: string }>();
  useEffect(() => {
    if (!copy.compile || empty) return;
    let active = true;
    void compileArtifact(copy.text, copy.compile === "diagram").then(
      (html) => {
        if (active) setRender({ copy, html });
      },
      (err) => {
        if (active) setRender({ copy, error: "无法生成独立网页，" + describeError(err) });
      },
    );
    return () => {
      active = false;
    };
  }, [copy, empty]);
  const built = render?.copy === copy ? render : undefined;
  const disabled = busy || empty || !!(copy.compile && !built?.html);
  const canToggle =
    copy.text !== undefined &&
    !empty &&
    (kind === "html" || type === "markdown") &&
    copy.compile !== "react";
  const interactive = copy.compile === "react";
  const webPage = kind === "html" && !raw && !interactive;
  async function submit() {
    if (sending.current || disabled) return;
    sending.current = true;
    wait(true);
    fail("");
    try {
      const key = modified ? keys.edited : keys.original;
      if (copy.ref) await publish(copy.ref, key);
      else {
        const data = built?.html ?? copy.text;
        const file = new File([data], name, { type: kind === "html" ? "text/html" : "text/plain" });
        if (file.size > sessionFileMaxBytes)
          throw new Error("文件超过 " + sessionFileMaxMiB + " MB，请缩小后再发布。");
        await publish(file, key);
      }
      source.onPublished?.();
      close();
    } catch (e) {
      fail(
        e instanceof TypeError || (e instanceof DOMException && e.name === "TimeoutError")
          ? "未确认发布结果，可重试同一版本。"
          : describeError(e),
      );
      sending.current = false;
      wait(false);
    }
  }
  const version = source.inline ? "原版" : "原文件";
  return (
    <Modal
      title="共享到画布"
      close={() => {
        if (!sending.current) close();
      }}
    >
      <div className="ccShare">
        <div className="ccShareDestination">
          <UsersRound size={15} />
          <b title={roomName}>{roomName}</b>
          <span>全体成员可见</span>
        </div>
        {source.draft !== undefined && (
          <ChoiceStrip
            label="发布版本"
            className="ccTabs"
            wrap
            disabled={busy}
            value={modified ? "edited" : "original"}
            onSelect={(value) => {
              choose(value === "edited");
              fail("");
            }}
            items={[
              { id: "edited", label: "本地修改版", icon: <PencilLine size={14} /> },
              { id: "original", label: version, icon: <FileCheck2 size={14} /> },
            ]}
          />
        )}
        <div className="ccShareCard">
          <div className="ccShareFile">
            <FileMark kind={kind} title={name} />
            <div>
              <b title={name}>{name}</b>
              <small>
                {copy.compile === "react"
                  ? "React · 独立网页"
                  : copy.compile === "diagram"
                    ? "Mermaid · 独立网页"
                    : label}
                {!source.inline && source.version && " · " + source.version}
                {copy.size && " · " + Math.ceil(copy.size / 1024) + " KB"}
              </small>
            </div>
            {canToggle && (
              <Icon label={raw ? "查看内容" : "查看源码"} act={() => showRaw(!raw)}>
                {raw ? <Eye /> : <CodeXml />}
              </Icon>
            )}
          </div>
          <div
            className="ccShareContent"
            key={(modified ? "edited" : "original") + raw}
            data-format={type}
            data-web={webPage || undefined}
          >
            {empty ? (
              <p role="alert">当前内容为空，请返回编辑。</p>
            ) : url ? (
              isSessionImage(kind) ? (
                <RoomImage src={url} alt={name} />
              ) : kind === "html" ? (
                <WebPage url={url} />
              ) : (
                <FileView format={type} url={url + "/preview"} />
              )
            ) : raw || interactive ? (
              <pre>{copy.text}</pre>
            ) : copy.compile && !built ? (
              <p role="status">正在准备图表…</p>
            ) : built?.error ? (
              <pre>{copy.text}</pre>
            ) : kind === "html" ? (
              <StaticPage html={built?.html ?? copy.text!} />
            ) : type === "markdown" ? (
              <Markdown text={copy.text!} image={(ref) => ({ ref })} />
            ) : (
              <pre>{copy.text}</pre>
            )}
          </div>
        </div>
        <p className="ccShareHint">
          仅共享这份副本，修改不会同步。
          {copy.compile === "react"
            ? "成员需点击运行才能查看交互效果。"
            : kind === "html" || type === "markdown"
              ? "不附带其他文件。"
              : ""}
        </p>
        {(error || built?.error) && <p role="alert">{error || built?.error}</p>}
        <div className="ccShareActions">
          <Button size="sm" disabled={busy} onClick={close}>
            取消
          </Button>
          <Button
            size="sm"
            material="tinted"
            className="ccInvite bg-fg text-panel"
            disabled={disabled}
            onClick={() => void submit()}
          >
            <Pin />
            {busy ? "正在发布…" : error ? "重试发布" : "发布到画布"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
