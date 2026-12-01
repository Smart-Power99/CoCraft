import { useCallback, useEffect, useRef, useState } from "react";
import { artifactsApi, type ArtifactSummary } from "../api/artifacts";
import { errorMessage, subscribeRoomArtifactList } from "./useArtifact";

export function useRoomArtifacts(roomId: string, enabled: boolean) {
  const [artifacts, setArtifacts] = useState<ArtifactSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  const load = useCallback(
    async (silent = false) => {
      if (!enabled) return;
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      if (!silent) {
        setLoading(true);
        setError(null);
      }
      try {
        const res = await artifactsApi.list(roomId, controller.signal);
        if (!mountedRef.current || controller.signal.aborted) return;
        setArtifacts(res.artifacts);
        setError(null);
        setSelectedId((prev) => {
          if (prev && res.artifacts.some((a) => a.id === prev)) return prev;
          return res.artifacts[0]?.id ?? null;
        });
      } catch (err) {
        if (!mountedRef.current || controller.signal.aborted) return;
        if (!silent) setError(errorMessage(err, "无法加载作品列表，请重试。"));
      } finally {
        if (mountedRef.current && abortRef.current === controller) {
          abortRef.current = null;
          setLoading(false);
        }
      }
    },
    [enabled, roomId],
  );

  useEffect(() => {
    mountedRef.current = true;
    setArtifacts([]);
    setSelectedId(null);
    setError(null);
    if (enabled) {
      setLoading(true);
      void load(false);
    } else {
      setLoading(false);
    }
    const unsub = subscribeRoomArtifactList(roomId, () => {
      void load(true);
    });
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      abortRef.current = null;
      unsub();
    };
  }, [enabled, load, roomId]);

  const createArtifact = useCallback(
    async (title: string): Promise<ArtifactSummary> => {
      const res = await artifactsApi.create(roomId, { title, source: "empty" });
      if (!mountedRef.current) return res.artifact;
      setArtifacts((prev) => [
        res.artifact,
        ...prev.filter((item) => item.id !== res.artifact.id),
      ]);
      setSelectedId(res.artifact.id);
      return res.artifact;
    },
    [roomId],
  );

  const renameArtifact = useCallback(async (artifactId: string, title: string) => {
    const res = await artifactsApi.rename(artifactId, title);
    if (!mountedRef.current) return res.artifact;
    setArtifacts((prev) =>
      prev.map((item) => (item.id === artifactId ? res.artifact : item)),
    );
    return res.artifact;
  }, []);

  const currentArtifact = artifacts.find((a) => a.id === selectedId) ?? artifacts[0] ?? null;

  return {
    artifacts,
    currentArtifact,
    selectedId: currentArtifact?.id ?? null,
    loading,
    error,
    selectArtifact: setSelectedId,
    reload: () => load(false),
    createArtifact,
    renameArtifact,
  };
}
