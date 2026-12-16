import { randomUUID } from "node:crypto";
import type { ApprovalReply, ToolApproval } from "@cocraft/protocol";

export const isWebTool = (name: string) => name === "web_read" || name === "web_search";

type Pending = {
  web: boolean;
  actorId: string;
  runId: string;
  finish: (decision: ApprovalReply["decision"] | "cancel") => void;
};

/** Only the suspended invocation owns the validated arguments. A reply carries no replacement arguments. */
export class ToolApprovals {
  private pending = new Map<string, Pending>();

  decide(actorId: string, runId: string, reply: ApprovalReply) {
    const item = this.pending.get(reply.approvalId);
    if (!item || item.actorId !== actorId || item.runId !== runId) return false;
    if (reply.decision === "allow_web_run" && !item.web) return false;
    item.finish(reply.decision);
    return true;
  }

  async request(
    actorId: string,
    runId: string,
    call: Omit<ToolApproval, "approvalId">,
    publish: (approval: ToolApproval) => Promise<void>,
    cancel: () => void,
    signal?: AbortSignal,
  ) {
    signal?.throwIfAborted();
    const approvalId = randomUUID();
    const { promise, resolve } = Promise.withResolvers<ApprovalReply["decision"] | "cancel">();
    const abort = () => finish("cancel");
    const timer = setTimeout(cancel, 30 * 60 * 1000);
    const finish: Pending["finish"] = (decision) => {
      if (!this.pending.delete(approvalId)) return;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      resolve(decision);
    };
    this.pending.set(approvalId, {
      actorId,
      runId,
      finish,
      web: isWebTool(call.toolName) && !call.reason,
    });
    signal?.addEventListener("abort", abort, { once: true });
    try {
      await publish({ ...call, approvalId });
      const decision = await promise;
      if (decision === "cancel") throw new Error("本次操作已取消");
      return { decision, approvalId };
    } finally {
      abort();
    }
  }
}
