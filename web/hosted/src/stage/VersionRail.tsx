import { useCallback, useEffect, useRef, useState } from "react";
import { artifactsApi, type StageView, type VersionSummary } from "../api/artifacts";
import type { Role, UserRef } from "../api/types";
import { formatRoomListTime } from "../lib/time";
import { StageAvatar } from "./StageAvatar";
import { errorMessage, useArtifact } from "./useArtifact";
import { authorName } from "./useStageDocument";
import "./stage.css";

export type VersionRailProps = {
  roomId: string;
  artifactId: string;
  role: Role;
  me: UserRef;
  onOpenStage?: (view: StageView) => void;
};

const PAGE_SIZE = 10;
const relative = new Intl.RelativeTimeFormat("zh-CN", { numeric: "always" });

function draftTime(iso: string) {
  const minutes = Math.floor(Math.max(0, Date.now() - Date.parse(iso)) / 60_000);
  if (minutes === 0) return "刚刚";
  if (minutes < 60) return relative.format(-minutes, "minute");
  if (minutes < 24 * 60) return relative.format(-Math.floor(minutes / 60), "hour");
  return formatRoomListTime(iso);
}

function useVersions(artifactId: string, headN: number | undefined) {
  const [versions, setVersions] = useState<VersionSummary[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const active = useRef<AbortController | null>(null);
  const failedBefore = useRef<number | undefined>(undefined);

  const read = useCallback(
    async (before?: number) => {
      active.current?.abort();
      const controller = new AbortController();
      active.current = controller;
      setLoading(true);
      setError("");
      try {
        const result = await artifactsApi.listVersions(
          artifactId,
          { before, limit: PAGE_SIZE },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        setVersions((current) =>
          before === undefined
            ? result.versions
            : [
                ...current,
                ...result.versions.filter((version) => !current.some(({ n }) => n === version.n)),
              ],
        );
        setHasMore(result.hasMore);
      } catch (error) {
        if (controller.signal.aborted) return;
        failedBefore.current = before;
        setError(errorMessage(error, "没能打开版本列表。"));
      } finally {
        if (active.current === controller) {
          active.current = null;
          setLoading(false);
        }
      }
    },
    [artifactId],
  );

  useEffect(() => {
    if (headN !== undefined) void read();
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [headN, read]);

  return {
    versions,
    hasMore,
    loading,
    error,
    more: () => {
      if (versions.length && !loading) void read(versions.at(-1)!.n);
    },
    retry: () => void read(failedBefore.current),
  };
}

export function VersionRail(props: VersionRailProps) {
  return <VersionRailSurface key={JSON.stringify([props.roomId, props.artifactId])} {...props} />;
}

function VersionRailSurface({ roomId, artifactId, role, me, onOpenStage }: VersionRailProps) {
  const artifact = useArtifact(roomId, artifactId);
  const { data, view } = artifact;
  const history = useVersions(artifactId, data?.head.n);
  const [section, setSection] = useState<"versions" | "drafts">("versions");
  const [confirm, setConfirm] = useState<number | null>(null);
  const canEdit = role !== "viewer" && !!data && data.role !== "viewer";
  const draftCount = data?.drafts.length ?? 0;

  function open(target: StageView) {
    setConfirm(null);
    artifact.selectView(target);
    onOpenStage?.(target);
  }

  return (
    <aside className="cc-version-rail" aria-label="版本与草稿">
      <div className="cs-rail-tabs" role="group" aria-label="记录分类">
        <button
          type="button"
          className="cs-button cs-quiet"
          aria-pressed={section === "versions"}
          onClick={() => setSection("versions")}
        >
          版本
        </button>
        <button
          type="button"
          className="cs-button cs-quiet"
          aria-pressed={section === "drafts"}
          onClick={() => setSection("drafts")}
        >
          {draftCount > 0 ? `草稿 (${draftCount})` : "草稿"}
        </button>
      </div>
      <div className="cs-rail-scroll">
        {!data &&
          (artifact.error ? (
            <div className="cs-error cs-actions" role="alert">
              {artifact.error}
              <button
                type="button"
                className="cs-button"
                onClick={() => void artifact.refresh()}
              >
                重试
              </button>
            </div>
          ) : (
            <p className="cs-rail-empty cs-caption" role="status">
              正在加载…
            </p>
          ))}
        {section === "versions" && data && (
          <>
            <ol className="cs-rail-list">
              {history.versions.map((version) => {
                const selected = view === `version:${version.n}`;
                const author = authorName(version.author, version.authorKind, version.origin);
                const isAuto = version.origin === "auto";
                const isUndo = version.origin === "undo";
                const isMerged = version.merged || version.origin === "merge";
                const isReverted = version.revertedFrom !== null;
                const hasStamps = isAuto || isUndo || isMerged || isReverted;
                return (
                  <li key={version.id}>
                    <button
                      type="button"
                      className="cs-rail-row"
                      aria-pressed={selected}
                      onClick={() => open(`version:${version.n}`)}
                    >
                      <span className="cs-version-line">
                        <strong>v{version.n}</strong>
                        {version.author && (
                          <StageAvatar id={version.author.id} name={version.author.name} />
                        )}
                        <span>{author}</span>
                      </span>
                      <span className="cs-version-detail">
                        <span>{version.message}</span>
                        <time dateTime={version.createdAt}>
                          {formatRoomListTime(version.createdAt)}
                        </time>
                      </span>
                      {hasStamps && (
                        <span className="cs-version-stamps">
                          {isAuto && <span className="cs-stamp cs-stamp--auto">自动整理</span>}
                          {isUndo && <span className="cs-stamp cs-stamp--undo">撤回</span>}
                          {isMerged && <span className="cs-stamp">合并</span>}
                          {isReverted && (
                            <span className="cs-stamp">回到 v{version.revertedFrom}</span>
                          )}
                        </span>
                      )}
                    </button>
                    {selected && canEdit && (
                      <div className="cs-rail-revert">
                        {confirm === version.n ? (
                          <>
                            <p>保存一份 v{version.n} 的内容为新版本？</p>
                            {artifact.actionError && (
                              <p role="alert" className="cs-error">
                                {artifact.actionError}
                              </p>
                            )}
                            <div className="cs-actions">
                              <button
                                type="button"
                                className="cs-button cs-danger"
                                disabled={!!artifact.action}
                                onClick={() => void artifact.revert(version.n)}
                              >
                                {artifact.action === "revert" ? "正在回退…" : "确认回到这一版"}
                              </button>
                              <button
                                type="button"
                                className="cs-button cs-quiet"
                                disabled={!!artifact.action}
                                onClick={() => setConfirm(null)}
                              >
                                取消
                              </button>
                            </div>
                          </>
                        ) : (
                          <button
                            type="button"
                            className="cs-button"
                            disabled={!!artifact.action}
                            onClick={() => setConfirm(version.n)}
                          >
                            回到这一版
                          </button>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ol>
            {history.error && (
              <div role="alert" className="cs-error cs-actions">
                {history.error}
                <button type="button" className="cs-button" onClick={history.retry}>
                  重试
                </button>
              </div>
            )}
            {history.loading && (
              <p className="cs-rail-empty cs-caption" role="status">
                正在加载版本…
              </p>
            )}
            {!history.loading && !history.error && !history.versions.length && (
              <p className="cs-rail-empty cs-caption">暂无版本</p>
            )}
            {history.hasMore && !history.error && (
              <button
                type="button"
                className="cs-button cs-quiet cs-rail-more"
                disabled={history.loading}
                onClick={history.more}
              >
                更早的版本
              </button>
            )}
          </>
        )}
        {section === "drafts" &&
          data &&
          (data.drafts.length ? (
            <ul className="cs-rail-list">
              {data.drafts.map((draft) => {
                const own = draft.userId === me.id;
                const target: StageView = own && canEdit ? "draft" : `draft:${draft.userId}`;
                return (
                  <li key={draft.userId}>
                    <button
                      type="button"
                      className="cs-rail-row"
                      aria-pressed={view === target}
                      onClick={() => open(target)}
                    >
                      <span className="cs-version-line">
                        <StageAvatar id={draft.userId} name={draft.name} />
                        <strong>
                          {draft.name}
                          {own ? "（我）" : ""}
                        </strong>
                      </span>
                      <span className="cs-version-detail">
                        <span>
                          基于 v{draft.baseN} · 改了 {draft.changed} 块
                        </span>
                        <time dateTime={draft.updatedAt}>{draftTime(draft.updatedAt)}</time>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="cs-rail-empty cs-caption">暂无草稿</p>
          ))}
      </div>
    </aside>
  );
}
