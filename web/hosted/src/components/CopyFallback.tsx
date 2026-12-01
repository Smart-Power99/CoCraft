import { useEffect, useRef } from "react";
import { Ink } from "../ink";

type CopyFallbackProps = {
  value: string;
  multiline?: boolean;
  hint?: string;
  onClose?: () => void;
};

export function CopyFallback({
  value,
  multiline = false,
  hint = "这个浏览器不支持一键复制，请长按上面的链接复制。",
  onClose,
}: CopyFallbackProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    const el = multiline ? textareaRef.current : inputRef.current;
    if (!el) return;
    el.focus();
    el.select();
    try {
      el.setSelectionRange(0, value.length);
    } catch {
      // ignore selection error
    }
  }, [multiline, value]);

  return (
    <div className="copy-fallback ink-host">
      <Ink seed="copy-fallback" shape="rect" radius={6} className="ink-frame--pencil" />
      {multiline ? (
        <textarea
          ref={textareaRef}
          className="copy-fallback__textarea"
          readOnly
          rows={6}
          value={value}
          aria-label="可手动复制的内容"
          onFocus={(e) => e.currentTarget.select()}
        />
      ) : (
        <input
          ref={inputRef}
          type="text"
          className="copy-fallback__input"
          readOnly
          value={value}
          aria-label="可手动复制的链接"
          onFocus={(e) => e.currentTarget.select()}
        />
      )}
      <div className="copy-fallback__foot">
        <span className="copy-fallback__hint">{hint}</span>
        {onClose ? (
          <button type="button" className="btn-link btn-link--compact" onClick={onClose}>
            收起
          </button>
        ) : null}
      </div>
    </div>
  );
}
