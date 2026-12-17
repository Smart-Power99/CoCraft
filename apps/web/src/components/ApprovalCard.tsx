import { useState } from "react";
import { ShieldQuestion } from "lucide-react";
import type { ApprovalReply, ToolApproval } from "@cocraft/protocol";
import { api, describeError } from "../api.ts";

export function ApprovalCard({ runId, approval }: { runId: string; approval: ToolApproval }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const web =
    !approval.reason && (approval.toolName === "web_read" || approval.toolName === "web_search");
  const target = (approval.arguments as Record<string, unknown> | null)?.[
    approval.toolName === "web_read" ? "url" : "query"
  ];
  const [title, detail] = new Map([
    ["image_gen", ["允许生成图片？", "提示词及指定的参考图将发送给生图服务，可能产生费用。"]],
    ["web_search", ["允许联网搜索？", "查询词将发送至 cn.bing.com。请确认不含隐私信息。"]],
    ["web_read", ["允许阅读网页？", "将访问下方地址，网址中的参数会发送至目标网站。"]],
    [
      "delegate_task",
      [
        "允许独立复核？",
        "下方任务和材料将单独发送给当前模型，可能产生额外费用。复核助手无法读取其他对话或使用工具。",
      ],
    ],
  ]).get(approval.toolName) ?? [
    "允许调用外部工具？",
    "下方参数将发送给 MCP 服务，可能修改外部数据。请核对工具和内容。",
  ];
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
        {title}
      </h3>
      <p className="my-2 leading-6 text-muted">
        {approval.reason ??
          (web ? "本轮授权涵盖 Bing 搜索和公开网页阅读，仅对本次回答有效。" : detail)}
      </p>
      <div className="rounded-xl bg-chip p-3">
        {web && typeof target === "string" ? (
          <p dir="auto" className="max-h-36 overflow-auto whitespace-pre-wrap wrap-anywhere">
            {target}
          </p>
        ) : (
          <>
            <code className="block text-xs font-semibold wrap-anywhere">{approval.toolName}</code>
            <pre
              dir="ltr"
              className="mt-2 max-h-48 overflow-auto text-xs leading-5 whitespace-pre-wrap wrap-anywhere"
            >
              {JSON.stringify(approval.arguments, null, 2)}
            </pre>
          </>
        )}
      </div>
      {error && (
        <p role="alert" className="mt-2 text-danger">
          {error}
        </p>
      )}
      <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
        <button
          type="button"
          disabled={busy}
          className="cursor-pointer rounded-full px-4 hover:bg-hover disabled:opacity-50"
          onClick={() => void decide("deny")}
        >
          {web ? "跳过联网" : "拒绝"}
        </button>
        <button
          type="button"
          disabled={busy}
          className={
            web ? "cursor-pointer rounded-full px-2 py-2 hover:bg-hover" : "primary-action"
          }
          onClick={() => void decide("allow")}
        >
          {busy ? "正在提交…" : web ? "仅这次" : "仅允许这一次"}
        </button>
        {web && (
          <button
            type="button"
            className="primary-action"
            disabled={busy}
            onClick={() => void decide("allow_web_run")}
          >
            本轮允许联网
          </button>
        )}
      </div>
    </section>
  );
}
