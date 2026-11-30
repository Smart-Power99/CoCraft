import type { UIMessage } from "ai";

export type Thread = { id: string; title: string; updatedAt: string };
export type Artwork = { id: string; url: string; prompt: string; referenceIds: string[]; mediaType: "image/png" | "image/jpeg" | "image/webp"; createdAt: string };
export type SavedThread = Thread & { messages: UIMessage[]; images: Artwork[] };
export type Skill = { slug: string; name: string; description: string };
export type Settings = {
  baseURL: string;
  chatModel: string;
  imageModel: string;
  hasApiKey: boolean;
};

export function errorText(error: unknown): string {
  const value = error instanceof Error ? error.message : String(error);
  try {
    const parsed = JSON.parse(value);
    if (typeof parsed.error === "string") return parsed.error;
  } catch { /* The server or SDK can also return a plain-text error. */ }
  return value;
}

export async function api<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const file = body instanceof Blob ? body : undefined;
  const response = await fetch(path, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": file?.type ?? "application/json" },
    body: file ?? (body === undefined ? undefined : JSON.stringify(body)),
  });
  if (!response.ok) throw new Error((await response.text()) || response.statusText);
  return response.json() as Promise<T>;
}
