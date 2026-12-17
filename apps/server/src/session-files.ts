import { createHash, randomBytes } from "node:crypto";
import { finished } from "node:stream/promises";
import { HarnessError, SessionNotFoundError } from "@cocraft/harness";
import {
  sessionFileKind,
  sessionFileMaxBytes,
  sessionFileLimits,
  sessionFileMaxMiB,
  type SessionFile,
  type SessionFileKind,
} from "@cocraft/protocol";
import { sql, and, asc, desc, eq, or } from "drizzle-orm";
import Type from "typebox";
import { fromBufferPromise } from "yauzl";
import sharp from "sharp";
import { savedOutcome } from "./db/actions.ts";
import { runs, officeFiles, sessions } from "./db/schema.ts";
import type { Database } from "./db/store.ts";

export const attachmentReference = Type.String({
  minLength: 1,
  maxLength: 180,
  description: "当前对话的附件 ID，或完整文件名。文件同名时请使用附件 ID。",
});

const invalid = (message: string) => new HarnessError("invalid_session_file", message);
const fields = {
  id: officeFiles.id,
  name: officeFiles.name,
  kind: officeFiles.kind,
  size: officeFiles.size,
  runId: officeFiles.runId,
  authored: officeFiles.authored,
};

export class SessionFiles {
  private readonly db: Database;

  constructor(db: Database) {
    this.db = db;
  }

  async list(sessionId: string): Promise<SessionFile[]> {
    return this.db
      .select(fields)
      .from(officeFiles)
      .where(eq(officeFiles.sessionId, sessionId))
      .orderBy(asc(officeFiles.createdAt), asc(officeFiles.id));
  }

  async get(sessionId: string, id: string) {
    const [file] = await this.db
      .select()
      .from(officeFiles)
      .where(and(eq(officeFiles.sessionId, sessionId), eq(officeFiles.id, id)));
    if (!file) throw new HarnessError("session_file_not_found", "当前对话中找不到这个文件。");
    return file;
  }

  async getForTool(sessionId: string, reference: string, kind?: SessionFileKind) {
    const name = reference.trim();
    const id = /^[0-9a-f]{32}$/i.test(name) ? name.toLowerCase() : name;
    const [file, duplicate] = await this.db
      .select()
      .from(officeFiles)
      .where(
        and(
          eq(officeFiles.sessionId, sessionId),
          or(eq(officeFiles.id, id), eq(officeFiles.name, name)),
        ),
      )
      .orderBy(desc(eq(officeFiles.id, id)))
      .limit(2);
    if (!file)
      throw new HarnessError(
        "session_file_not_found",
        "当前对话中找不到这个文件，请使用对话中的完整文件名或附件 ID。",
      );
    if (duplicate && file.id !== id)
      throw invalid("当前对话里有同名附件，请用 list_attachments 查到附件 ID 再试。");
    if (kind && file.kind !== kind) throw invalid(`文件类型必须是 .${kind}。`);
    return file;
  }

  async copy(from: string, to: string, id: string) {
    const row = await this.get(from, id);
    return this.save(to, {
      id: randomBytes(16).toString("hex"),
      name: row.name,
      bytes: row.bytes,
      kind: row.kind,
      runId: null,
    });
  }

  async upload(
    sessionId: string,
    id: string,
    filename: string,
    bytes: Buffer,
    format?: "text/plain",
    authored = false,
  ): Promise<SessionFile> {
    const name = cleanOfficeName(filename);
    assertFileSize(bytes);
    const kind = sessionFileKind(name, format);
    if (!kind) {
      throw invalid(
        /\.ppt$/i.test(name) ? "请将旧版 .ppt 另存为 .pptx 再上传。" : "暂不支持这种文件格式。",
      );
    }
    await validateFile(bytes, kind);
    return this.save(sessionId, { id, name, kind, bytes, authored, runId: null });
  }

  async output(
    sessionId: string,
    runId: string,
    filename: string,
    kind: SessionFileKind,
    bytes: Uint8Array,
  ): Promise<SessionFile> {
    const name = cleanOfficeName(filename);
    if (kind !== "docx" && kind !== "xlsx") await validateFile(Buffer.from(bytes), kind);
    return this.save(sessionId, {
      id: randomBytes(16).toString("hex"),
      name: sessionFileKind(name) === kind ? name : name + "." + kind,
      bytes: Buffer.from(bytes),
      kind,
      runId,
    });
  }

