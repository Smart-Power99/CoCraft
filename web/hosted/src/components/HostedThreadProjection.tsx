import { AssistantRuntimeProvider, ThreadPrimitive, useExternalStoreRuntime } from "@assistant-ui/react";
import { useMemo, type ReactNode } from "react";
import type { Message } from "../api/types";
import { toAssistantMessage } from "../state/chat-projection";

type Props = {
  messages: Message[];
  onNew: (text: string) => Promise<void>;
  children: (message: Message, index: number) => ReactNode;
};

// The existing HTTP/SSE adapter owns history, branches, pending sends and all mutations.
// No SDK transport, local assistant generation or client tool execution is installed here.
export function HostedThreadProjection({ messages, onNew, children }: Props) {
  const source = useMemo(() => new Map(messages.map((message, index) => [message.id, { message, index }])), [messages]);
  const runtime = useExternalStoreRuntime<Message>({
    messages, convertMessage: toAssistantMessage,
    isRunning: messages.some(message => message.kind === "ai" && message.status === "streaming"),
    onNew: async message => {
      if (message.content.some(part => part.type !== "text") || message.attachments?.length) throw new Error("请使用消息输入区发送附件。");
      await onNew(message.content.filter(part => part.type === "text").map(part => part.text).join("\n"));
    },
  });
  return <AssistantRuntimeProvider runtime={runtime}>
    <ThreadPrimitive.Messages>{({ message }) => {
      const record = source.get(message.id);
      // Runtime optimistic placeholders are not server facts; pending UI is owned by useRoom.
      if (!record) return null;
      const text = message.content.filter(part => part.type === "text").map(part => part.text).join("");
      return children({ ...record.message, text }, record.index);
    }}</ThreadPrimitive.Messages>
  </AssistantRuntimeProvider>;
}
