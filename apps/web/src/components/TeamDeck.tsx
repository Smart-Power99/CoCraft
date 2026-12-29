import { CraftMark } from "./CraftMark.tsx";
import { Check, ArrowUpRight, UsersRound } from "lucide-react";
import { type SkillSummary } from "@cocraft/protocol";
import type { Recipe } from "./recipes.ts";
import "./teams.css";

export function Print({ art }: { art?: number }) {
  return (
    <svg
      className="deckPrint"
      aria-hidden="true"
      viewBox="0 0 136 82"
      fill="none"
      stroke="#25221e"
      strokeWidth="1.7"
      strokeLinejoin="round"
      strokeLinecap="round"
    >
      <g transform="translate(68 42) rotate(-10)">
        {art === 0 ? (
          <>
            <rect x="-33" y="-26" width="76" height="54" rx="4" fill="#242220" />
            <rect x="-39" y="-30" width="76" height="54" rx="4" fill="#fffaf2" />
            <path d="M-39-19H37M-32-24h1m5 0h1m5 0h1" />
            <path d="M-31-12h27v28h-27z" fill="#fa713a" />
            <path d="M4-10h23M4-3h16M4 4h20" />
            <path d="M12 4l8 30 6-9 8 9 6-6-9-9 11-2z" fill="#ffce44" />
          </>
        ) : art === 1 ? (
          <>
            <path d="M-42-20h58v46h-58z" fill="#232220" />
            <path d="M-38-26h58v46h-58z" fill="#fffaf2" />
            <path d="M-30-16h21m-21 8h40m-40 8h29m-29 8h23" />
            <path d="M23 10l20 22" strokeWidth="10" />
            <circle cx="12" cy="-4" r="22" fill="#6188f9" />
            <circle cx="12" cy="-4" r="17" fill="#f7fcff" />
            <path d="M0 2l10-11 5 6 8-10" strokeWidth="3" />
          </>
        ) : art === 2 ? (
          <>
            <path d="M-38-26h59v57h-59z" fill="#262220" />
            <path d="M-33-30h59v57h-59z" fill="#fffaf2" />
            <path d="M-25-20h34M-25-11H0m-25 10H6m-31 10h13" />
            <g transform="rotate(47 18 0)">
              <path d="M11-35h15v57l-7.5 14L11 22z" fill="#ffba29" />
              <path d="M11-25h15v5H11zM11 22h15l-7.5 14z" fill="#fffaf2" />
              <path d="M19-20v42" />
            </g>
          </>
        ) : art === 3 ? (
          <>
            <rect x="-37" y="-24" width="77" height="54" rx="4" fill="#232220" />
            <rect x="-42" y="-28" width="77" height="54" rx="4" fill="#fffaf2" />
            <path d="M-31 15V3h11v12zm19 0v-23h11v23zM7 15v-33h11v33z" fill="#66bd90" />
            <path d="m-33-6 17-12 4 4 18-13m-8-1 9 0-1 8" />
            <circle cx="28" cy="15" r="13" fill="#ffcd45" />
            <path d="M28 2v13h13" />
          </>
        ) : (
          <>
            <g transform="translate(-29 -29)" color="#ed551b">
              <CraftMark size={58} />
            </g>
          </>
        )}
      </g>
      <path d="m14 21 3-9 3 9 8 3-8 3-3 9-3-9-8-3zM114 55h12m-6-6v12" fill="#fffaf2" />
    </svg>
  );
}
export function TeamDeck({
  teams,
  skills,
  choose,
  manage,
  active,
}: {
  teams: Recipe[];
  skills: SkillSummary[];
  choose: (g: Recipe) => void;
  manage: () => void;
  active?: Recipe;
}) {
  return (
    <section className="teamDeck">
      <header>
        <strong>共创团队</strong>
        <button onClick={manage}>
          管理团队 <ArrowUpRight size={14} />
        </button>
      </header>
      {!teams.length && <p>还没有可用团队，可在「管理团队」里添加。</p>}
      <div>
        {teams.map((g) => {
          const names = g.ids.map((id) => skills.find((s) => s.id === id)?.name ?? id);
          return (
            <button
              key={JSON.stringify([g.name, g.art])}
              data-art={g.art}
              title={[...g.members, ...names].join(" · ")}
              aria-pressed={active === g}
              onClick={() => choose(g)}
            >
              <div>
                <Print art={g.art} />
                {active === g && <Check size={18} />}
              </div>
              <strong>{g.name}</strong>
              <p>{g.about}</p>
              <small>
                <UsersRound size={13} />
                {g.members.length ? g.members.length + " 个角色" : "我的团队"}
                {names.length ? " · " + names.length + " 项技能" : ""}
              </small>
            </button>
          );
        })}
      </div>
    </section>
  );
}
