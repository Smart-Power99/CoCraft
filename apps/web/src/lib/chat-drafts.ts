import { generateClientId } from "./id.ts";
import { agentBody, agentMention, type AgentProfile, type SkillId } from "@cocraft/protocol";
import type { DraftFile } from "../components/Composer.tsx";

export type ChatDraft = {
  text: string;
  files: DraftFile[];
  skills: SkillId[];
  noTools: boolean;
  picked?: AgentProfile;
  composition?: string;
  home?: { plan: boolean; goal: string; budget: string };
};

type Delivery = {
  runId: string;
  id: string;
  text: string;
  original: string;
  status: "sending" | "failed" | "accepted";
  error?: string;
};

export function restoreSupplement(draft: string, supplement: string) {
  const body = agentBody(draft).trim();
  if (!body) return afterDelivery(draft) + supplement;
  // An instruction may be a substring of a different instruction. Match whole lines.
  if (("\n" + body + "\n").includes("\n" + supplement + "\n")) return draft;
  return draft.trimEnd() + "\n" + supplement;
}

export function afterDelivery(original: string) {
  const label = agentMention(original);
  return label ? "@【" + label + "】 " : "";
}

// Editors and message cards read the same page-local source, never the chat text.
export class SourceDrafts {
  private edits = new Map<string, string>();
  private listeners = new Set<() => void>();
  subscribe = (notify: () => void) => {
    this.listeners.add(notify);
    return () => {
      this.listeners.delete(notify);
    };
  };
  get size() {
    return this.edits.size;
  }
  get(key: string) {
    return this.edits.get(key);
  }
  has(key: string) {
    return this.edits.has(key);
  }
  set(key: string, value: string | undefined) {
    if (value === this.edits.get(key)) return;
    if (value === undefined) this.edits.delete(key);
    else this.edits.set(key, value);
    for (const notify of this.listeners) notify();
  }
}

// The account gate owns this map. Files and private text never enter persistent storage.
export class ChatDrafts {
  private deliveries = new Map<string, Delivery>();
  private listeners = new Set<() => void>();
  subscribe = (notify: () => void) => {
    this.listeners.add(notify);
    return () => {
      this.listeners.delete(notify);
    };
  };
  delivery(scope: string, id: string | null) {
    return this.deliveries.get(JSON.stringify([scope, id]));
  }
  private publish(key: string, item?: Delivery) {
    if (item) this.deliveries.set(key, item);
    else if (!this.deliveries.delete(key)) return;
    for (const notify of this.listeners) notify();
  }
  startDelivery(scope: string, id: string | null, runId: string, original: string) {
    const prior = this.delivery(scope, id);
    if (prior && prior.status !== "failed") return;
    const text = agentBody(original.trim()).trim();
    const item: Delivery = {
      runId,
      original,
      text,
      status: "sending",
      id: prior?.runId === runId && prior.text === text ? prior.id : generateClientId(),
    };
    this.publish(JSON.stringify([scope, id]), item);
    return item;
  }
  // A stream event or history can confirm delivery before the POST returns.
  // Reject stale responses by object identity, even for retries with the same ID.
  finishDelivery(scope: string, id: string | null, item: Delivery, error?: string) {
    if (this.delivery(scope, id) !== item) return;
    const draft = this.get(scope, id);
    if (error === undefined && draft?.text === item.original) {
      this.save(scope, id, { ...draft, text: afterDelivery(item.original) });
    }
    this.publish(JSON.stringify([scope, id]), {
      ...item,
      status: error === undefined ? "accepted" : "failed",
      error,
    });
  }
  clearDelivery(scope: string, id: string | null, item: Delivery) {
    if (this.delivery(scope, id) === item) this.publish(JSON.stringify([scope, id]));
  }
  private works = new Map<string, SourceDrafts>();
  clearSourceDrafts() {
    this.works.clear();
  }
  sourceDrafts(scope: string, id: string | null) {
    const key = JSON.stringify([scope, id]);
    let found = this.works.get(key);
    if (!found) {
      found = new SourceDrafts();
      this.works.set(key, found);
    }
    return found;
  }
  get hasSourceDrafts() {
    for (const edits of this.works.values()) if (edits.size) return true;
    return false;
  }
  forgetSession(scope: string, id: string) {
    this.works.delete(JSON.stringify([scope, id]));
    this.delete(scope, id);
  }
  private entries = new Map<string, ChatDraft>();
  get(scope: string, id: string | null) {
    return this.entries.get(JSON.stringify([scope, id]));
  }
  summary(scope: string, id: string | null) {
    const draft = this.get(scope, id);
    const edited = this.works.get(JSON.stringify([scope, id]))?.size;
    const work = edited ? "作品有本地修改" : "";
    if (!draft) return work;
    return [
      work,
      agentBody(draft.text).trim(),
      draft.home?.goal,
      ...draft.files.map((f) => f.name),
      ...draft.skills,
    ]
      .filter(Boolean)
      .join(" · ")
      .replace(/\s+/g, " ");
  }
  hasContent(scope: string, id: string | null) {
    const draft = this.get(scope, id);
    if (this.works.get(JSON.stringify([scope, id]))?.size) return true;
    return !!(
      draft &&
      (agentBody(draft.text).trim() ||
        draft.files.length ||
        draft.skills.length ||
        draft.home?.goal)
    );
  }
  save(scope: string, id: string | null, draft: ChatDraft) {
    if (
      !draft.text &&
      !draft.files.length &&
      !draft.skills.length &&
      !draft.noTools &&
      !draft.home?.plan &&
      !draft.home?.goal
    ) {
      this.entries.delete(JSON.stringify([scope, id]));
      return;
    }
    this.entries.set(JSON.stringify([scope, id]), draft);
  }
  delete(scope: string, id: string | null) {
    this.publish(JSON.stringify([scope, id]));
    this.entries.delete(JSON.stringify([scope, id]));
  }
  moveHome(scope: string, id: string) {
    const home = this.get(scope, null);
    if (home) this.save(scope, id, { ...home, home: undefined });
    this.delete(scope, null);
  }
}
