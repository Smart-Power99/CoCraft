import { useChat } from "@ai-sdk/react";
import { useAISDKRuntime } from "@assistant-ui/ai-sdk";
import {
  AssistantRuntimeProvider, ComposerPrimitive, MessagePrimitive, ThreadPrimitive,
  type TextMessagePartComponent,
} from "@assistant-ui/react";
import { DefaultChatTransport } from "ai";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import Markdown from "react-markdown";
import { api, errorText, type Artwork, type SavedThread, type Skill } from "./api";

const MarkdownText: TextMessagePartComponent = ({ text }) => <Markdown
  skipHtml
  components={{
    a: ({ children, href }) => <a href={href} target="_blank" rel="noreferrer">{children}</a>,
    img: ({ alt }) => <span>{alt || "图片"}</span>,
  }}
>{text}</Markdown>;
const AssistantMessage = () => <MessagePrimitive.Root className="message assistant">
  <span className="speaker">we-family</span>
  <div className="prose"><MessagePrimitive.Parts components={{
    Text: MarkdownText,
    tools: { by_name: { load_skill: () => null } },
  }}/></div>
</MessagePrimitive.Root>;
const UserMessage = () => <MessagePrimitive.Root className="message user">
  <span className="speaker">我</span><div className="user-text"><MessagePrimitive.Parts/></div>
</MessagePrimitive.Root>;

type Props = {
  thread: SavedThread; skills: Skill[]; onActivity: (running: boolean) => void;
  onSaved: () => void; onSettings: () => void; chatConfigured: boolean; imagesConfigured: boolean;
};

