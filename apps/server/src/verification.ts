import type {
  FileReviewRequest,
  FileOpinion,
  Checkpoint,
  Run,
  SessionFileKind,
} from "@cocraft/protocol";
import { openDocx, text as wordText } from "@office-kit/docx";
import { and, eq, sql } from "drizzle-orm";
import { imageThumbnail, readPdfPage, readTextAttachment } from "./attachment-readers.ts";
import { loadWorkbook } from "./office-tools.ts";
import { officeFiles, runs } from "./db/schema.ts";
import type { Database } from "./db/store.ts";

type Criterion = NonNullable<Checkpoint["criteria"]>[number];
type Result = NonNullable<Checkpoint["review"]>[number];

async function check(
  bytes: Buffer,
  kind: SessionFileKind,
  rule: Criterion,
  signal?: AbortSignal,
  extract?: (body: string) => void,
) {
  const fail = (detail: string) => ({ passed: false, detail });
  const pass = (detail: string) => ({ passed: true, detail });
  const needsText = !!(rule.contains || rule.excludes || rule.reviewFocus);
  let body = "",
    detail: string;
  switch (kind) {
    case "text":
      body = bytes.toString("utf8");
      detail = "文本";
      break;
    case "html": {
      const visible = readTextAttachment(bytes, kind, 0, false);
      if (needsText && visible.nextOffset !== null) return fail("网页正文超出检查范围，需人工核对");
      body = visible.text;
      detail = "网页正文";
      break;
    }
    case "docx":
      body = wordText(openDocx(bytes));
      detail = "Word 正文";
      break;
    case "xlsx": {
      const book = await loadWorkbook(bytes);
      detail = book.worksheets.length + " 张工作表";
      for (const sheet of book.worksheets) {
        sheet.eachRow((row) =>
          row.eachCell((cell) => {
            if (body.length <= 1000000) body += cell.text + "\n";
          }),
        );
        if (body.length > 1000000 && needsText) return fail("表格超出检查范围，需人工核对");
      }
      break;
    }
    case "pdf": {
      const first = await readPdfPage(bytes, 1);
      detail = first.pages + " 页 PDF";
      if (!needsText) return pass(detail + "，首页可读取");
      if (first.pages > 30) return fail("PDF 超出 30 页全文检查范围，需人工核对");
      for (let i = 1; i <= first.pages; i++) {
        signal?.throwIfAborted();
        const page = i === 1 ? first : await readPdfPage(bytes, i);
        if (page.truncated) return fail("PDF 正文超出检查范围，需人工核对");
        body += page.text + "\n";
      }
      break;
    }
    case "jpg":
    case "png":
    case "webp":
    case "gif":
      await imageThumbnail(bytes);
      return needsText ? fail("图片文字需人工核对") : pass("图片可解码，未检查画面内容");
    default:
      return fail("该文件类型需人工核对");
  }
  if (!body.trim()) return fail(detail + "为空");
  if (rule.reviewFocus && body.length > 6000) return fail("正文超过 6000 字符范围，请拆分文件。");
  extract?.(body);
  const missing = rule.contains?.filter((s) => !body.includes(s));
  const forbidden = rule.excludes?.filter((s) => body.includes(s));
  const issues = [
    missing?.length ? "缺少「" + missing.join("、") + "」" : "",
    forbidden?.length ? "仍包含「" + forbidden.join("、") + "」" : "",
  ].filter(Boolean);
  return issues.length
    ? fail(issues.join("；"))
    : pass(detail + (needsText ? "，指定文字检查通过" : "非空"));
}

export async function teamText(file: { bytes: Buffer; kind: SessionFileKind; name: string }) {
  let text = "";
  const result = await check(
    file.bytes,
    file.kind,
    { filename: file.name, reviewFocus: "提取正文" },
    undefined,
    (body) => {
      text = body;
    },
  );
  if (!result.passed || !text) throw new Error("无法委派该附件：" + result.detail);
  return text;
}

