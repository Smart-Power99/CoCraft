import { candidateLabels } from "../api/types";
import { useEffect, useMemo, useState } from "react";
import { api } from "../api/client";
import type { RoomWork } from "../api/types";
import { formatConfirmTime } from "../lib/time";

function readIds(key: string): string[] {
  const raw = window.localStorage.getItem(key);
  try {
    const value: unknown = JSON.parse(raw ?? "[]");
    return Array.isArray(value) ? [...new Set(value.filter((id): id is string => typeof id === "string"))] : [];
  } catch {
    return [];
  }
}

export function useWorkFavorites(roomId: string, memberId: string) {
  const key = `cocraft.work-favorites.${memberId}.${roomId}`;
  const [state, setState] = useState<{ key: string; ids: string[] }>(() => {
    try { return { key, ids: readIds(key) }; }
    catch { return { key, ids: [] }; }
  });

  useEffect(() => {
    function sync(event?: StorageEvent) {
      if (event && event.key !== null && event.key !== key) return;
      try { setState({ key, ids: readIds(key) }); }
      catch { setState({ key, ids: [] }); }
    }
    sync();
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [key]);

  function setFavorite(id: string, saved: boolean) {
    const current = readIds(key).filter(value => value !== id);
    const ids = saved ? [id, ...current] : current;
    if (ids.length) window.localStorage.setItem(key, JSON.stringify(ids));
    else window.localStorage.removeItem(key);
    setState({ key, ids });
  }

  return { ids: state.key === key ? state.ids : [], setFavorite };
}

const pageSize = 12;

export function FavoriteVersions({ roomId, ids, onOpen, onRemove }: {
  roomId: string;
  ids: string[];
  onOpen: (id: string) => void;
  onRemove: (id: string) => void;
}) {
  const [page, setPage] = useState(0);
  const [retry, setRetry] = useState(0);
  const [loaded, setLoaded] = useState<{ key: string; versions: (RoomWork | null)[] }>();
  const pageCount = Math.ceil(ids.length / pageSize);
  const activePage = Math.min(page, Math.max(0, pageCount - 1));
  const pageIds = useMemo(() => ids.slice(activePage * pageSize, (activePage + 1) * pageSize), [activePage, ids]);
  const key = JSON.stringify([roomId, pageIds, retry]);
  const versions = loaded?.key === key ? loaded.versions : undefined;

  useEffect(() => {
    if (!pageIds.length) return;
    const controller = new AbortController();
    const { signal } = controller;
    Promise.allSettled(pageIds.map(id => api.getWork(roomId, id, signal))).then(results => {
      if (!signal.aborted) {
        setLoaded({ key, versions: results.map(result => result.status === "fulfilled" ? result.value : null) });
      }
    });
    return () => controller.abort();
  }, [roomId, pageIds, key]);

  if (!ids.length) return <p>还没有收藏的候选版本。</p>;

  return <>
    <p className="work-favorites-device">收藏保存在当前浏览器。</p>
    {!versions && <p role="status" className="loading-line">正在读取收藏…</p>}
    {versions && <>
      <ul className="work-favorites-list">
        {versions.map((version, index) => {
          const id = pageIds[index]!;
          const history = version?.versions ?? [];
          const versionIndex = history.findIndex(entry => entry.id === id);
          const versionLabel = versionIndex >= 0 ? `v${history.length - versionIndex}` : "";
          const label = version?.title ?? `第 ${activePage * pageSize + index + 1} 条收藏`;
          return <li key={id}>
            <div>
              {version ? <>
                <button type="button" className="btn-link" onClick={() => onOpen(id)}>{version.title}</button>
                <span className="work-favorites-meta">
                  {[versionLabel, version.adopted ? "当前采用" : candidateLabels[version.candidateStatus ?? "pending"], version.author, formatConfirmTime(version.createdAt)]
                    .filter(Boolean).join(" · ")}
                </span>
              </> : <span>无法读取此版本</span>}
            </div>
            <button type="button" className="btn-link btn-link--compact"
              aria-label={`取消收藏 ${label}`} onClick={() => onRemove(id)}>取消收藏</button>
          </li>;
        })}
      </ul>
      {versions.includes(null) && <button type="button" className="btn-link btn-link--compact"
        onClick={() => setRetry(value => value + 1)}>重新读取</button>}
    </>}
    {pageCount > 1 && <div className="work-favorites-pages">
      <button type="button" className="btn-link btn-link--compact" disabled={activePage === 0}
        onClick={() => setPage(activePage - 1)}>上一页</button>
      <span>{activePage + 1} / {pageCount} 页</span>
      <button type="button" className="btn-link btn-link--compact" disabled={activePage + 1 >= pageCount}
        onClick={() => setPage(activePage + 1)}>下一页</button>
    </div>}
  </>;
}
