import { ChoiceStrip } from "./ChoiceStrip.tsx";
import { useEffect, useState, useMemo } from "react";
import type { SessionFile } from "@cocraft/protocol";
import { api, sessionFileUrl, describeError } from "../api.ts";
import { GenieSelect } from "./leibox/GenieSelect.tsx";
import { changes } from "../lib/changes.ts";
import LinkedPreview from "./LinkedPreview.tsx";
import { OfficePreview } from "./OfficePreview.tsx";
import { DocumentContent } from "./MessageAttachments.tsx";

export function versionOptions(files: SessionFile[]) {
  return files
    .map((f, i) => ({
      value: f.id,
      label: "第 " + (i + 1) + " 版" + (i === files.length - 1 ? " · 最新" : ""),
      detail:
        f.restoredFrom && files.some((x) => x.id === f.restoredFrom)
          ? "恢复自第 " + (files.findIndex((x) => x.id === f.restoredFrom) + 1) + " 版"
          : undefined,
    }))
    .reverse();
}

export function SourceDiff({
  before,
  after,
  partial = false,
  label = "源码差异",
}: {
  before: string;
  after: string;
  partial?: boolean;
  label?: string;
}) {
  const spans = useMemo(() => changes(before, after), [before, after]);
  if (!spans)
    return (
      <p role="alert" className="p-4 text-sm text-muted">
        内容或改动过多，无法标注差异。
      </p>
    );
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {partial && <p className="px-4 py-2 text-xs text-muted">仅对比预览范围内的正文。</p>}
      {!spans.length ? (
        <p className="p-4 text-sm text-muted">两版内容相同。</p>
      ) : (
        <pre
          aria-label={label}
          className="min-h-0 flex-1 overflow-auto p-4 font-mono text-[13px] leading-6 whitespace-pre-wrap wrap-anywhere select-text"
        >
          {spans.map((part, i) =>
            part.added ? (
              <ins
                key={i}
                className="bg-green-100 text-green-950 no-underline dark:bg-green-950 dark:text-green-100"
              >
                {part.value}
              </ins>
            ) : part.removed ? (
              <del key={i} className="bg-red-100 text-red-950 dark:bg-red-950 dark:text-red-100">
                {part.value}
              </del>
            ) : (
              part.value
            ),
          )}
        </pre>
      )}
    </div>
  );
}

async function read(file: SessionFile, sessionId: string, signal: AbortSignal) {
  const url = sessionFileUrl(sessionId, file.id);
  if (file.kind === "docx") {
    const part = await api.filePreview(url, 1, signal);
    if (part.kind !== "text") throw new Error("无法比较正文。");
    return part;
  }
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error("无法读取这个版本。");
  if (Number(response.headers.get("content-length")) > 50 * 1024 * 1024) {
    await response.body?.cancel();
    throw new Error("版本过大，请下载后查看。");
  }
  return { text: await response.text(), truncated: false };
}
function Pair({
  left,
  right,
  sessionId,
  source,
}: {
  left: SessionFile;
  right: SessionFile;
  sessionId: string;
  source: boolean;
}) {
  const [pair, setPair] = useState<{ text: string; truncated: boolean }[]>();
  const [error, fail] = useState("");
  const textual = ["html", "text", "docx"].includes(left.kind);
  useEffect(() => {
    if (!textual) return;
    const controller = new AbortController();
    Promise.all([left, right].map((f) => read(f, sessionId, controller.signal)))
      .then((result) => {
        if (!controller.signal.aborted) setPair(result);
      })
      .catch((e) => {
        if (!controller.signal.aborted) fail(describeError(e));
      });
    return () => controller.abort();
  }, [left.id, right.id, sessionId, textual]);
  if (error)
    return (
      <p className="p-4 text-sm text-danger" role="alert">
        {error}
      </p>
    );
  if (textual && !pair)
    return <div role="status" className="preview-loading" aria-label="正在对比" />;
  if (source && pair)
    return (
      <SourceDiff
        before={pair[0]!.text}
        after={pair[1]!.text}
        partial={pair.some((p) => p.truncated)}
      />
    );
  return (
    <div className="grid min-h-0 flex-1 grid-rows-2 divide-y divide-line @min-[640px]:grid-cols-2 @min-[640px]:grid-rows-1 @min-[640px]:divide-x @min-[640px]:divide-y-0">
      {[left, right].map((file, i) => {
        const url = sessionFileUrl(sessionId, file.id);
        return (
          <section key={file.id} className="flex min-h-0 min-w-0 flex-col overflow-auto">
            {left.name !== right.name && (
              <h3
                className="shrink-0 truncate border-b border-line px-3 py-1.5 text-xs text-muted"
                title={file.name}
              >
                {file.name}
              </h3>
            )}
            {pair ? (
              <LinkedPreview
                name={file.name}
                url={url}
                text={pair[i]!.text}
                markdown={file.kind !== "html"}
                revision={0}
                phone={false}
              />
            ) : file.kind === "xlsx" ? (
              <OfficePreview kind="xlsx" url={url} />
            ) : (
              <DocumentContent url={url} />
            )}
          </section>
        );
      })}
    </div>
  );
}
export function Comparison({
  versions: v,
}: {
  versions: { files: SessionFile[]; selected: SessionFile; sessionId: string };
}) {
  const latest = v.files.at(-1)!;
  const [ids, setIds] = useState([
    v.selected.id === latest.id ? v.files.at(-2)!.id : v.selected.id,
    latest.id,
  ]);
  const left = v.files.find((f) => f.id === ids[0]);
  const right = v.files.find((f) => f.id === ids[1]);
  const [code, showCode] = useState(false);
  if (!left || !right)
    return <p className="p-4 text-sm text-muted">版本已变化，请退出后重新选择。</p>;
  const rendered = left.kind === "html" || /\.(md|markdown)$/i.test(left.name);
  const options = versionOptions(v.files);
  return (
    <>
      <div className="viewer-tools">
        {[left, right].map((file, i) => (
          <div className="compact-select min-w-0" key={i}>
            <GenieSelect
              label={i ? "目标版本" : "基准版本"}
              options={options}
              value={file.id}
              onChange={(id) =>
                setIds((current) =>
                  current.map((value, j) => (j === i ? id : value === id ? file.id : value)),
                )
              }
            />
          </div>
        ))}
        {rendered && (
          <ChoiceStrip
            className="comparison-views ml-auto"
            label="对比方式"
            value={code ? "diff" : "preview"}
            items={[
              { id: "preview", label: "并排预览" },
              { id: "diff", label: "源码差异" },
            ]}
            onSelect={(mode) => showCode(mode === "diff")}
          />
        )}
      </div>
      {code && left.name !== right.name && (
        <p className="px-4 pt-2 text-xs wrap-anywhere text-muted">
          {left.name} → {right.name}
        </p>
      )}
      <Pair
        key={left.id + ":" + right.id}
        left={left}
        right={right}
        sessionId={v.sessionId}
        source={!rendered || code}
      />
    </>
  );
}
