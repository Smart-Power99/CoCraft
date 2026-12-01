import { useSyncExternalStore } from "react";
import {
  ArtifactConflictError,
  artifactsApi,
  type ArtifactSnapshot,
  type Block,
  type Conflict,
  type Draft,
  type DraftEvent,
  type DraftSummary,
  type Presence,
  type PresenceEvent,
  type Resolutions,
  type StageView,
  type VersionSummary,
} from "../api/artifacts";
import { isApiError, type UserRef } from "../api/types";

type SystemMessage = {
  roomId: string;
  kind: string;
  event: string | null;
  data: Record<string, unknown> | null;
};

export type RoomArtifactEvent =
  | SystemMessage
  | { type: "message"; data: SystemMessage }
  | { type: "draft"; roomId: string; data: DraftEvent }
  | { type: "presence"; roomId: string; data: PresenceEvent };

type DraftAction = "push" | "rebase";
type Action = DraftAction | "discard" | "revert" | "undo";

export type ConflictState =
  | {
      action: DraftAction;
      head: VersionSummary;
      blocks: Conflict[];
      message?: string;
    }
  | {
      action: "undo";
      versionN: number;
      head: VersionSummary;
      blocks: Conflict[];
    };

export type UndoResult =
  | { ok: true }
  | { ok: false; conflict: true }
  | { ok: false; conflict: false; error: string };

type ArtifactState = {
  data: ArtifactSnapshot | null;
  error: string | null;
  draft: Draft | null;
  saveStatus: "saving" | "saved" | "failed";
  saveError: string | null;
  action: Action | null;
  actionError: string | null;
  conflict: ConflictState | null;
  view: StageView;
  showChanges: boolean;
  newVersion: { version: VersionSummary; receivedAt: number } | null;
};

const SAVE_DELAY = 800;

export function errorMessage(error: unknown, fallback = "暂时无法完成，请重试。"): string {
  return isApiError(error) ? error.message : fallback;
}

function replacePresence(list: Presence[], event: PresenceEvent): Presence[] {
  const previous = list.find(({ userId }) => userId === event.userId);
  if (event.activity === "gone") return previous ? list.filter((entry) => entry !== previous) : list;
  if (previous && Date.parse(previous.at) > Date.parse(event.at)) return list;
  return [...list.filter((entry) => entry !== previous), event];
}

function replaceMyDraft(data: ArtifactSnapshot, draft: Draft | null, userId?: string): ArtifactSnapshot {
  const ownId = draft?.userId ?? userId ?? data.myDraft?.userId;
  const drafts = data.drafts.filter((entry) => entry.userId !== ownId);
  if (!draft) return { ...data, myDraft: null, drafts };
  const { name, baseN, rev, changed, updatedAt } = draft;
  const summary: DraftSummary = { userId: draft.userId, name, baseN, rev, changed, updatedAt };
  return { ...data, myDraft: draft, drafts: [summary, ...drafts] };
}

class ArtifactStore {
  private state: ArtifactState = {
    data: null,
    error: null,
    draft: null,
    saveStatus: "saved",
    saveError: null,
    action: null,
    actionError: null,
    conflict: null,
    view: "head",
    showChanges: false,
    newVersion: null,
  };
  private listeners = new Set<() => void>();
  private refreshTask: Promise<void> | null = null;
  private refreshAgain = false;
  private presenceDuringRead: PresenceEvent[] = [];
  private draftEpoch = 0;
  private pending: Draft | null = null;
  private saveTask: Promise<boolean> | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private saveAt = 0;

  constructor(
    readonly roomId: string,
    readonly artifactId: string,
    private release: () => void,
  ) {}