// Match only the newest version in this task's ordered manifest. Uploads and other runs never qualify.
export async function inspectOutputs(
  db: Database,
  run: Run,
  criteria: Checkpoint["criteria"],
  signal?: AbortSignal,
) {
  const [source] = await db
    .select({ refs: runs.artifacts })
    .from(runs)
    .where(and(eq(runs.id, run.id), eq(runs.sessionId, run.sessionId), eq(runs.status, "running")));
  if (!source) throw new Error("任务已停止");
  const latest = new Map(source.refs.map((r) => [r.name, r]));
  const rules: Criterion[] = criteria ?? Array.from(latest.keys(), (filename) => ({ filename }));
  const results: Result[] = [];
  for (const rule of rules) {
    signal?.throwIfAborted();
    const { filename } = rule;
    const ref = latest.get(filename);
    if (!ref) {
      results.push({ filename, passed: false, detail: "尚未产出指定文件" });
      continue;
    }
    const file = await findVerifiedFile(db, run, ref);
    if (!file) {
      results.push({
        filename,
        fileId: ref.id,
        passed: false,
        detail: "成果缺失或已变更，请先核对原件。",
      });
      continue;
    }
    try {
      const result = await check(file.bytes, file.kind, rule, signal);
      if (result.passed && rule.reviewFocus) {
        const opinion = ref.opinion;
        if (opinion?.focus !== rule.reviewFocus) {
          result.passed = false;
          result.detail = "当前版本待独立复核，请调用 review_file。";
        } else {
          result.passed = opinion.passed;
          result.detail =
            (opinion.passed ? "独立复核通过 · " : "独立复核需修订 · ") + opinion.reason;
        }
      }
      results.push({ filename, fileId: ref.id, ...result });
    } catch {
      signal?.throwIfAborted();
      results.push({ filename, fileId: ref.id, passed: false, detail: "文件无法解析，请检查格式" });
    }
  }
  signal?.throwIfAborted();
  return results;
}

type Artifact = (typeof runs.$inferSelect)["artifacts"][number];
async function findVerifiedFile(db: Database, run: Run, ref: Artifact) {
  const filename = ref.name;
  const [file] = await db
    .select({ bytes: officeFiles.bytes, kind: officeFiles.kind })
    .from(officeFiles)
    .where(
      and(
        eq(officeFiles.sessionId, run.sessionId),
        eq(officeFiles.id, ref.id),
        eq(officeFiles.name, filename),
        sql`encode(sha256(${officeFiles.bytes}),'hex')=${ref.digest}`,
      ),
    );
  return file;
}

async function reviewTarget(db: Database, run: Run, request: FileReviewRequest, lock = false) {
  const query = db
    .select({ refs: runs.artifacts, plan: runs.checkpoint })
    .from(runs)
    .where(and(eq(runs.id, run.id), eq(runs.sessionId, run.sessionId), eq(runs.status, "running")));
  const [source] = await (lock ? query.for("update") : query);
  const ref = source?.refs.findLast((r) => r.name === request.filename);
  const rule = source?.plan?.criteria?.find((c) => c.filename === request.filename);
  if (!source || !ref || ref.id !== request.fileId || !rule || rule.reviewFocus !== request.focus)
    throw new Error("复核目标或版本已改变，请重新核对。");
  if (ref.opinion) throw new Error("本版本已有复核结论，请查看验收明细或先修订。");
  const file = await findVerifiedFile(db, run, ref);
  if (!file) throw new Error("成果缺失或已变更，请先核对原件。");
  return { ref, rule, file, refs: source.refs };
}

export async function reviewMaterial(
  db: Database,
  run: Run,
  request: FileReviewRequest,
  signal?: AbortSignal,
) {
  const { file, rule } = await reviewTarget(db, run, request);
  let body = "";
  const result = await check(file.bytes, file.kind, rule, signal, (text) => {
    body = text;
  });
  if (!result.passed || !body) throw new Error("本地验收未通过，不发送文件：" + result.detail);
  return body;
}

export async function recordReview(
  db: Database,
  run: Run,
  request: FileReviewRequest,
  opinion: FileOpinion,
) {
  await db.transaction(async (tx) => {
    const { ref, refs } = await reviewTarget(tx, run, request, true);
    ref.opinion = { ...opinion, focus: request.focus };
    await tx.update(runs).set({ artifacts: refs }).where(eq(runs.id, run.id));
  });
}
