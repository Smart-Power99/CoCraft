import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { ActionOutcome, Run } from "@cocraft/protocol";
import { and, eq, sql } from "drizzle-orm";
import { runs } from "./schema.ts";
import type { Database } from "./store.ts";

// Parallel calls must not attach their files to a sibling invocation.
const current = new AsyncLocalStorage<{ runId: string; key: string; entry: ActionOutcome }>();
export function savedOutcome(runId: string, fileId: string) {
  const action = current.getStore();
  if (!action || action.runId !== runId) return {};
  return { [action.key]: { ...action.entry, state: "saved", fileId } };
}

// Write the intent only after approval. Never carry arguments or remote responses across chats.
export async function trackAction<T>(
  db: Database,
  run: Run,
  tool: string,
  external: boolean,
  execute: () => Promise<T>,
) {
  const key = randomUUID();
  const scope = and(
    eq(runs.id, run.id),
    eq(runs.sessionId, run.sessionId),
    eq(runs.status, "running"),
  );
  const entry = await db.transaction(async (tx) => {
    const [row] = await tx
      .select({ checkpoint: runs.checkpoint })
      .from(runs)
      .where(scope)
      .for("update");
    if (!row) throw new Error("任务已停止");
    if (!row.checkpoint) return;
    const entry: ActionOutcome = {
      tool,
      task: row.checkpoint.tasks.find((t) => t.status === "active")?.title,
      state: "unknown",
    };
    await tx
      .update(runs)
      .set({ outcomes: sql`${runs.outcomes} || ${JSON.stringify({ [key]: entry })}::jsonb` })
      .where(scope);
    return entry;
  });
  if (!entry) return execute();
  async function finish(state: ActionOutcome["state"]) {
    // A committed file is stronger evidence than a late error or a tool return.
    await db
      .update(runs)
      .set({
        outcomes: sql`${runs.outcomes} || ${JSON.stringify({ [key]: { ...entry, state } })}::jsonb`,
      })
      .where(and(scope, sql`${runs.outcomes}->${key}::text->>'state'='unknown'`));
  }
  let result: T;
  try {
    result = await current.run({ runId: run.id, key, entry }, execute);
  } catch (error) {
    if (!external) await finish("failed");
    throw error;
  }
  if (external && tool !== "image_gen") await finish("returned");
  return result;
}