  getSnapshot = () => this.state;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    if (!this.state.data && !this.refreshTask) void this.refresh();
    return () => {
      this.listeners.delete(listener);
      if (!this.listeners.size) setTimeout(this.releaseIfIdle, 0);
    };
  };

  private releaseIfIdle = () => {
    if (!this.listeners.size && this.saveTimer === undefined && !this.saveTask && !this.state.action) {
      this.release();
    }
  };

  private patch(patch: Partial<ArtifactState>) {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  refresh = (): Promise<void> => {
    if (this.refreshTask) {
      this.refreshAgain = true;
      return this.refreshTask;
    }
    this.refreshTask = this.readUntilCurrent().finally(() => {
      this.refreshTask = null;
    });
    return this.refreshTask;
  };

  private async readUntilCurrent() {
    do {
      this.refreshAgain = false;
      this.presenceDuringRead = [];
      const epoch = this.draftEpoch;
      try {
        let data = await artifactsApi.get(this.artifactId);
        const previous = this.state.data;
        // A GET started before a draft write may return the pre-write snapshot.
        if (previous && epoch !== this.draftEpoch) {
          const userId = previous.myDraft?.userId ?? data.myDraft?.userId;
          data = replaceMyDraft(data, previous.myDraft, userId);
        }
        if (this.presenceDuringRead.length) {
          data.presence = this.presenceDuringRead.reduce(replacePresence, data.presence);
        }
        const arrived = !!previous && data.head.n > previous.head.n;
        const initialAuto = !previous && data.head.origin === "auto";
        const draft = this.pending ?? data.myDraft;
        const view = !draft && this.state.view === "draft" && !this.state.action ? "head" : this.state.view;
        this.patch({
          data,
          draft,
          view,
          error: null,
          ...(arrived
            ? {
                showChanges: true,
                newVersion: { version: data.head, receivedAt: Date.now() },
              }
            : initialAuto
              ? { showChanges: true }
              : {}),
          ...(!draft && this.state.conflict?.action !== "undo" ? { conflict: null } : {}),
        });
      } catch (error) {
        this.patch({ error: errorMessage(error, "作品加载失败，请重试。") });
      }
    } while (this.refreshAgain);
  }

  receivePresence(event: PresenceEvent) {
    if (this.refreshTask) this.presenceDuringRead.push(event);
    const data = this.state.data;
    if (!data) return;
    const presence = replacePresence(data.presence, event);
    if (presence !== data.presence) this.patch({ data: { ...data, presence } });
  }

  receiveDraftEvent(event: DraftEvent) {
    const existing = this.state.data?.drafts.find((d) => d.userId === event.userId);
    if (
      existing &&
      existing.rev >= event.rev &&
      existing.baseN === event.baseN &&
      existing.changed === event.changed
    ) {
      return;
    }
    void this.refresh();
  }

  selectView = (view: StageView, forceShowChanges?: boolean) => {
    const switchingToAutoHead =
      view === "head" &&
      this.state.view !== "head" &&
      this.state.data?.head.origin === "auto";
    const nextShowChanges =
      forceShowChanges !== undefined
        ? forceShowChanges
        : view !== "head" || switchingToAutoHead || this.state.showChanges;
    if (view === this.state.view && nextShowChanges === this.state.showChanges) return;
    this.patch({ view, showChanges: nextShowChanges, actionError: null });
  };

  setShowChanges = (showChanges: boolean) => this.patch({ showChanges });

  openDraft = (me: UserRef) => {
    const data = this.state.data;
    if (!data || data.role === "viewer" || this.state.action) return;
    this.selectView("draft");
    if (this.state.draft) return;
    const head = data.head;
    this.queueDraft(
      {
        userId: me.id,
        name: me.name,
        baseN: head.n,
        rev: 0,
        changed: 0,
        updatedAt: new Date().toISOString(),
        baseVersionId: head.id,
        title: head.title,
        blocks: head.blocks,
      },
      0,
    );
  };

  updateBlocks = (update: (blocks: Block[]) => Block[]) => {
    const { data, draft, action, conflict } = this.state;
    if (!draft || data?.role === "viewer" || action || conflict) return;
    const blocks = update(draft.blocks);
    if (blocks !== draft.blocks) this.queueDraft({ ...draft, blocks }, SAVE_DELAY);
  };

  private queueDraft(draft: Draft, delay: number) {
    this.pending = draft;
    this.saveAt = Date.now() + delay;
    this.patch({ draft, saveStatus: "saving", saveError: null, actionError: null });
    this.scheduleSave();
  }

  private clearSaveTimer() {
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
  }

  private scheduleSave() {
    this.clearSaveTimer();
    if (!this.pending || this.saveTask || this.state.action || this.state.saveStatus === "failed") return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = undefined;
      void this.saveOnce();
    }, Math.max(0, this.saveAt - Date.now()));
  }

  private saveOnce(): Promise<boolean> {
    if (this.saveTask) return this.saveTask;
    const pending = this.pending;
    if (!pending) return Promise.resolve(true);
    this.patch({ saveStatus: "saving", saveError: null });
    const { baseVersionId, title, blocks } = pending;
    this.saveTask = artifactsApi
      .saveDraft(this.artifactId, { baseVersionId, title, blocks })
      .then(
        ({ draft }) => {
          if (pending === this.pending) this.pending = null;
          else if (this.pending) this.pending = { ...this.pending, ...draft };
          this.setSavedDraft({ ...pending, ...draft });
          return true;
        },
        (error: unknown) => {
          this.patch({ saveError: errorMessage(error, "没能保存草稿。"), saveStatus: "failed" });
          return false;
        },
      )
      .finally(() => {
        this.saveTask = null;
        this.scheduleSave();
        this.releaseIfIdle();
      });
    return this.saveTask;
  }

  private setSavedDraft(draft: Draft | null, userId?: string) {
    this.draftEpoch++;
    const data = this.state.data && replaceMyDraft(this.state.data, draft, userId);
    this.patch({
      data,
      draft: this.pending ?? draft,
      saveStatus: this.pending ? "saving" : "saved",
      saveError: null,
    });
  }

  flushDraft = async (): Promise<boolean> => {
    this.clearSaveTimer();
    while (this.pending || this.saveTask) {
      this.clearSaveTimer();
      if (!(await this.saveOnce())) return false;
    }
    return true;
  };

  private async runAction(action: Action, work: () => Promise<void>, pushMessage?: string) {
    if (!this.state.data || this.state.data.role === "viewer" || this.state.action) return;
    this.patch({ action, actionError: null });
    this.clearSaveTimer();
    try {
      await work();
    } catch (error) {
      if (error instanceof ArtifactConflictError && (action === "push" || action === "rebase")) {
        this.patch({
          view: "draft",
          conflict: {
            action,
            head: error.head,
            blocks: error.conflicts,
            message: pushMessage,
          },
        });
        if (error.head.id !== this.state.data.head.id) void this.refresh();
      } else {
        this.patch({ actionError: errorMessage(error) });
      }
    } finally {
      this.patch({ action: null });
      this.scheduleSave();
      this.releaseIfIdle();
    }
  }

  syncDraft = (action: DraftAction, options?: { resolutions?: Resolutions; message?: string }) => {
    const trimmedMessage = options?.message?.trim() || undefined;
    return this.runAction(
      action,
      async () => {
        const { conflict, draft, data } = this.state;
        if (!draft || !data || !(await this.flushDraft())) return;
        const head = this.state.data?.head ?? data.head;
        // If SSE has announced a newer head, ask for its conflicts before reusing any choices.
        const choices = conflict && head.n > conflict.head.n ? undefined : options?.resolutions;
        const message =
          trimmedMessage ?? (conflict?.action !== "undo" ? conflict?.message : undefined);
        if (action === "rebase") {
          const result = await artifactsApi.rebase(this.artifactId, choices);
          this.setSavedDraft(result.draft);
          this.patch({ conflict: null, view: "draft", showChanges: true });
        } else {
          await artifactsApi.push(this.artifactId, {
            expectedHead: choices && conflict ? conflict.head.id : head.id,
            message,
            resolutions: choices,
          });
          this.setSavedDraft(null, draft.userId);
          this.patch({ conflict: null, view: "head", showChanges: true });
        }
        await this.refresh();
        notifyRoomArtifactList(this.roomId);
      },
      trimmedMessage,
    );
  };

  closeConflicts = () => {
    if (!this.state.action) this.patch({ conflict: null, actionError: null });
  };

  discardDraft = () =>
    this.runAction("discard", async () => {
      const userId = this.state.draft?.userId;
      // Wait for an in-flight PUT so a late save cannot recreate the deleted draft.
      await this.saveTask;
      try {
        await artifactsApi.discardDraft(this.artifactId);
      } catch (error) {
        if (!isApiError(error) || error.code !== "no_draft") throw error;
      }
      this.pending = null;
      this.setSavedDraft(null, userId);
      this.patch({ conflict: null, view: "head" });
      await this.refresh();
    });

  revert = (n: number) =>
    this.runAction("revert", async () => {
      await artifactsApi.revert(this.artifactId, n);
      this.patch({ view: "head", showChanges: true });
      await this.refresh();
      notifyRoomArtifactList(this.roomId);
    });

  undo = async (n: number, resolutions?: Resolutions): Promise<UndoResult> => {
    if (this.state.action) {
      return { ok: false, conflict: false, error: "当前有操作正在进行，请稍候。" };
    }
    if (!this.state.data) {
      await this.refresh();
    }
    if (!this.state.data) {
      return { ok: false, conflict: false, error: this.state.error ?? "暂时无法加载作品，请重试。" };
    }
    if (this.state.data.role === "viewer") {
      return { ok: false, conflict: false, error: "只有编辑和房主可以撤回版本。" };
    }

    this.patch({ action: "undo", actionError: null });
    this.clearSaveTimer();
    try {
      const { conflict, data } = this.state;
      const head = data?.head;
      const choices =
        conflict?.action === "undo" && head && head.n > conflict.head.n
          ? undefined
          : resolutions;
      await artifactsApi.undo(this.artifactId, n, choices);
      this.patch({ conflict: null, view: "head", showChanges: true });
      await this.refresh();
      notifyRoomArtifactList(this.roomId);
      return { ok: true };
    } catch (error) {
      if (error instanceof ArtifactConflictError) {
        this.patch({
          conflict: {
            action: "undo",
            versionN: n,
            head: error.head,
            blocks: error.conflicts,
          },
          actionError: null,
        });
        if (!this.state.data || error.head.id !== this.state.data.head.id) {
          void this.refresh();
        }
        return { ok: false, conflict: true };
      }
      const message = errorMessage(error, "撤回失败，请重试。");
      this.patch({ actionError: message });
      return { ok: false, conflict: false, error: message };
    } finally {
      this.patch({ action: null });
      this.scheduleSave();
      this.releaseIfIdle();
    }
  };
}

