import { agentFaces } from "@cocraft/protocol";
const faces: [RegExp, string][] = [
  [/队长|主控|自动团队/, "master"],
  [/分镜|视觉|动效/, "optimizer"],
  [/系统架构/, "architect"],
  [/执行统筹/, "router"],
  [/前端/, "executor"],
  [/无障碍|测试|审核|复核|审查|校对|审计|质检/, "auditor"],
  [/调研|研究|资料|事实/, "researcher"],
  [/架构|策划|需求|路线|规划/, "architect"],
  [/优化|编辑|润色|体验/, "optimizer"],
  [/分析|整合|汇总/, "synthesizer"],
  [/翻译|本地化/, "translator"],
  [/设计|执行|实现|作者|撰稿/, "executor"],
];
export function TeamFace({ label, size = 24 }: { label: string; size?: number }) {
  const custom = agentFaces.find((face) => label.startsWith(face + " "));
  const face = faces.find(([match]) => match.test(label))?.[1] ?? "router";
  const shape = "grid shrink-0 place-items-center rounded-full bg-chip ring-2 ring-bg";
  return custom ? (
    <span
      className={shape}
      style={{ width: size, height: size, fontSize: size * 0.68 }}
      aria-hidden="true"
    >
      {custom}
    </span>
  ) : (
    <img
      className={shape}
      width={size}
      height={size}
      alt=""
      src={import.meta.env.BASE_URL + "team/" + face + ".webp"}
    />
  );
}
export const faceName = (label: string) =>
  agentFaces.some((face) => label.startsWith(face + " "))
    ? label.slice(label.indexOf(" ") + 1)
    : label;
