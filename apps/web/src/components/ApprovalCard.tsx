import { useState } from "react";
import { ShieldQuestion } from "lucide-react";
import type { ApprovalReply, ToolApproval } from "@cocraft/protocol";
import { api, describeError } from "../api.ts";

export function ApprovalCard({ runId, approval }: { runId: string; approval: ToolApproval }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const image = approval.toolName === "image_gen";
  async function decide(decision: ApprovalReply["decision"]) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await api.approve(runId, { approvalId: approval.approvalId, decision });
    } catch (e) {
      setError(describeError(e));
      setBusy(false);
    }
  }
  return (
    <section
      aria-label="确认工具调用"
      className="w-full max-w-[520px] rounded-2xl border border-line bg-panel p-4 text-sm shadow-soft"
    >
      <h3 className="flex items-center gap-2 font-medium">
        <ShieldQuestion size={18} className="text-accent" />
        {image ? "允许生成图片？" : "允许调用外部工具？"}
      </h3>
      <p className="my-2 leading-6 text-muted">
        {image
          ? "下方提示词将发送给生图服务，可能产生费用。"
          : "下方参数将发送给 MCP 服务，可能修改外部数据。请核对工具和内容。"}{" "}
      </p>
      <div className="rounded-xl bg-chip p-3">
        <code className="block text-xs font-semibold wrap-anywhere">{approval.toolName}</code>
        <pre
          dir="ltr"
          className="mt-2 max-h-48 overflow-auto text-xs leading-5 whitespace-pre-wrap wrap-anywhere"
        >
          {JSON.stringify(approval.arguments, null, 2)}
        </pre>
      </div>
      {error && (
        <p role="alert" className="mt-2 text-danger">
          {error}
        </p>
      )}
      <div className="mt-3 flex justify-end gap-2">
        <button
          type="button"
          disabled={busy}
          className="cursor-pointer rounded-full px-4 hover:bg-hover disabled:opacity-50"
          onClick={() => void decide("deny")}
        >
          拒绝
        </button>
        <button
          type="button"
          disabled={busy}
          className="primary-action"
          onClick={() => void decide("allow")}
        >
          {busy ? "正在提交…" : "仅允许这一次"}
        </button>
      </div>
    </section>
  );
}
