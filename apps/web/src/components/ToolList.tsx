import { request } from "../api.ts";
import type { ApprovalMode } from "@cocraft/protocol";
import { modes } from "./ApprovalPicker.tsx";
type ToolInfo = {
  name: string;
  server: string | null;
  description: string;
  autoCandidate?: boolean;
};
export type ToolDirectory = Map<string, ToolInfo>;
export async function toolDirectory(signal?: AbortSignal): Promise<ToolDirectory> {
  const { tools } = await request<{ tools: ToolInfo[] }>("/tools", { signal });
  return new Map(tools.map((tool) => [tool.name, tool]));
}

export function ToolList({
  names,
  directory,
  query,
  mode,
}: {
  names: string[];
  directory?: ToolDirectory;
  query: string;
  mode?: ApprovalMode;
}) {
  const q = query.trim().toLowerCase();
  const matches = names.filter((name) =>
    [name, directory?.get(name)?.description].join(" ").toLowerCase().includes(q),
  );
  const filtered = matches.length > 0 && matches.length < names.length;
  return (
    <div className="space-y-2 text-xs text-muted">
      {mode && (
        <p className="leading-5 text-pretty">
          选择后可使用该服务的全部工具。{modes[mode][0]} · {modes[mode][1]}
          。实际调用受会话规则限制。
        </p>
      )}
      {filtered && <p>匹配 {matches.length} 项</p>}
      <ul className="divide-y divide-line rounded-xl bg-sidebar px-3">
        {(filtered ? matches : names).map((name) => {
          const info = directory?.get(name);
          const label = info?.server ? name.slice(("mcp__" + info.server + "__").length) : name;
          return (
            <li key={name} className="py-2">
              <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                <code className="min-w-0 wrap-anywhere text-ink" title={name}>
                  {label}
                </code>
                {info?.autoCandidate !== undefined && (
                  <span>{info.autoCandidate ? "可自动发现" : "需指定服务"}</span>
                )}
              </div>
              {info?.description && info.description !== label && (
                <p className="mt-1 leading-5 wrap-anywhere">{info.description}</p>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
