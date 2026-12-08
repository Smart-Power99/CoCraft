import { ComposerPrimitive, useAui, useAuiState, AssistantRuntimeProvider, ThreadPrimitive, useExternalStoreRuntime } from "@assistant-ui/react";
import { useCallback, useEffect, useMemo, useRef, type ReactNode, type SetStateAction } from "react";
import { ComposerContent, type ComposerInputProps, type ComposerProps } from "./Composer";
import type { Message } from "../api/types";
import { toAssistantMessage } from "../state/chat-projection";

// HTTP/SSE owns messages, branches, pending sends and run mutations.
export function HostedThreadRuntime({ messages, children }: { messages: Message[]; children: ReactNode }) {
  const runtime = useExternalStoreRuntime<Message>({
    messages, convertMessage: toAssistantMessage,
    isRunning: messages.some(message => message.kind === "ai" && message.status === "streaming"),
    onNew: async () => { throw new Error("请从 CoCraft 消息输入区发送。"); },
  });
  return <AssistantRuntimeProvider runtime={runtime}>{children}</AssistantRuntimeProvider>;
}

export function HostedThreadMessages({ messages, children }: {
  messages: Message[]; children: (message: Message, index: number) => ReactNode;
}) {
  const source = useMemo(() => new Map(messages.map((message, index) => [message.id, { message, index }])), [messages]);
  return <ThreadPrimitive.Messages>{({ message }) => {
    const record = source.get(message.id);
    if (!record) return null;
    const text = message.content.filter(part => part.type === "text").map(part => part.text).join("");
    return children({ ...record.message, text }, record.index);
  }}</ThreadPrimitive.Messages>;
}

function AgentInput(props: ComposerInputProps) {
  return <ComposerPrimitive.Input {...props} submitMode="none" cancelOnEscape={false}
    addAttachmentOnPaste={false} autoFocus={false} />;
}

export function AgentComposer(props: ComposerProps) {
  const aui = useAui();
  const text = useAuiState(state => state.composer.text);
  const initialText = useRef(props.initialText);
  useEffect(() => {
    if (!initialText.current) return;
    aui.composer().setText(initialText.current);
    initialText.current = undefined;
  }, [aui]);
  const setText = useCallback((next: SetStateAction<string>) => {
    const composer = aui.composer();
    composer.setText(typeof next === "function" ? next(composer.getState().text) : next);
  }, [aui]);
  return <ComposerContent {...props} text={text} setText={setText} AgentInput={AgentInput} />;
}
