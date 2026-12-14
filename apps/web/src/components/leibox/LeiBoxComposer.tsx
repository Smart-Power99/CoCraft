import { useImperativeHandle, useRef, type Ref } from "react";
import { DeepAgentComposer } from "./deep-agent-composer/DeepAgentComposer.tsx";
import type { DeepAgentComposerOptions } from "./deep-agent-composer/DeepAgentComposerEngine.js";

export type LeiBoxComposerHandle = { focus: () => void };

/** React shell of the LeiBox agent composer. Text, files, send and stop are owned by the host. */
export function LeiBoxComposer({
  options,
  handle,
}: {
  options: DeepAgentComposerOptions;
  handle?: Ref<LeiBoxComposerHandle>;
}) {
  const host = useRef<HTMLDivElement>(null);
  useImperativeHandle(
    handle,
    () => ({
      focus() {
        const surface = host.current?.querySelector<HTMLElement>("[data-motion-surface]");
        const area = surface?.shadowRoot?.querySelector<HTMLTextAreaElement>("textarea");
        if (!area) return;
        area.focus();
        area.setSelectionRange(area.value.length, area.value.length);
      },
    }),
    [],
  );
  return (
    <div
      ref={host}
      className="lb-composer"
      onKeyDownCapture={(event) => {
        const area = event.nativeEvent.composedPath()[0];
        if (
          event.key !== "/" ||
          event.nativeEvent.isComposing ||
          event.metaKey ||
          event.ctrlKey ||
          event.altKey ||
          !(area instanceof HTMLTextAreaElement) ||
          area.value
        )
          return;
        const trigger = (area.getRootNode() as ShadowRoot).querySelector<HTMLButtonElement>(
          "[data-plugin-trigger]",
        );
        if (trigger) {
          event.preventDefault();
          trigger.click();
        }
      }}
    >
      <DeepAgentComposer options={options} />
    </div>
  );
}
