import { useEffect, useRef, useState } from "react";
import { ArrowUp, Image, Smile, X, LoaderCircle } from "lucide-react";
import { sessionFileMaxBytes, sessionFileMaxMiB } from "@cocraft/protocol";

const faces =
  "😀 😄 😂 🥹 😊 😍 🤩 😎 🤔 🫡 😅 🙃 😭 😮 😴 🥳 👍 👎 👏 🙌 👌 🤝 🙏 💪 ❤️ 🔥 🎉 ✨ 💡 🚀 👀 ✅ 🌹 🍀 ☕ 🎨".split(
    " ",
  );
const formats = ["image/png", "image/jpeg", "image/gif", "image/webp"];
export function ChatComposer({
  text,
  write,
  photo,
  attach,
  sending,
  send,
  fail,
}: {
  text: string;
  write: (s: string) => void;
  photo?: File;
  attach: (f?: File) => void;
  sending: boolean;
  send: () => Promise<void>;
  fail: (e: Error) => void;
}) {
  const [open, toggle] = useState(false),
    [src, preview] = useState("");
  const picker = useRef<HTMLInputElement>(null),
    input = useRef<HTMLTextAreaElement>(null),
    tray = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!photo) {
      preview("");
      return;
    }
    const url = URL.createObjectURL(photo);
    preview(url);
    return () => URL.revokeObjectURL(url);
  }, [photo]);
  useEffect(() => {
    if (!open) return;
    function outside(e: PointerEvent) {
      if (!tray.current?.contains(e.target as Node)) toggle(false);
    }
    function escape(e: KeyboardEvent) {
      if (e.key === "Escape") {
        toggle(false);
        input.current?.focus();
      }
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);
  function select(f?: File) {
    if (!f || sending) return;
    if (!formats.includes(f.type)) return fail(new Error("请选择 PNG、JPG、WebP 或 GIF 图片。"));
    if (!f.size || f.size > sessionFileMaxBytes)
      return fail(new Error("图片不能为空，且不能超过 " + sessionFileMaxMiB + " MB。"));
    attach(f);
  }
  function insert(face: string) {
    const node = input.current!;
    const start = node.selectionStart,
      end = node.selectionEnd;
    const value = text.slice(0, start) + face + text.slice(end);
    if (value.length > node.maxLength) return fail(new Error("消息过长，请删减后再添加表情。"));
    write(value);
    toggle(false);
    requestAnimationFrame(() => {
      node.focus();
      node.setSelectionRange(start + face.length, start + face.length);
    });
  }
  async function submit() {
    if (sending || (!text.trim() && !photo)) return;
    toggle(false);
    await send();
    requestAnimationFrame(() => input.current?.focus());
  }
  return (
    <div className="ccComposer">
      {photo && src && (
        <div className="ccPending">
          <img src={src} alt="待发送图片" />
          <button aria-label="移除图片" disabled={sending} onClick={() => attach()}>
            <X />
          </button>
        </div>
      )}
      <div className="ccComposeRow">
        <div className="ccChatField">
          <textarea
            ref={input}
            aria-label="聊天消息"
            placeholder={photo ? "给图片配句话…" : "发送群聊消息…"}
            rows={1}
            value={text}
            disabled={sending}
            maxLength={10000}
            onPaste={(e) => {
              const f = Array.from(e.clipboardData.files).find((f) => f.type.startsWith("image/"));
              if (f) {
                e.preventDefault();
                select(f);
              }
            }}
            onChange={(e) => write(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void submit();
              }
            }}
          />
          <div className="ccChatActions" ref={tray}>
            <button
              type="button"
              title="选择表情"
              aria-label="选择表情"
              aria-expanded={open}
              disabled={sending}
              onClick={() => toggle(!open)}
            >
              <Smile />
            </button>
            <button
              type="button"
              title="添加图片"
              aria-label="添加图片"
              disabled={sending}
              onClick={() => {
                toggle(false);
                picker.current?.click();
              }}
            >
              <Image />
            </button>
            <input
              ref={picker}
              aria-label="群聊图片"
              hidden
              type="file"
              accept={formats.join(",")}
              onChange={(e) => {
                select(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
            {open && (
              <div className="ccFaces" role="group" aria-label="常用表情">
                {faces.map((face) => (
                  <button
                    key={face}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => insert(face)}
                  >
                    {face}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
        <button
          type="button"
          className="ccSend"
          aria-label="发送群聊消息"
          disabled={sending || (!text.trim() && !photo)}
          onClick={submit}
        >
          {sending ? <LoaderCircle className="animate-spin" /> : <ArrowUp />}
        </button>
      </div>
    </div>
  );
}
