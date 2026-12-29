import { Boxes, PenTool, Code2, Shapes, Scan, Layers, Compass, Grid2X2 } from "lucide-react";
import { PluginIcon } from "./PluginPicker.tsx";
import "./selection.css";
const marks = [Boxes, PenTool, Code2, Shapes, Scan, Layers, Compass, Grid2X2];
export function SkillMark({ id }: { id: string }) {
  const n = [...id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 0);
  const Mark = marks[n % marks.length]!;
  return (
    <span
      className="skillMark"
      aria-hidden
      style={{ color: "hsl(" + (210 + (n % 78)) + " 60% 49%)" }}
    >
      {id.startsWith("user-") ? <Mark /> : <PluginIcon id={id} />}
    </span>
  );
}
export function Stack({ ids, limit = 5 }: { ids: string[]; limit?: number }) {
  return (
    <span className="skillStack" aria-hidden>
      {ids.slice(0, limit).map((id) => (
        <SkillMark key={id} id={id} />
      ))}
      {ids.length > limit && <b>+{ids.length - limit}</b>}
    </span>
  );
}