const stores = new Map<string, ArtifactStore>();
const roomListListeners = new Map<string, Set<() => void>>();

function getOrCreateStore(roomId: string, artifactId: string): ArtifactStore {
  const key = JSON.stringify([roomId, artifactId]);
  let store = stores.get(key);
  if (!store) {
    store = new ArtifactStore(roomId, artifactId, () => {
      if (stores.get(key) === store) stores.delete(key);
    });
    stores.set(key, store);
  }
  return store;
}

export function subscribeRoomArtifactList(roomId: string, listener: () => void): () => void {
  let set = roomListListeners.get(roomId);
  if (!set) {
    set = new Set();
    roomListListeners.set(roomId, set);
  }
  set.add(listener);
  return () => {
    set?.delete(listener);
    if (set?.size === 0) roomListListeners.delete(roomId);
  };
}

export function notifyRoomArtifactList(roomId: string): void {
  const listeners = roomListListeners.get(roomId);
  if (!listeners) return;
  for (const listener of listeners) listener();
}

export function openArtifactView(
  roomId: string,
  artifactId: string,
  view: StageView,
  showChanges = true,
): void {
  const store = getOrCreateStore(roomId, artifactId);
  store.selectView(view, showChanges);
}

export function undoArtifactVersion(
  roomId: string,
  artifactId: string,
  n: number,
  resolutions?: Resolutions,
): Promise<UndoResult> {
  const store = getOrCreateStore(roomId, artifactId);
  return store.undo(n, resolutions);
}

