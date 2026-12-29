import { resolveMember } from "@cocraft/protocol";
import { useState, useEffect } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { MemberRow } from "./TeamActivity.tsx";
import { Crown, Settings2, X } from "lucide-react";
import { TeamFace, faceName } from "./TeamFace.tsx";
import { presetFor, agentMention, agentLabel, type AgentProfile } from "@cocraft/protocol";
import { api, describeError } from "../api.ts";
import type { Turn } from "../conversation.ts";
import { assignments } from "../team.ts";

export function TeamBar({
  actualOnly,
  sessionId,
  turns,
  resume,
  draft,
  editing,
  choose,
  settings,
}: {
  actualOnly?: boolean;
  sessionId?: string;
  turns: Turn[];
  resume: (label: string) => void;
  draft?: string;
  editing: boolean;
  choose: (agent: AgentProfile) => void;
  settings: () => void;
}) {
  const [agents, setAgents] = useState<AgentProfile[]>([]);
  const [member, setMember] = useState<string>();
  const [error, setError] = useState("");
  const previous = turns.findLast((t) => t.kind === "user" && agentMention(t.text));
  const label = draft ?? (previous?.kind === "user" ? agentMention(previous.text) : undefined);
  useEffect(() => {
    if (!label || editing || presetFor(label)) return;
    let current = true;
    setError("");
    setMember(undefined);
    api.agents().then(
      (r) => {
        if (current) setAgents(r.agents);
      },
      (e) => {
        if (current) setError(describeError(e));
      },
    );
    return () => {
      current = false;
    };
  }, [label, editing]);
  if (!label) return null;
  if (error && !presetFor(label))
    return (
      <p className="workbench-column text-sm text-danger" role="alert">
        {error}
      </p>
    );
  const lead = agents.find((a) => agentLabel(a) === label);
  const auto = presetFor(label);
  if (!auto && !lead?.members?.length) return null;
  const ids = new Set(
    turns.flatMap((t) => (t.kind === "user" && agentMention(t.text) === label ? [t.runId] : [])),
  );
  const records = turns
    .slice()
    .reverse()
    .flatMap((t) => (t.kind === "assistant" && ids.has(t.runId) ? assignments(t) : []));
  if (actualOnly && !records.length) return null;
  const people = actualOnly
    ? [...new Set(records.map((j) => j.label))]
    : auto
      ? [...new Set([...records.map((j) => j.label), ...auto.members])]
      : (lead?.members ?? [])
          .map((name) => resolveMember(agents, name))
          .filter((a): a is AgentProfile => !!a)
          .map(agentLabel);
  const history = records.filter((j) => j.label === member);
  return (
    <aside
      aria-label="团队成员"
      className="workbench-column flex shrink-0 items-center gap-2 pb-2 text-sm"
    >
      <div className="flex min-w-0 items-center gap-1 overflow-x-auto py-1 [scrollbar-width:none]">
        <button
          type="button"
          className="flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full bg-chip px-3 py-1.5 font-medium hover:bg-hover"
          title="继续由队长协调"
          onClick={() => (lead ? choose(lead) : resume(label))}
        >
          <TeamFace label={auto ? "队长" : label} />
          <Crown size={15} className="text-accent" />
          {auto ? "队长" : faceName(label)}
        </button>
        {people.length > 0 && <span className="mx-1 h-4 w-px shrink-0 bg-line" />}
        {people.map((name) => (
          <button
            type="button"
            key={name}
            aria-label={"查看成员成果 · " + name}
            title={"查看成员成果 · " + name}
            className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-1.5 py-1 text-muted sm:px-2.5 hover:bg-hover hover:text-fg"
            onClick={() => setMember(name)}
          >
            <span className="relative">
              <TeamFace label={name} />
              {records.some((j) => j.label === name && j.state === "执行中") && (
                <span
                  className="absolute right-0 bottom-0 size-2 rounded-full bg-accent ring-2 ring-bg"
                  aria-label="执行中"
                />
              )}
            </span>
            <span className={actualOnly ? "inline" : "hidden sm:inline"}>
              {faceName(name)}
            </span>{" "}
          </button>
        ))}
      </div>
      <button
        type="button"
        aria-label="团队设置"
        className="cursor-pointer rounded-full p-2 text-muted hover:bg-chip"
        onClick={settings}
      >
        <Settings2 size={17} />
      </button>
      <Dialog.Root
        open={!!member}
        onOpenChange={(open) => {
          if (!open) setMember(undefined);
        }}
      >
        <Dialog.Portal>
          <Dialog.Backdrop className="fixed inset-0 z-40 bg-black/20 backdrop-blur-sm" />
          <Dialog.Popup className="fixed inset-y-0 right-0 z-50 flex w-full max-w-lg flex-col bg-bg text-fg shadow-xl sm:rounded-l-3xl">
            <div className="flex items-center justify-between border-b border-line p-5">
              <Dialog.Title className="font-semibold">{member}</Dialog.Title>
              <Dialog.Close
                aria-label="关闭成员成果"
                className="cursor-pointer rounded-full p-1.5 hover:bg-hover"
              >
                <X size={18} />
              </Dialog.Close>
            </div>
            <div className="flex-1 overflow-auto px-5">
              <Dialog.Description className="pt-4 text-sm text-muted">
                {history.length ? "本次会话的操作与交付" : "还没有分配给该成员的任务"}
              </Dialog.Description>
              {history.map((j, i) => (
                <MemberRow sessionId={sessionId} key={j.tool.id + i} job={j} expanded={i === 0} />
              ))}
            </div>
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    </aside>
  );
}
