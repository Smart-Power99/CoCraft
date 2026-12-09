import { useImperativeHandle, useRef, type Ref } from "react";
import { DeepAgentComposer } from "./deep-agent-composer/DeepAgentComposer";
import type { DeepAgentComposerOptions } from "./deep-agent-composer/DeepAgentComposerEngine.js";

export type LeiBoxComposerHandle = { focus: () => void };

// LeiBox「Agent 对话输入框」的 React 外壳。文本、附件、发送和停止都由宿主控制，
// 组件只负责输入面、附件缩略项、思考强度菜单与发送/停止按钮。
export function LeiBoxComposer({ options, handle }: { options: DeepAgentComposerOptions; handle?: Ref<LeiBoxComposerHandle> }) {
  const host = useRef<HTMLDivElement>(null);
  useImperativeHandle(handle, () => ({
    focus() {
      const surface = host.current?.querySelector<HTMLElement>("[data-motion-surface]");
      surface?.shadowRoot?.querySelector<HTMLTextAreaElement>("textarea")?.focus();
    },
  }), []);
  return <div ref={host} className="lb-composer"><DeepAgentComposer options={options} /></div>;
}
