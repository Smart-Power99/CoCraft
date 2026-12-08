/*! Adapted from Bencho Image Compare (MIT, Lorenzo Cabra). License: /licenses/bencho-image-compare.txt */
// https://github.com/cabralorenzo/bencho/blob/2702ce8f983519794a9268bb61abd8c282b66fa7/blocks/image-compare/Compare.tsx
import { useState, type CSSProperties } from "react";
import "./image-compare.css";

type ImageVersion = { url: string; title: string };

export function ImageCompare({ before, after, onUnavailable }: {
  before: ImageVersion;
  after: ImageVersion;
  onUnavailable: () => void;
}) {
  const [position, setPosition] = useState(50);

  return <div className="image-compare">
    <div className="image-compare__labels">
      <span>基准版 · {before.title}</span>
      <span>目标版 · {after.title}</span>
    </div>
    <div className="image-compare__frame" style={{ "--split": `${position}%` } as CSSProperties}>
      <img src={after.url} alt={after.title} referrerPolicy="no-referrer" onError={onUnavailable} />
      <img className="image-compare__before" src={before.url} alt={before.title} referrerPolicy="no-referrer" onError={onUnavailable} />
      <span className="image-compare__divider" aria-hidden="true" />
    </div>
    <label className="image-compare__control">
      <span>基准版显示比例</span>
      <input type="range" min="0" max="100" value={position} aria-valuetext={`${position}%`}
        onChange={event => setPosition(event.currentTarget.valueAsNumber)} />
    </label>
  </div>;
}
