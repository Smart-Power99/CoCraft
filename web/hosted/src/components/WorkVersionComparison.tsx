import { useEffect, useState } from "react";
import { api } from "../api/client";
import type { RoomWork, RoomWorkVersion } from "../api/types";
import { compareMarkdownLines, stripLeadingTitle } from "../lib/markdownBlocks";
import { formatConfirmTime } from "../lib/time";
import { formatErrorMessage } from "../lib/validation";
import { ImageCompare } from "./bencho-image-compare/ImageCompare";
import { getWorkArtwork, WorkPreview } from "./WorkPreview";

type VersionText = Pick<RoomWork, "id" | "text" | "title" | "artifact">;

type Comparison =
  | { status: "ready"; diff: ReturnType<typeof compareMarkdownLines> }
  | { status: "preview"; before: VersionText; after: VersionText }
  | { status: "failed"; message: string };

export function WorkVersionComparison({ roomId, work, versions }: {
  roomId: string;
  work: RoomWork;
  versions: RoomWorkVersion[];
}) {
  const [baseId, setBaseId] = useState(() =>
    versions.find(version => version.id === work.baseId)?.id
    ?? versions.find(version => version.adopted && version.id !== work.id)?.id
    ?? versions.find(version => version.id !== work.id)!.id);
  const [targetId, setTargetId] = useState(work.id);
  const [retry, setRetry] = useState(0);
  const [overlayKey, setOverlayKey] = useState<string>();
  const [failedOverlayKey, setFailedOverlayKey] = useState<string>();
  const [loaded, setLoaded] = useState<{ key: string; comparison: Comparison }>();
  const { id: currentId, text: currentText, title: currentTitle, artifact: currentArtifact } = work;
  const key = `${baseId}:${targetId}:${retry}`;
  const comparison = loaded?.key === key ? loaded.comparison : undefined;
  const beforeImage = comparison?.status === "preview" ? getWorkArtwork(comparison.before.text, comparison.before.artifact?.mimeType) : null;
  const afterImage = comparison?.status === "preview" ? getWorkArtwork(comparison.after.text, comparison.after.artifact?.mimeType) : null;
  const canOverlay = beforeImage?.kind === "image" && beforeImage.url.startsWith("/api/image-assets/")
    && afterImage?.kind === "image" && afterImage.url.startsWith("/api/image-assets/");
  const showOverlay = canOverlay && overlayKey === key && failedOverlayKey !== key;

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    function loadVersion(id: string): Promise<VersionText> {
      return id === currentId
        ? Promise.resolve({ id: currentId, text: currentText, title: currentTitle, artifact: currentArtifact })
        : api.getWork(roomId, id, signal);
    }
    Promise.all([loadVersion(baseId), loadVersion(targetId)]).then(([before, after]) => {
      if (signal.aborted) return;
      const comparison: Comparison = getWorkArtwork(before.text, before.artifact?.mimeType) || getWorkArtwork(after.text, after.artifact?.mimeType)
        ? { status: "preview", before, after }
        : { status: "ready", diff: compareMarkdownLines(before.text, after.text) };
      setLoaded({ key, comparison });
    }).catch(error => {
      if (!signal.aborted) setLoaded({ key, comparison: { status: "failed", message: formatErrorMessage(error) } });
    });
    return () => controller.abort();
  }, [roomId, currentId, currentText, currentTitle, currentArtifact, baseId, targetId, key]);

  function versionOptions(otherId: string) {
    const options = versions.map((version, index) => {
      const label = [
        `v${versions.length - index}`,
        version.origin === "auto" ? "AI 总结" : version.author,
        formatConfirmTime(version.createdAt),
        version.adopted ? "当前采用" : "",
      ].filter(Boolean).join(" · ");
      return <option key={version.id} value={version.id} disabled={version.id === otherId}>{label}</option>;
    });
    if (!versions.some(version => version.id === currentId)) {
      options.push(<option key={currentId} value={currentId} disabled={currentId === otherId}>当前查看版</option>);
    }
    return options;
  }

  return <section className="work-comparison" id="work-version-comparison" aria-label="作品版本对比">
    <div className="work-comparison__columns">
      <label>基准版本
        <select className="input" value={baseId} onChange={event => { setBaseId(event.target.value); setOverlayKey(undefined); setFailedOverlayKey(undefined); }}>
          {versionOptions(targetId)}
        </select>
      </label>
      <label>目标版本
        <select className="input" value={targetId} onChange={event => { setTargetId(event.target.value); setOverlayKey(undefined); setFailedOverlayKey(undefined); }}>
          {versionOptions(baseId)}
        </select>
      </label>
    </div>
    {!comparison && <p role="status" className="loading-line">正在读取版本差异…</p>}
    {comparison?.status === "failed" && <p role="alert" className="room-create__err">
      {comparison.message}{" "}
      <button type="button" className="btn-link btn-link--compact" onClick={() => setRetry(value => value + 1)}>重试</button>
    </p>}
    {canOverlay && <button type="button" className="btn btn--secondary btn--compact" aria-expanded={showOverlay}
      onClick={() => { setOverlayKey(showOverlay ? undefined : key); setFailedOverlayKey(undefined); }}>
      {showOverlay ? "返回并排预览" : "叠图比较"}
    </button>}
    {failedOverlayKey === key && <p className="field-error" role="alert">图片暂时无法叠图比较，已返回并排预览。</p>}
    {comparison?.status === "preview" && (showOverlay
      ? <ImageCompare key={key}
        before={{ url: beforeImage.url, title: comparison.before.title }}
        after={{ url: afterImage.url, title: comparison.after.title }}
        onUnavailable={() => setFailedOverlayKey(key)} />
      : <div className="work-comparison__columns work-comparison__previews">
      <section aria-label="基准版预览">
        <h4>基准版 · {comparison.before.title}</h4>
        <WorkPreview key={comparison.before.id} text={stripLeadingTitle(comparison.before.text, comparison.before.title)} mimeType={comparison.before.artifact?.mimeType} />
      </section>
      <section aria-label="目标版预览">
        <h4>目标版 · {comparison.after.title}</h4>
        <WorkPreview key={comparison.after.id} text={stripLeadingTitle(comparison.after.text, comparison.after.title)} mimeType={comparison.after.artifact?.mimeType} />
      </section>
    </div>)}
    {comparison?.status === "ready" && <>
      <p role="status" className="work-comparison__status">{comparison.diff.grouped
        ? "内容较长，集中显示发生改动的范围。"
        : comparison.diff.changes.length ? `共 ${comparison.diff.changes.length} 处变更` : "这两个版本的正文相同。"}</p>
      {comparison.diff.changes.length > 0 && <ol className="work-comparison__changes" aria-label="正文变化">
        {comparison.diff.changes.map(change => <li key={`${change.beforeLine}:${change.afterLine}`}>
          <h4>{change.before.length && change.after.length ? "修改" : change.after.length ? "新增" : "删除"}</h4>
          <div className="work-comparison__columns">
            {change.before.length > 0 && <div className="work-comparison__before">
              <span>基准版 · 第 {change.beforeLine} 行</span>
              <pre>{change.before.join("\n") || " "}</pre>
            </div>}
            {change.after.length > 0 && <div className="work-comparison__after">
              <span>目标版 · 第 {change.afterLine} 行</span>
              <pre>{change.after.join("\n") || " "}</pre>
            </div>}
          </div>
        </li>)}
      </ol>}
    </>}
  </section>;
}
