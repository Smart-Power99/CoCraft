import { useChat } from "@ai-sdk/react";
import { useAISDKRuntime } from "@assistant-ui/ai-sdk";
import {
  AssistantRuntimeProvider, ComposerPrimitive, MessagePrimitive, ThreadPrimitive,
  useAui, useAuiState, type TextMessagePartComponent,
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
  <span className="speaker">CoCraft</span>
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
  const [drawing, setDrawing] = useState(false);
  const [uploading, setUploading] = useState(false);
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
  async function generate(prompt: string) {
    if (!prompt.trim() || generating.current || uploading || !imagesConfigured) return false;
    generating.current = true;
    setDrawing(true);
    setImageError("");
    try {
      const saved = await api<Artwork>("/api/threads/" + thread.id + "/images", "POST", { prompt: prompt.trim(), referenceIds: references });
      setImages(previous => [...previous, saved]);
      setReferences([]);
      onSaved();
      return true;
    } catch (error) { setImageError(errorText(error)); return false; }
    finally { generating.current = false; setDrawing(false); }
  }
  const creating = mode === "images";
  const needsSetup = creating ? !imagesConfigured : !chatConfigured;
  return <AssistantRuntimeProvider runtime={runtime}>
    {needsSetup && <div className="setup"><span>{creating ? "先选一个图片模型。" : "先选一个对话模型。"}</span><button className="link" onClick={onSettings}>设置模型</button></div>}
    <ThreadPrimitive.Root className="thread">
      <ThreadPrimitive.Viewport className="viewport">
        <div className="conversation-width">
          <ThreadPrimitive.Empty><div className="empty"><h2>想聊点什么？</h2></div></ThreadPrimitive.Empty>
          <ThreadPrimitive.Messages components={{ AssistantMessage, UserMessage }}/>
          {streaming && <p className="status" role="status">正在回复…</p>}
          {images.length > 0 && <details className="image-history" open={creating || undefined}>
            <summary>图片任务（{images.length}）</summary>
            <div className="gallery">{images.map(item => <figure key={item.id}>
              <img src={item.url} alt={item.prompt} loading="lazy"/>
              <figcaption>{item.prompt}</figcaption>
              <div className="art-actions">
                <button className="subtle" aria-pressed={references.includes(item.id)}
                  disabled={imageBusy || (!references.includes(item.id) && references.length === 4)}
                  onClick={() => {
                    setMode("images");
                    setReferences(previous => previous.includes(item.id) ? previous.filter(id => id !== item.id) : [...previous, item.id]);
                  }}>
                  {references.includes(item.id) ? "已选 · @图" + (references.indexOf(item.id) + 1) : "选作参考"}
                </button>
                <a className="link" href={item.url} download={"cocraft-" + item.id + "." + (item.mediaType === "image/jpeg" ? "jpg" : item.mediaType.split("/")[1])}>保存图片</a>
              </div>
            </figure>)}</div>
          </details>}
        </div>
      </ThreadPrimitive.Viewport>
      <div className="compose-wrap">
        {!creating && chat.error && <p className="error" role="alert">{errorText(chat.error)}</p>}
        {creating && imageError && <p className="error" role="alert">{imageError}</p>}
        <ConversationComposer creating={creating} onChangeMode={() => setMode(value => value === "chat" ? "images" : "chat")}
          needsSetup={needsSetup} streaming={streaming} imageBusy={imageBusy} drawing={drawing}
          canUpload={!imageBusy && imagesConfigured && references.length < 4} onUpload={upload} onGenerate={generate}
          skill={skill} skills={skills} onSkill={setSkill} references={references} images={images}
          onRemoveReference={id => setReferences(previous => previous.filter(value => value !== id))}/>
        {!creating && skill && <p className="skill-detail">{skills.find(item => item.slug === skill)?.description}</p>}
      </div>
    </ThreadPrimitive.Root>
  </AssistantRuntimeProvider>;
}

