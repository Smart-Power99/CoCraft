import { Maximize2, BookOpen } from "lucide-react";
import { useImperativeHandle, useRef, type Ref } from "react";
import { DeepAgentComposer } from "./deep-agent-composer/DeepAgentComposer.tsx";
import type { DeepAgentComposerOptions } from "./deep-agent-composer/DeepAgentComposerEngine.js";

import type { DraftRange } from "../../lib/draft-edit.ts";
export type LeiBoxComposerHandle = {
  focus: (range?: DraftRange) => void;
  selection: () => DraftRange | undefined;
  attach: () => void;
  quick: (pos: number) => void;
};

/** React shell of the LeiBox agent composer. Text, files, send and stop are owned by the host. */
export function LeiBoxComposer({
  options,
  openPanel,
  handle,
}: {
  openPanel?: (section: "快捷提示" | "长文", range?: DraftRange) => void;
  options: DeepAgentComposerOptions;
  handle?: Ref<LeiBoxComposerHandle>;
}) {
  const host = useRef<HTMLDivElement>(null);
  useImperativeHandle(handle, () => {
    const input = () =>
      host.current
        ?.querySelector<HTMLElement>("[data-motion-surface]")
        ?.shadowRoot?.querySelector<HTMLTextAreaElement>("textarea");
    return {
      attach() {
        host.current
          ?.querySelector<HTMLElement>("[data-motion-surface]")
          ?.shadowRoot?.querySelector<HTMLInputElement>('input[type="file"]')
          ?.click();
      },
      quick(pos) {
        openPanel?.("快捷提示", [pos, pos]);
      },
      selection() {
        const area = input();
        return area ? [area.selectionStart, area.selectionEnd] : undefined;
      },
      focus(range) {
        const area = input();
        if (!area) return;
        area.focus({ preventScroll: true });
        area.setSelectionRange(range?.[0] ?? area.value.length, range?.[1] ?? area.value.length);
      },
    };
  }, [openPanel]);
  return (
    <div
      ref={host}
      className="lb-composer"
      onKeyDownCapture={(event) => {
        const area = event.nativeEvent.composedPath()[0];
        if (
          openPanel &&
          !options.disabled &&
          !event.nativeEvent.isComposing &&
          event.keyCode !== 229 &&
          !event.repeat &&
          (event.ctrlKey || event.metaKey) &&
          event.shiftKey &&
          (event.key.toLowerCase() === "e" || event.code === "Space")
        ) {
          event.preventDefault();
          openPanel(event.code === "Space" ? "快捷提示" : "长文");
          return;
        }
        if (
          event.nativeEvent.isComposing ||
          event.ctrlKey ||
          event.metaKey ||
          event.altKey ||
          !(area instanceof HTMLTextAreaElement)
        )
          return;
        if (
          event.key === "Backspace" &&
          area.selectionStart === 0 &&
          area.selectionEnd === 0 &&
          options.removePrefix
        ) {
          event.preventDefault();
          options.removePrefix();
          return;
        }
        if (openPanel || !["/", "$"].includes(event.key) || area.value) return;
        const trigger = (area.getRootNode() as ShadowRoot).querySelector<HTMLButtonElement>(
          "[data-plugin-trigger]",
        );
        if (trigger) {
          event.preventDefault();
          trigger.dataset.skillsOnly = String(event.key === "$");
          trigger.click();
        }
      }}
    >
      <DeepAgentComposer options={options} />
      {openPanel && (
        <div className="cc-write-actions">
          <button
            disabled={options.disabled}
            aria-label="快捷提示"
            title="快捷提示、应用与工具 (Ctrl/⌘ Shift Space)"
            onClick={() => openPanel("快捷提示")}
          >
            <BookOpen size={15} />
          </button>
          <button
            disabled={options.disabled}
            aria-label="展开输入框"
            title="展开输入框 (Ctrl/⌘ Shift E)"
            onClick={() => openPanel("长文")}
          >
            <Maximize2 size={14} />
          </button>
        </div>
      )}
    </div>
  );
}
