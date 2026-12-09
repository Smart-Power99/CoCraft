import { AssistantRuntimeProvider, ThreadPrimitive, useExternalStoreRuntime } from "@assistant-ui/react";
import { useMemo, type ReactNode } from "react";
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
