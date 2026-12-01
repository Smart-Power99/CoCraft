import { useEffect, useMemo, useState } from "react";
import {
  artifactsApi,
  type ArtifactDiff,
  type Block,
  type BlockAuthor,
  type DiffEntry,
  type Version,
  type VersionOrigin,
  type VersionSummary,
} from "../api/artifacts";
import type { UserRef } from "../api/types";
import { compareBlocks, sameBlock } from "./blocks";
import { errorMessage, type useArtifact } from "./useArtifact";

type Author = {
  author: UserRef | null;
  authorKind: VersionSummary["authorKind"];
  n: number | null;
  at: string;
};

export function authorName(
  author: UserRef | null,
  kind: VersionSummary["authorKind"],
  origin?: VersionOrigin,
): string {
  if (kind === "ai") {
    if (origin === "auto" || !author) return "AI · 自动整理";
    return `AI · ${author.name}`;
  }
  return author?.name ?? "作者未知";
}

function readCached<K, T>(cache: Map<K, Promise<T>>, key: K, get: () => Promise<T>): Promise<T> {
  const existing = cache.get(key);
  if (existing) return existing;
  const promise = get().catch((error: unknown) => {
    if (cache.get(key) === promise) cache.delete(key);
    throw error;
  });
  cache.set(key, promise);
  if (cache.size > 60) cache.delete(cache.keys().next().value!);
  return promise;
}

class History {
  private versions = new Map<number, Promise<Version>>();
  private diffs = new Map<number, Promise<ArtifactDiff>>();
  private blame = new Map<number, Promise<{ n: number; blocks: BlockAuthor[] }>>();

  constructor(private id: string) {}

  version(n: number) {
    return readCached(this.versions, n, async () => (await artifactsApi.getVersion(this.id, n)).version);
  }

  diff(n: number) {
    return readCached(this.diffs, n, () => artifactsApi.getDiff(this.id, `v${n}`));
  }

  async author(n: number, blockId: string, headN: number): Promise<Author | null> {
    if (n === headN) {
      const blame = await readCached(this.blame, n, () => artifactsApi.getBlame(this.id));
      if (blame.n === n) return blame.blocks.find(({ id }) => id === blockId) ?? null;
    }

    // Blame is head-only. Walk the historical diffs until the contents last changed.
    let cursor = n;
    for (;;) {
      const { from, entries } = await this.diff(cursor);
      const block = entries.find(({ id }) => id === blockId);
      if (!block?.to) return null;
      if (!from || !sameBlock(block.from, block.to) || from.n >= cursor) {
        const version = await this.version(cursor);
        return { author: version.author, authorKind: version.authorKind, n: cursor, at: version.createdAt };
      }
      cursor = from.n;
    }
  }
}

function useRead<T>(read: (() => Promise<T>) | null, attempt: number) {
  const [result, setResult] = useState<{
    read: () => Promise<T>;
    attempt: number;
    data?: T;
    error?: string;
  } | null>(null);

  useEffect(() => {
    if (!read) return;
    let active = true;
    void read().then(
      (data) => {
        if (active) setResult({ read, attempt, data });
      },
      (error: unknown) => {
        if (active) setResult({ read, attempt, error: errorMessage(error, "没能打开这份内容。") });
      },
    );
    return () => {
      active = false;
    };
  }, [attempt, read]);

  return result?.read === read && result.attempt === attempt ? result : null;
}

type Artifact = ReturnType<typeof useArtifact>;
const EMPTY_BLOCKS: Block[] = [];

export function useStageDocument(artifactId: string, artifact: Artifact) {
  const { data, view, draft, showChanges } = artifact;
  const history = useMemo(() => new History(artifactId), [artifactId]);
  const [attempt, setAttempt] = useState(0);
  const head = data?.head;
  const ownDraft = view === "draft" ? draft : null;
  const watchId = view.startsWith("draft:") ? view.slice(6) : null;
  const watched = data?.drafts.find(({ userId }) => userId === watchId);
  const watchMissing = !!watchId && !!data && !watched;
  const watchRevision = watched?.rev;
  const watchSavedAt = watched?.updatedAt;
  const loaded = !!data;
  const versionN = view.startsWith("version:") ? Number(view.slice(8)) : head?.n;
  const readVersionN =
    versionN !== head?.n ? versionN : ownDraft?.baseN !== head?.n ? ownDraft?.baseN : undefined;
  const diffN = !ownDraft && !watchId && (showChanges || view.startsWith("version:")) ? versionN : undefined;

  const loadWatch = useMemo(() => {
    if (!watchId || !loaded || !watched) return null;
    return () => artifactsApi.getDraft(artifactId, watchId).then(({ draft }) => draft);
    // The draft summary revision and timestamp invalidate the selected draft after an SSE refresh.
  }, [artifactId, loaded, watchId, watched, watchRevision, watchSavedAt]);
  const loadVersion = useMemo(
    () => (readVersionN === undefined ? null : () => history.version(readVersionN)),
    [history, readVersionN],
  );
  const loadDiff = useMemo(
    () => (diffN === undefined ? null : () => history.diff(diffN)),
    [history, diffN],
  );

  const watchRead = useRead(loadWatch, attempt);
  const versionRead = useRead(loadVersion, attempt);
  const diffRead = useRead(loadDiff, attempt);
  const watchedDraft = watchRead?.data;
  const shownDraft = ownDraft ?? watchedDraft;
  const showingVersion = versionN === head?.n ? head : versionRead?.data;
  const shownVersion = shownDraft || watchId ? undefined : showingVersion;
  const blocks = shownDraft?.blocks ?? shownVersion?.blocks ?? EMPTY_BLOCKS;
  const draftBaseline = ownDraft?.baseN === head?.n ? head : versionRead?.data;
  const baseline = shownDraft ? (ownDraft ? draftBaseline : head) : diffRead?.data?.from;
  const baseBlocks = ownDraft ? draftBaseline?.blocks : watchedDraft ? head?.blocks : undefined;
  const entries = useMemo<DiffEntry[]>(() => {
    if (baseBlocks) return compareBlocks(baseBlocks, blocks);
    return blocks.map((block) => ({ id: block.id, status: "same", from: block, to: block }));
  }, [baseBlocks, blocks]);

  async function findAuthor(block: Block): Promise<Author | null> {
    if (!head) return null;
    if (!shownDraft) return shownVersion ? history.author(shownVersion.n, block.id, head.n) : null;

    const original = shownDraft.baseN === head.n ? head : await history.version(shownDraft.baseN);
    const originalBlock = original.blocks.find(({ id }) => id === block.id) ?? null;
    if (sameBlock(originalBlock, block)) return history.author(original.n, block.id, head.n);
    return {
      author: { id: shownDraft.userId, name: shownDraft.name },
      authorKind: "user",
      n: null,
      at: shownDraft.updatedAt,
    };
  }

  const ready = !!shownDraft || !!shownVersion || watchMissing;
  const error = watchRead?.error ?? versionRead?.error ?? diffRead?.error;
  return {
    title: shownDraft?.title ?? shownVersion?.title ?? "",
    shownVersion,
    watchName: watchedDraft?.name ?? watched?.name,
    watchMissing,
    entries: diffRead?.data?.entries ?? entries,
    baseline,
    baseBlocks,
    canPush:
      !!ownDraft &&
      (baseBlocks && draftBaseline
        ? entries.some(({ status }) => status !== "same") || ownDraft.title !== draftBaseline.title
        : ownDraft.changed > 0 || !!loadVersion),
    busy: !ready && !error,
    error,
    retry: () => setAttempt((current) => current + 1),
    findAuthor,
  };
}
