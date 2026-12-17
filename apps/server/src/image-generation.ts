import { setTimeout as delay } from "node:timers/promises";
import { HarnessError, ProviderError } from "@cocraft/harness";
import type { GeneratedImage } from "@cocraft/protocol";

interface ImageProvider {
  baseUrl: string;
  apiKey?: string;
}

interface ImageResponse {
  data?: { url?: string; b64_json?: string }[];
  task_id?: string;
  task_status?: string;
  output_images?: string[];
}

const IMAGE_TYPES = [
  ["iVBOR", "png"],
  ["/9j/", "jpeg"],
  ["UklGR", "webp"],
] as const;

function imageUrl(value: unknown): string | undefined {
  const url = typeof value === "string" ? URL.parse(value) : null;
  if (url && ["http:", "https:"].includes(url.protocol) && !url.username && !url.password)
    return url.href;
}

export async function generateProviderImage(
  provider: ImageProvider,
  model: string,
  prompt: string,
  cancel?: AbortSignal,
  references: Blob[] = [],
): Promise<GeneratedImage> {
  if (!prompt.trim()) throw new HarnessError("invalid_model_connection", "Enter an image prompt");
  const base = new URL(provider.baseUrl);
  const seedream = /(?:^|[/_-])seedream(?:[-_.]|$)/i.test(model);
  const modelScope = base.hostname === "api-inference.modelscope.cn";
  const prefix = modelScope && base.pathname === "/" ? base.origin + "/v1" : provider.baseUrl;
  const timeout = AbortSignal.timeout(120_000);
  const signal = cancel ? AbortSignal.any([timeout, cancel]) : timeout;
  const auth: Record<string, string> = {
    ...(provider.apiKey ? { authorization: "Bearer " + provider.apiKey } : {}),
  };

  const headers = { "content-type": "application/json", ...auth };
  async function request(path: string, options: RequestInit): Promise<ImageResponse> {
    const response = await fetch(prefix + path, { ...options, redirect: "error", signal });
    if (!response.ok) {
      await response.body?.cancel();
      throw new ProviderError(
        references.length
          ? "图片编辑请求失败（HTTP " + response.status + "），请检查模型与服务是否支持参考图。"
          : "Image service returned HTTP " + response.status,
      );
    }
    return (await response.json()) as ImageResponse;
  }

  try {
    let form: FormData | undefined;
    const encoded: string[] = [];
    if (references.length && modelScope)
      throw new ProviderError(
        "当前 ModelScope 异步生图连接未接入图片编辑，请选择支持 /images/edits 的模型。",
      );
    if (references.length && seedream) {
      for (const ref of references)
        encoded.push(
          "data:" + ref.type + ";base64," + Buffer.from(await ref.arrayBuffer()).toString("base64"),
        );
    } else if (references.length) {
      form = new FormData();
      form.set("model", model);
      form.set("prompt", prompt);
      for (const [i, image] of references.entries())
        form.append(
          references.length === 1 ? "image" : "image[]",
          image,
          "reference-" + (i + 1) + "." + image.type.split("/")[1],
        );
    }
    const initial = form
      ? await request("/images/edits", { method: "POST", headers: auth, body: form })
      : await request("/images/generations", {
          method: "POST",
          headers: modelScope ? { ...headers, "X-ModelScope-Async-Mode": "true" } : headers,
          body: JSON.stringify(
            encoded.length
              ? { model, prompt, image: encoded.length === 1 ? encoded[0] : encoded }
              : modelScope
                ? { model, prompt }
                : { model, prompt, n: 1 },
          ),
        });

    if (modelScope) {
      if (typeof initial.task_id !== "string" || !/^[\w-]{1,160}$/.test(initial.task_id))
        throw new ProviderError("ModelScope did not return an image task ID");
      for (;;) {
        const status = await request("/tasks/" + initial.task_id, {
          headers: { ...headers, "X-ModelScope-Task-Type": "image_generation" },
        });
        if (status.task_status === "SUCCEED") {
          const src = imageUrl(status.output_images?.[0]);
          if (src) return { src };
          throw new ProviderError("ModelScope completed without an image URL");
        }
        if (!["PENDING", "RUNNING", "QUEUED", "PROCESSING"].includes(status.task_status ?? ""))
          throw new ProviderError("ModelScope image generation failed");
        await delay(2500, undefined, { signal });
      }
    }

    const image = initial.data?.[0];
    const data = image?.b64_json;
    if (typeof data === "string" && data.length <= 24_000_000) {
      const type = IMAGE_TYPES.find(([prefix]) => data.startsWith(prefix))?.[1];
      if (type && /^[A-Za-z0-9+/]+={0,2}$/.test(data)) {
        return { src: "data:image/" + type + ";base64," + data };
      }
    }
    const src = imageUrl(image?.url);
    if (src) return { src };
    throw new ProviderError("Image service did not return a supported image");
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    cancel?.throwIfAborted();
    if (signal.aborted) throw new ProviderError("Image generation timed out");
    throw new ProviderError("Could not generate an image");
  }
}