  private async save(
    sessionId: string,
    file: {
      id: string;
      name: string;
      kind: SessionFileKind;
      bytes: Buffer;
      authored?: boolean;
      runId: string | null;
    },
  ): Promise<SessionFile> {
    assertFileSize(file.bytes);
    const metadata = {
      id: file.id,
      name: file.name,
      kind: file.kind,
      size: file.bytes.length,
      runId: file.runId,
      authored: file.authored ?? false,
    };
    return this.db.transaction(async (tx) => {
      // Serialize quota checks with other uploads, generated files and session deletion.
      const [session] = await tx
        .select({ id: sessions.id })
        .from(sessions)
        .where(eq(sessions.id, sessionId))
        .for("update");
      if (!session) throw new SessionNotFoundError(sessionId);
      const digest = file.runId ? createHash("sha256").update(file.bytes).digest("hex") : "";
      // Reuse byte-identical task outputs only on continuation, never a same-name upload.
      if (file.runId) {
        const [run] = await tx
          .select({ parent: runs.parentRunId, refs: runs.artifacts })
          .from(runs)
          .where(
            and(eq(runs.id, file.runId), eq(runs.sessionId, sessionId), eq(runs.status, "running")),
          )
          .for("update");
        if (!run) throw invalid("任务已结束或成果与任务不匹配");
        const prior =
          run.parent && run.refs.find((ref) => ref.name === file.name && ref.digest === digest);
        if (prior) {
          const [stored] = await tx
            .select(fields)
            .from(officeFiles)
            .where(
              and(
                eq(officeFiles.sessionId, sessionId),
                eq(officeFiles.id, prior.id),
                eq(officeFiles.name, file.name),
                eq(officeFiles.kind, file.kind),
                sql`encode(sha256(${officeFiles.bytes}),'hex')=${digest}`,
              ),
            );
          if (!stored) throw invalid("已有成果发生变化，请先核对文件。");
          await tx
            .update(runs)
            .set({
              outcomes: sql`${runs.outcomes} || ${JSON.stringify(savedOutcome(file.runId, prior.id))}::jsonb`,
            })
            .where(eq(runs.id, file.runId));
          return stored;
        }
      }
      const files = await tx
        .select(fields)
        .from(officeFiles)
        .where(eq(officeFiles.sessionId, sessionId));
      const existing = files.find((entry) => entry.id === file.id);
      if (existing) {
        const [stored] = await tx
          .select({ bytes: officeFiles.bytes })
          .from(officeFiles)
          .where(and(eq(officeFiles.sessionId, sessionId), eq(officeFiles.id, file.id)));
        if (stored?.bytes.equals(file.bytes) && existing.name === file.name) return existing;
        throw invalid("文件 ID 已存在，请重新添加附件。");
      }
      if (
        files.length >= sessionFileLimits.maxFiles ||
        files.reduce((size, entry) => size + entry.size, 0) + metadata.size >
          sessionFileLimits.maxBytes
      ) {
        throw invalid("当前对话的附件空间已满（64 个文件或 250 MB），请在新对话中继续。");
      }
      await tx.insert(officeFiles).values({ ...metadata, sessionId, bytes: file.bytes });
      if (file.runId) {
        const ref = {
          id: file.id,
          name: file.name,
          digest,
        };
        const updated = await tx
          .update(runs)
          .set({
            outcomes: sql`${runs.outcomes} || ${JSON.stringify(savedOutcome(file.runId, file.id))}::jsonb`,
            artifacts: sql`${runs.artifacts} || ${JSON.stringify([ref])}::jsonb`,
          })
          .where(and(eq(runs.id, file.runId), eq(runs.sessionId, sessionId)))
          .returning({ id: runs.id });
        if (!updated.length) throw invalid("成果与任务不匹配");
      }
      return metadata;
    });
  }
}

function cleanOfficeName(filename: string): string {
  const name = filename.trim();
  if (
    !name ||
    name.length > 180 ||
    /[/\\]/u.test(name) ||
    [...name].some((char) => char.charCodeAt(0) < 32 || char === "\u007f")
  ) {
    throw invalid("文件名不能为空，且不能包含路径或控制字符。");
  }
  return name;
}

function assertFileSize(bytes: Buffer) {
  if (!bytes.length || bytes.length > sessionFileMaxBytes) {
    throw invalid(`文件不能为空，且单个文件不得超过 ${sessionFileMaxMiB} MB。`);
  }
}

async function validateFile(bytes: Buffer, kind: SessionFileKind): Promise<void> {
  if (kind === "docx" || kind === "xlsx" || kind === "pptx") {
    return verifyOfficeArchive(bytes, kind);
  }
  if (kind === "pdf") {
    if (!bytes.subarray(0, 1024).includes("%PDF-")) throw invalid("文件不是有效的 PDF。");
    return;
  }
  if (kind === "html" || kind === "text") {
    try {
      if (bytes.includes(0)) throw new Error("Binary content");
      new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      return;
    } catch {
      throw invalid("请将文本或 HTML 转存为 UTF-8 后上传。");
    }
  }
  try {
    const image = await sharp(bytes, { limitInputPixels: 80_000_000 }).metadata();
    if (image.format !== (kind === "jpg" ? "jpeg" : kind)) throw new Error("Format mismatch");
  } catch {
    throw invalid("图片格式与扩展名不符，或图片无法读取。");
  }
}

async function verifyOfficeArchive(bytes: Buffer, kind: "docx" | "xlsx" | "pptx"): Promise<void> {
  const required = new Set([
    "[Content_Types].xml",
    { docx: "word/document.xml", xlsx: "xl/workbook.xml", pptx: "ppt/presentation.xml" }[kind],
  ]);
  try {
    const zip = await fromBufferPromise(bytes, { lazyEntries: true, validateEntrySizes: true });
    try {
      if (zip.entryCount > 2500) throw new Error("Too many entries");
      const names = new Set<string>();
      let size = 0;
      for await (const entry of zip.eachEntry()) {
        size += entry.uncompressedSize;
        if (
          size > 160 * 1024 * 1024 ||
          names.has(entry.fileName) ||
          /(?:^|\/)vbaProject\.bin$/i.test(entry.fileName)
        ) {
          throw new Error("Unsupported archive entry");
        }
        names.add(entry.fileName);
        required.delete(entry.fileName);
        // Verify decompressed sizes before an Office library loads the full archive.
        const input = await zip.openReadStreamPromise(entry);
        input.resume();
        await finished(input);
      }
      if (required.size) throw new Error("Missing Office parts");
    } finally {
      zip.close();
    }
  } catch {
    throw invalid(`无法读取 .${kind} 文件。请确认格式正确、未加密，且解压后不超过 160 MB。`);
  }
}
