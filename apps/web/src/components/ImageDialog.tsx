import { AiImageGeneration } from "./leibox/ai-generating/AiImageGeneration.tsx";
import type { ImageModelProfile } from "@cocraft/protocol";
import { Dialog } from "@base-ui/react/dialog";
import { Download, LoaderCircle, X } from "lucide-react";
import { useState, type FormEvent } from "react";
import { api, describeError } from "../api.ts";
import { LabelInput } from "./bencho/LabelInput.tsx";
import { GenieSelect } from "./leibox/GenieSelect.tsx";
import { primaryButton } from "./ModelSettings.tsx";

export function ImageDialog({
  open,
  onOpenChange,
  models,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  models: ImageModelProfile[];
}) {
  const [choice, setChoice] = useState("");
  const [prompt, setPrompt] = useState("");
  const [result, setResult] = useState<{ src: string; prompt: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const model = models.find((item) => item.key === choice)?.key ?? models[0]?.key;

  const generate = async (event: FormEvent) => {
    event.preventDefault();
    const text = prompt.trim();
    if (!model || !text || busy) return;
    setBusy(true);
    setError("");
    try {
      const { src } = await api.generateImage({ model, prompt: text });
      setResult({ src, prompt: text });
    } catch (failure) {
      setError(describeError(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-black/25" />
        <Dialog.Popup className="fixed top-1/2 left-1/2 z-50 max-h-[calc(100dvh-2rem)] w-[min(36rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border border-line bg-panel p-4 shadow-lift outline-none sm:p-5">
          <div className="mb-3 flex items-center justify-between">
            <Dialog.Title className="text-base font-semibold">生成图片</Dialog.Title>
            <Dialog.Close
              aria-label="关闭生图"
              className="grid size-8 cursor-pointer place-items-center rounded-lg text-muted hover:bg-hover"
            >
              <X className="size-4" aria-hidden="true" />
            </Dialog.Close>
          </div>
          <form onSubmit={(event) => void generate(event)} className="flex flex-col gap-3">
            {model && (
              <div className="select-field">
                <span className="select-field-label">生图模型</span>
                <GenieSelect
                  label="生图模型"
                  options={models.map((item) => ({
                    value: item.key,
                    label: item.name,
                    group: item.provider,
                  }))}
                  value={model}
                  onChange={setChoice}
                  disabled={busy}
                />
              </div>
            )}
            <LabelInput
              multiline
              rows={3}
              label="描述画面"
              placeholder="想生成什么图片？"
              maxLength={8000}
              value={prompt}
              onValue={setPrompt}
            />
            <button
              type="submit"
              disabled={!model || !prompt.trim() || busy}
              className={`${primaryButton} self-end`}
            >
              {busy && <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />}
              {busy ? "正在生成" : "生成"}
            </button>
            {error && (
              <p className="text-sm text-danger" role="alert">
                {error}
              </p>
            )}
            {busy && <AiImageGeneration className="mx-auto w-48 max-w-full motion-reduce:hidden" />}
            {!busy && result && (
              <div className="overflow-hidden rounded-lg border border-line">
                <img
                  src={result.src}
                  alt={result.prompt}
                  referrerPolicy="no-referrer"
                  className="mx-auto max-h-[45dvh] max-w-full object-contain"
                />
                <div className="flex justify-end p-2">
                  <a
                    href={result.src}
                    download="cocraft-image"
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-[13px] text-muted hover:bg-hover"
                  >
                    <Download className="size-4" aria-hidden="true" />
                    保存图片
                  </a>
                </div>
              </div>
            )}
          </form>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
