import { createHash, randomBytes } from "node:crypto";
import { finished } from "node:stream/promises";
import { HarnessError, SessionNotFoundError } from "@cocraft/harness";
import {
  fileHistory,
  isSessionImage,
  type FileSource,
  sessionFileKind,
  sessionFileMaxBytes,
  sessionFileLimits,
  sessionFileMaxMiB,
  type SessionFile,
  type SessionFileKind,
} from "@cocraft/protocol";
import { inArray, sql, and, asc, desc, eq, or } from "drizzle-orm";
import Type from "typebox";
import { fromBufferPromise } from "yauzl";
import sharp from "sharp";
import { savedOutcome } from "./db/actions.ts";
import { projects, runs, officeFiles, sessions, sessionContexts } from "./db/schema.ts";
import type { Database } from "./db/store.ts";

export const attachmentReference = Type.String({
  minLength: 1,
  maxLength: 180,
  description: "当前对话的附件 ID，或完整文件名。文件同名时请使用附件 ID。",
});

const invalid = (message: string) => new HarnessError("invalid_session_file", message);
const fields = {
  id: officeFiles.id,
  source: officeFiles.source,
  parentId: officeFiles.parentId,
  restoredFrom: officeFiles.restoredFrom,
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

  async listForTools(sessionId: string) {
    return (await this.list(sessionId)).map(({ source, ...file }) => ({
      ...file,
      ...(source ? { importedVersion: source.version } : {}),
    }));
  }

  async versions(sessionId: string, ids: string[]) {
    return this.db
      .select({
        id: officeFiles.id,
        name: officeFiles.name,
        kind: officeFiles.kind,
        digest: sql<string>`encode(sha256(${officeFiles.bytes}),'hex')`,
      })
      .from(officeFiles)
      .where(and(eq(officeFiles.sessionId, sessionId), inArray(officeFiles.id, ids)));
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

  // Only finished deliverables can be discovered. Uploaded material and copies
  // remain private to their session until the user explicitly imports them.
  async projectOutputs(owner: string, project: string, to: string, topic?: string) {
    return this.db
      .select({
        id: officeFiles.id,
        from: sessions.id,
        title: sessions.title,
        name: officeFiles.name,
        kind: officeFiles.kind,
        created: officeFiles.createdAt,
      })
      .from(officeFiles)
      .innerJoin(sessions, eq(officeFiles.sessionId, sessions.id))
      .innerJoin(projects, eq(projects.id, sessions.projectId))
      .innerJoin(runs, and(eq(runs.id, officeFiles.runId), eq(runs.sessionId, sessions.id)))
      .where(
        and(
          eq(projects.id, project),
          eq(projects.ownerId, owner),
          eq(sessions.ownerId, owner),
          sql`${sessions.id} <> ${to}`,
          eq(runs.status, "succeeded"),
          // Search only a bounded prefix of published prose. Never return body
          // snippets to the model before the user approves the reference.
          topic
            ? and(
                eq(officeFiles.kind, "text"),
                sql`lower(${officeFiles.name}) ~ '[.](txt|md|markdown)$'`,
                sql`position(convert_to(${topic},'UTF8') in substring(${officeFiles.bytes} from 1 for 65536)) > 0`,
              )
            : undefined,
          sql`not exists (select 1 from office_files newer where newer.session_id=${officeFiles.sessionId} and newer.parent_id=${officeFiles.id})`,
        ),
      )
      .orderBy(desc(officeFiles.createdAt), asc(officeFiles.id))
      .limit(501);
  }

  async useOutput(
    owner: string,
    project: string,
    run: { id: string; sessionId: string },
    candidate: { from: string; id: string; name: string; kind: string; digest: string },
    signal?: AbortSignal,
  ) {
    const to = run.sessionId,
      { from, id } = candidate;
    const changed = () => new Error("项目成果或访问权限已变化，请重新确认来源。");
    return this.db.transaction(async (tx) => {
      const [root] = await tx
        .select({ id: projects.id })
        .from(projects)
        .where(and(eq(projects.ownerId, owner), eq(projects.id, project)))
        .for("share");
      if (!root) throw changed();
      const scope = await tx
        .select({ id: sessions.id })
        .from(sessions)
        .where(
          and(
            eq(sessions.ownerId, owner),
            eq(sessions.projectId, project),
            inArray(sessions.id, [from, to]),
          ),
        )
        .orderBy(sessions.id)
        .for("update");
      if (scope.length !== 2) throw changed();
      const scoped = new SessionFiles(tx);
      const output = (await scoped.projectOutputs(owner, project, to)).find(
        (f) => f.id === id && f.from === from,
      );
      const [version] = await scoped.versions(from, [id]);
      if (
        !output ||
        !version ||
        version.name !== candidate.name ||
        version.kind !== candidate.kind ||
        version.digest !== candidate.digest
      )
        throw changed();
      const local = await scoped.list(to);
      const prior = local.find((f) => f.source?.sessionId === from && f.source.fileId === id);
      if (prior && local.some((f) => f.parentId === prior.id))
        throw new Error("当前对话已修改过这份成果，请先列出附件，核对本地最新版。");
      signal?.throwIfAborted();
      const copy = await scoped.copy(from, to, id, [], run.id);
      signal?.throwIfAborted();
      return { id: copy.id, name: copy.name, kind: copy.kind, version: copy.source?.version };
    });
  }

  // The caller holds both session locks in the same transaction.
  async copy(
    from: string,
    to: string,
    id: string,
    images: FileSource["images"],
    activeRun?: string,
  ) {
    const [context] = await this.db
      .select({ policy: sessionContexts.policy })
      .from(sessionContexts)
      .where(eq(sessionContexts.sessionId, to))
      .for("update");
    if (context?.policy === "readonly") throw invalid("当前对话只允许读取。");
    const [active] = await this.db
      .select({ id: runs.id })
      .from(runs)
      .where(and(eq(runs.sessionId, to), eq(runs.status, "running")))
      .limit(1)
      .for("update");
    if (active?.id !== activeRun) throw invalid("当前任务状态已变化，请稍后再引用成果。");
    const originals = await this.list(from);
    const target = await this.list(to);
    const imported = new Map<string, string>();
    const snapshot = async (fileId: string, links: FileSource["images"]) => {
      const row = await this.get(from, fileId);
      const digest = createHash("sha256").update(row.bytes).digest("hex");
      const prior = target.find((f) => f.source?.sessionId === from && f.source.fileId === fileId);
      if (prior) {
        if (
          prior.source?.digest !== digest ||
          prior.name !== row.name ||
          prior.source.images.length !== links.length ||
          links.some((l) => !prior.source?.images.some((i) => l.id === i.id && l.ref === i.ref))
        )
          throw new HarnessError("project_conflict", "来源文件或配图已变更，请在新对话中继续。");
        return prior;
      }
      const version = fileHistory(originals, fileId).findIndex((f) => f.id === fileId) + 1;
      return this.save(to, {
        id: randomBytes(16).toString("hex"),
        name: row.name,
        bytes: row.bytes,
        kind: row.kind,
        runId: null,
        source: { sessionId: from, fileId, version, digest, images: links },
      });
    };
    const links: FileSource["images"] = [];
    for (const image of images) {
      const asset = originals.find((f) => f.id === image.id);
      if (
        !asset ||
        !isSessionImage(asset.kind) ||
        image.id === id ||
        links.some((l) => l.ref === image.ref)
      )
        throw invalid("关联图片不可用，请重新打开源文件。");
      if (!imported.has(image.id)) imported.set(image.id, (await snapshot(image.id, [])).id);
      links.push({ ref: image.ref, id: imported.get(image.id)! });
    }
    return snapshot(id, links);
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

  async canEditOffice(sessionId: string, id: string) {
    const [context] = await this.db
      .select({ policy: sessionContexts.policy })
      .from(sessionContexts)
      .where(eq(sessionContexts.sessionId, sessionId));
    const [active] = await this.db
      .select({ id: runs.id })
      .from(runs)
      .where(and(eq(runs.sessionId, sessionId), eq(runs.status, "running")))
      .limit(1);
    return (
      context?.policy !== "readonly" &&
      !active &&
      fileHistory(await this.list(sessionId), id).at(-1)?.id === id
    );
  }

  async saveOffice(sessionId: string, parentId: string, bytes: Buffer) {
    const { kind, name } = await this.get(sessionId, parentId);
    if (kind !== "xlsx" && kind !== "docx") throw invalid("无法编辑此类型。");
    if (!bytes.length || bytes.length > sessionFileMaxBytes) throw invalid("文档大小超限。");
    await validateFile(bytes, kind);
    const id = createHash("sha256")
      .update("office:" + sessionId + ":" + parentId)
      .update(bytes)
      .digest("hex")
      .slice(0, 32);
    return this.save(sessionId, { id, parentId, name, kind, bytes, authored: true, runId: null });
  }

  async restore(sessionId: string, sourceId: string, headId: string) {
    const source = await this.get(sessionId, sourceId);
    return this.save(sessionId, {
      id: randomBytes(16).toString("hex"),
      name: source.name,
      kind: source.kind,
      bytes: source.bytes,
      runId: null,
      parentId: headId,
      restoredFrom: sourceId,
    });
  }

  async output(
    sessionId: string,
    runId: string,
    filename: string,
    kind: SessionFileKind,
    bytes: Uint8Array,
    parentId?: string,
  ): Promise<SessionFile> {
    const name = cleanOfficeName(filename);
    if (kind !== "docx" && kind !== "xlsx") await validateFile(Buffer.from(bytes), kind);
    return this.save(sessionId, {
      id: randomBytes(16).toString("hex"),
      name: sessionFileKind(name) === kind ? name : name + "." + kind,
      bytes: Buffer.from(bytes),
      kind,
      runId,
      parentId,
    });
  }

  private async save(
    sessionId: string,
    file: {
      id: string;
      name: string;
      kind: SessionFileKind;
      bytes: Buffer;
      source?: FileSource;
      parentId?: string;
      restoredFrom?: string;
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
      source: file.source ?? null,
      authored: file.authored ?? false,
      parentId: file.parentId ?? null,
      restoredFrom: file.restoredFrom ?? null,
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
      if (file.parentId) {
        const chain = fileHistory(files, file.parentId);
        const head = chain.at(-1);
        if (!head || head.kind !== file.kind) throw invalid("找不到对应的文件版本。");
        if (
          head.id !== file.parentId &&
          !(file.authored && head.id === file.id && head.parentId === file.parentId)
        ) {
          if (
            file.restoredFrom &&
            head.parentId === file.parentId &&
            head.restoredFrom === file.restoredFrom
          )
            return head;
          throw new HarnessError(
            "context_conflict",
            "当前文件已有新版本，请刷新后基于最新版修改。",
          );
        }
        if (file.restoredFrom || (file.authored && !file.runId)) {
          if (file.restoredFrom && !chain.slice(0, -1).some((f) => f.id === file.restoredFrom))
            throw invalid("请选择同一文件的历史版本。");
          const [context] = await tx
            .select({ policy: sessionContexts.policy })
            .from(sessionContexts)
            .where(eq(sessionContexts.sessionId, sessionId))
            .for("update");
          if (context?.policy === "readonly") throw invalid("当前对话只允许读取。");
          const [active] = await tx
            .select({ id: runs.id })
            .from(runs)
            .where(and(eq(runs.sessionId, sessionId), eq(runs.status, "running")))
            .limit(1);
          if (active) throw invalid("请等当前任务结束后再保存或恢复。");
        }
      }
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