function ConversationComposer({
  creating, onChangeMode, needsSetup, streaming, imageBusy, drawing, canUpload, onUpload, onGenerate,
  skill, skills, onSkill, references, images, onRemoveReference,
}: {
  creating: boolean; onChangeMode: () => void; needsSetup: boolean; streaming: boolean;
  imageBusy: boolean; drawing: boolean; canUpload: boolean;
  onUpload: (file: File) => Promise<void>; onGenerate: (prompt: string) => Promise<boolean>;
  skill: string; skills: Skill[]; onSkill: (skill: string) => void; references: string[]; images: Artwork[];
  onRemoveReference: (id: string) => void;
}) {
  const aui = useAui();
  const prompt = useAuiState(state => state.composer.text);
  const input = useRef<HTMLTextAreaElement>(null);
  const uploadInput = useRef<HTMLInputElement>(null);
  const menu = useRef<HTMLDetailsElement>(null);
  const canGenerate = !!prompt.trim() && !imageBusy && !needsSetup;
  async function generate(event: FormEvent) {
    if (!creating) return;
    event.preventDefault();
    if (!canGenerate) return;
    if (await onGenerate(prompt) && aui.composer().getState().text === prompt) aui.composer().setText("");
  }
  return <ComposerPrimitive.Root className="composer" onSubmit={generate}>
    <input ref={uploadInput} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={event => {
      const file = event.currentTarget.files?.[0];
      event.currentTarget.value = "";
      if (file && canUpload) void onUpload(file);
    }}/>
    {creating && references.length > 0 && <div className="references" aria-label="已选参考图">
      {references.map((id, i) => <span key={id}><img alt="" src={images.find(image => image.id === id)?.url}/>@图{i + 1}
        <button type="button" aria-label={`移除参考图 ${i + 1}`} disabled={imageBusy} onClick={() => onRemoveReference(id)}>×</button>
      </span>)}
    </div>}
    <ComposerPrimitive.Input ref={input} aria-label={creating ? "图片描述" : "消息"}
      placeholder={creating ? "描述想生成或修改的图片…" : "写下你的想法…"}
      rows={2} maxRows={7} disabled={needsSetup || (creating && drawing)} submitMode={creating ? "none" : "enter"}
      cancelOnEscape={!creating} addAttachmentOnPaste={false}/>
    <div className={creating ? "compose-actions image-actions" : "compose-actions"}>
      <details className="attachment-menu" ref={menu} onBlur={event => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
      }} onKeyDown={event => {
        if (event.key !== "Escape" || !event.currentTarget.open) return;
        event.currentTarget.open = false;
        event.currentTarget.querySelector("summary")?.focus();
      }}>
        <summary className="subtle">＋ 附件</summary>
        <div className="attachment-menu__items">
          {creating && <button type="button" disabled={!canUpload} onClick={() => {
            if (menu.current) menu.current.open = false;
            uploadInput.current?.click();
          }}>添加参考图</button>}
          {creating ? <button type="button" disabled={imageBusy} onClick={() => {
            if (menu.current) menu.current.open = false;
            onChangeMode();
            if (!needsSetup) input.current?.focus();
          }}>返回对话</button> : <>
            <button type="button" onClick={() => {
              if (menu.current) menu.current.open = false;
              onChangeMode();
              input.current?.focus();
            }}>创作图片</button>
            <button type="button" disabled={!canUpload} onClick={() => {
              onChangeMode();
              if (menu.current) menu.current.open = false;
              uploadInput.current?.click();
            }}>添加参考图</button>
          </>}
        </div>
      </details>
      {creating ? <>
        <button type="button" className="subtle" disabled={imageBusy} onClick={onChangeMode}>返回对话</button>
        <span aria-live="polite">{drawing ? "正在生成…" : imageBusy ? "正在添加…" : ""}</span>
        <button className="primary" disabled={!canGenerate}>生成图片</button>
      </> : <>
        <label className="skill-select">技能<select aria-label="本轮技能" disabled={streaming} value={skill} onChange={event => onSkill(event.target.value)}>
          <option value="auto">自动选择</option>
          <option value="">日常对话</option>{skills.map(item => <option key={item.slug} value={item.slug} title={item.description}>{item.name}</option>)}
        </select></label>
        {streaming ? <ComposerPrimitive.Cancel className="primary">停止回复</ComposerPrimitive.Cancel>
          : <ComposerPrimitive.Send className="primary" disabled={needsSetup || undefined}>发送</ComposerPrimitive.Send>}
      </>}
    </div>
  </ComposerPrimitive.Root>;
}
