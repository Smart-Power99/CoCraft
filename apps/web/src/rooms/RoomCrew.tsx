import { UsersRound, X } from "lucide-react";
import type { AgentProfile } from "@cocraft/protocol";
import { matchesGroup } from "../components/composition.ts";
import { groups } from "../components/skill-selection.ts";

export function RoomCrew({
  account,
  label,
  agent,
  ids,
  open,
  clear,
}: {
  account: string;
  label?: string;
  agent?: AgentProfile;
  ids: string[];
  open: () => void;
  clear: () => void;
}) {
  const active = !!label || ids.length > 0;
  const name = active ? groups(account).find((g) => matchesGroup(g, label, ids))?.name : undefined;
  const members = agent?.members?.map((n) => n.replace(/^✦/, "")).join("、");
  const count = new Set([...(agent?.skillIds ?? []), ...ids.filter((id) => !id.startsWith("mcp-"))])
    .size;
  const tools = ids.filter((id) => id.startsWith("mcp-")).length;
  const summary = [
    agent?.members?.length ? agent.members.length + " 位成员" : "",
    count ? count + " 项 Skills" : "",
    tools ? tools + " 项 MCP" : "",
  ]
    .filter(Boolean)
    .join("，");
  return (
    <div className="mixBar">
      <button aria-label="选择 Team" onClick={open} title={members || summary}>
        <UsersRound size={15} />
        <strong>{name ?? agent?.name ?? label?.replace(/^✦ /, "") ?? "选择 Team"}</strong>
        {summary && <span>{summary}</span>}
      </button>
      {active && (
        <button aria-label="移除 Team" onClick={clear}>
          <X size={15} />
        </button>
      )}
    </div>
  );
}