export function notifyRoomReconnected(roomId: string): void {
  notifyRoomArtifactList(roomId);
  for (const store of stores.values()) {
    if (store.roomId === roomId) void store.refresh();
  }
}

export function applyRoomEvent(event: RoomArtifactEvent): void {
  if ("type" in event && event.type !== "message") {
    for (const store of stores.values()) {
      if (store.roomId !== event.roomId) continue;
      if (event.type === "presence") store.receivePresence(event.data);
      else if (store.artifactId === event.data.artifactId) store.receiveDraftEvent(event.data);
    }
    return;
  }

  const message = "type" in event ? event.data : event;
  if (message.kind !== "system") return;
  if (message.event === "member.role_changed") {
    for (const store of stores.values()) {
      if (store.roomId === message.roomId) void store.refresh();
    }
    return;
  }
  if (!/^artifact\./.test(message.event ?? "")) return;
  notifyRoomArtifactList(message.roomId);
  const artifact = message.data?.artifact as { id?: string } | undefined;
  const artifactId = (message.data?.artifactId as string | undefined) ?? artifact?.id;
  for (const store of stores.values()) {
    if (store.roomId === message.roomId && (!artifactId || artifactId === store.artifactId)) {
      void store.refresh();
    }
  }
}

export function useArtifact(roomId: string, artifactId: string) {
  const store = getOrCreateStore(roomId, artifactId);
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot);
  return {
    ...state,
    refresh: store.refresh,
    selectView: store.selectView,
    setShowChanges: store.setShowChanges,
    openDraft: store.openDraft,
    updateBlocks: store.updateBlocks,
    flushDraft: store.flushDraft,
    discardDraft: store.discardDraft,
    syncDraft: store.syncDraft,
    closeConflicts: store.closeConflicts,
    revert: store.revert,
    undo: store.undo,
  };
}
