import { teamPresets } from "@cocraft/protocol";
import { PanelsTopLeft, ScanSearch, PenLine, WandSparkles, Settings2 } from "lucide-react";
import { TeamFace } from "./TeamFace.tsx";
export const marks = [WandSparkles, PanelsTopLeft, ScanSearch, PenLine];
const posters = ["Form a team", "Make it real", "Find the signal", "Tell a story"];
export function TeamPosters({
  label,
  choose,
  busy,
  adjust,
}: {
  label?: string;
  choose: (label: string) => void;
  busy?: boolean;
  adjust?: (members: readonly string[]) => void;
}) {
  return (
    <div className="posterGrid">
      {teamPresets.map((p, i) => {
        const Mark = marks[i]!;
        const on = label === p.label;
        return (
          <div className="posterWrap" key={p.label}>
            <button aria-pressed={on} disabled={busy} onClick={() => choose(p.label)}>
              <div className="crewPoster" data-design={i} aria-hidden>
                <b>{posters[i]}.</b>
                <Mark />
              </div>
              <strong>{p.label.slice(2)}</strong>
              <small>{p.about}</small>
              <div className="posterFoot">
                <span title={p.members.join("、")}>
                  {(p.members.length ? p.members : ["队长"]).map((person) => (
                    <TeamFace key={person} label={person} />
                  ))}
                </span>
                <em>{on ? "已选择" : label ? "替换" : "选择"}</em>
              </div>
            </button>
            {adjust && p.members.length > 0 && (
              <button
                className="adjustTeam"
                disabled={busy}
                aria-label={"调整 " + p.label.slice(2)}
                onClick={() => adjust(p.members)}
              >
                <Settings2 size={15} />
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}