export function Conversation({ thread, skills, onActivity, onSaved, onSettings, chatConfigured, imagesConfigured }: Props) {
  const [mode, setMode] = useState<"chat" | "images">("chat");
  const needsSetup = mode === "chat" ? !chatConfigured : !imagesConfigured;
  const [references, setReferences] = useState<string[]>([]);
  const [skill, setSkill] = useState("auto");
  const selected = useRef(skill);
  selected.current = skill;
  const transport = useMemo(() => new DefaultChatTransport({
    api: "/api/chat",
    prepareSendMessagesRequest: ({ id, messages }) => ({
      body: { id, messages: messages.slice(-1), skill: selected.current === "auto" ? undefined : selected.current || null },
    }),
  }), []);
  const chat = useChat({
    id: thread.id, messages: thread.messages, transport,
    onFinish: onSaved,
  });
  const runtime = useAISDKRuntime(chat, { joinStrategy: "none" });
  const [images, setImages] = useState(thread.images);
  const [prompt, setPrompt] = useState("");
  const [drawing, setDrawing] = useState(false);
  const [uploading, setUploading] = useState(false);
  const uploadInput = useRef<HTMLInputElement>(null);
  const imageBusy = drawing || uploading;
  const generating = useRef(false);
  const [imageError, setImageError] = useState("");
  const streaming = chat.status === "submitted" || chat.status === "streaming";
  useEffect(() => { onActivity(streaming || imageBusy); }, [streaming, imageBusy, onActivity]);
  async function upload(file: File) {
    setUploading(true);
    setImageError("");
    try {
      if (file.size > 30 * 1024 * 1024) throw new Error("图片超过 30 MiB");
      const path = "/api/threads/" + thread.id + "/images/upload?name=" + encodeURIComponent(file.name);
      const saved = await api<Artwork>(path, "POST", file);
      setImages(previous => [...previous, saved]);
      setReferences(previous => previous.length < 4 ? [...previous, saved.id] : previous);
      onSaved();
    } catch (error) { setImageError(errorText(error)); }
    finally { setUploading(false); }
  }
  async function generate(event: FormEvent) {
    event.preventDefault();
    if (!prompt.trim() || generating.current || uploading) return;
    generating.current = true;
    setDrawing(true);
    setImageError("");
    try {
      const saved = await api<Artwork>("/api/threads/" + thread.id + "/images", "POST", { prompt: prompt.trim(), referenceIds: references });
      setImages(previous => [...previous, saved]);
      setPrompt("");
      setReferences([]);
      onSaved();
    } catch (error) { setImageError(errorText(error)); }
    finally { generating.current = false; setDrawing(false); }
  }
  return <AssistantRuntimeProvider runtime={runtime}>
    <div className="workspace-tabs" role="group" aria-label="当前对话的内容">
      <button aria-pressed={mode === "chat"} onClick={() => setMode("chat")}>对话</button>
      <button aria-pressed={mode === "images"} onClick={() => setMode("images")}>图片{images.length > 0 && <span className="count">{images.length}</span>}</button>
    </div>
    {needsSetup && <div className="setup"><span>{mode === "chat" ? "先选一个对话模型。" : "先选一个图片模型。"}</span><button className="link" onClick={onSettings}>设置模型</button></div>}
    <div className="surface" hidden={mode !== "chat"}>
      <ThreadPrimitive.Root className="thread">
        <ThreadPrimitive.Viewport className="viewport">
          <div className="conversation-width">
            <ThreadPrimitive.Empty><div className="empty"><h2>想聊点什么？</h2></div></ThreadPrimitive.Empty>
            <ThreadPrimitive.Messages components={{ AssistantMessage, UserMessage }}/>
            {streaming && <p className="status" role="status">正在回复…</p>}
          </div>
        </ThreadPrimitive.Viewport>
        <div className="compose-wrap">
          {chat.error && <p className="error" role="alert">{errorText(chat.error)}</p>}
          <ComposerPrimitive.Root className="composer">
            <ComposerPrimitive.Input aria-label="消息" placeholder="写下你的想法…" rows={2} maxRows={7} disabled={needsSetup}/>
            <div className="compose-actions">
              <label className="skill-select">技能<select aria-label="本轮技能" disabled={streaming} value={skill} onChange={e => setSkill(e.target.value)}>
                <option value="auto">自动选择</option>
                <option value="">日常对话</option>{skills.map(item => <option key={item.slug} value={item.slug} title={item.description}>{item.name}</option>)}
              </select></label>
              {streaming ? <ComposerPrimitive.Cancel className="primary">停止回复</ComposerPrimitive.Cancel> :
                <ComposerPrimitive.Send className="primary" disabled={!chatConfigured || undefined}>发送</ComposerPrimitive.Send>}
            </div>
          </ComposerPrimitive.Root>
          {skill && <p className="skill-detail">{skills.find(item => item.slug === skill)?.description}</p>}
        </div>
      </ThreadPrimitive.Root>
    </div>
    <div className="surface" hidden={mode !== "images"}>
      <div className="image-space">
        <div className="viewport"><div className="conversation-width">
          {images.length ? <div className="gallery">{images.map(item => <figure key={item.id}>
            <img src={item.url} alt={item.prompt} loading="lazy"/>
            <figcaption>{item.prompt}</figcaption>
            <div className="art-actions">
              <button className="subtle" aria-pressed={references.includes(item.id)}
                disabled={imageBusy || (!references.includes(item.id) && references.length === 4)}
                onClick={() => setReferences(previous => previous.includes(item.id) ? previous.filter(id => id !== item.id) : [...previous, item.id])}>
                {references.includes(item.id) ? "已选 · @图" + (references.indexOf(item.id) + 1) : "选作参考"}
              </button>
              <a className="link" href={item.url} download={"we-family-" + item.id + "." + (item.mediaType === "image/jpeg" ? "jpg" : item.mediaType.split("/")[1])}>保存图片</a>
            </div>
          </figure>)}</div> : <div className="empty"><h2>想画些什么？</h2></div>}
        </div></div>
        <div className="compose-wrap">
          {imageError && <p className="error" role="alert">{imageError}</p>}
          <form className="composer" onSubmit={generate}>
            <input ref={uploadInput} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={e => {
              const file = e.currentTarget.files?.[0];
              e.currentTarget.value = "";
              if (file) void upload(file);
            }}/>
            {references.length > 0 && <div className="references" aria-label="已选参考图">
              {references.map((id, i) => <span key={id}><img alt="" src={images.find(image => image.id === id)?.url}/>@图{i + 1}</span>)}
            </div>}
            <textarea aria-label="图片描述" placeholder={references.length ? "可以用 @图1 指定参考图，描述想怎样调整…" : "描述画面、构图和用途…"} value={prompt} rows={2} disabled={drawing || needsSetup} onChange={e => setPrompt(e.target.value)}/>
            <div className="compose-actions image-actions">
              <button type="button" className="subtle" disabled={imageBusy} onClick={() => uploadInput.current?.click()}>添加参考图</button>
              <span aria-live="polite">{drawing ? "正在生成…" : uploading ? "正在添加…" : ""}</span>
              <button className="primary" disabled={!prompt.trim() || imageBusy || needsSetup}>生成图片</button>
            </div>
          </form>
        </div>
      </div>
    </div>
  </AssistantRuntimeProvider>;
}
