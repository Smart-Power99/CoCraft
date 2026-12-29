import { test } from "node:test";
import assert from "node:assert/strict";
import {
  canvasSnapshot,
  selectedFile,
  uploadRoomCopy,
  type CanvasSource,
} from "../src/rooms/canvas-share.ts";
import { api } from "../src/api.ts";
const html: CanvasSource = {
  inline: true,
  name: "预览.html",
  text: "<title>花园</title>上午",
  draft: "<title>周四 / 夕阳</title>晚上",
};
test("canvas sharing freezes a single selected revision, never the paired original and edit", () => {
  const original = canvasSnapshot(html, false);
  const edit = canvasSnapshot(html, true);
  assert.equal(original.name, "花园.html");
  assert.equal(edit.name, "周四 夕阳.html");
  assert.equal(edit.text, html.draft);
  assert.equal(canvasSnapshot({ ...html, draft: "<p>新内容</p>" }, true).name, "我的作品.html");
  assert.equal(original.text, html.text);
  assert(!JSON.stringify(edit).includes("上午"));
  assert(!JSON.stringify(original).includes("晚上"));
  assert.equal(canvasSnapshot({ ...html, draft: "" }, true).text, "");
  assert.equal(
    canvasSnapshot({ ...html, draft: "<title>" + "🌱".repeat(89) + "</title>" }, true).name,
    "🌱".repeat(72) + ".html",
  );
});
test("offline interactive work, diagrams and SVG travel as HTML while Markdown stays editable", () => {
  for (const [ext, compile] of [
    ["tsx", "react"],
    ["jsx", "react"],
    ["react", "react"],
    ["mermaid", "diagram"],
    ["mmd", "diagram"],
    ["svg", undefined],
  ]) {
    const copy = canvasSnapshot({ inline: true, text: "content", name: "预览." + ext }, false);
    assert.equal(copy.compile, compile);
    assert.equal(copy.kind, "html");
    assert(copy.name.endsWith(".html"));
  }
  const doc = canvasSnapshot({ inline: true, name: "预览.md", text: "# 邀请\n\n春天" }, false);
  assert.equal(doc.name, "邀请.md");
  assert.equal(doc.kind, "text");
});
test("file sharing pins the selected file id, including older revisions and same names", () => {
  const a = { id: "old", name: "邀请.html", kind: "html" as const, runId: null, size: 10 };
  const b = { ...a, id: "new", parentId: a.id },
    c = { ...a, id: "another" };
  const list = [a, b, c];
  const selection = { ...selectedFile("s", list, a.id), draft: "本地" };
  assert.equal(selection.version, "第 1 版");
  assert.equal(selectedFile("s", list, b.id).version, "第 2 版 · 最新");
  assert.equal(selectedFile("s", list, c.id).version, undefined);
  assert.deepEqual(canvasSnapshot(selection, false).ref, { session: "s", file: "old" });
  assert.equal(canvasSnapshot(selection, true).ref, undefined);
  assert.throws(() => selectedFile("s", list, "missing"), /找不到/);
});
test("temporary uploads clean up after failure, without reporting a committed copy as failed", async (t) => {
  const file = new File(["test"], "test.md", { type: "text/plain" });
  t.mock.method(api, "createSession", async () => ({ id: "temp" }));
  const upload = t.mock.method(api, "uploadFile", async () => ({ id: "saved" }));
  const del = t.mock.method(api, "deleteSession", async () => {});
  await assert.rejects(
    uploadRoomCopy(
      file,
      async () => {
        throw new Error("offline");
      },
      assert.fail,
    ),
    /offline/,
  );
  assert.equal(del.mock.callCount(), 1);
  assert.equal(del.mock.calls[0].arguments[0], "temp");
  upload.mock.mockImplementationOnce(async () => {
    throw new Error("upload failed");
  });
  await assert.rejects(
    uploadRoomCopy(file, async () => assert.fail(), assert.fail),
    /upload failed/,
  );
  assert.equal(del.mock.callCount(), 2);
  del.mock.mockImplementationOnce(async () => {
    throw new Error("network");
  });
  let notice = "";
  await uploadRoomCopy(
    file,
    async (ref) => assert.deepEqual(ref, { session: "temp", file: "saved" }),
    (s) => {
      notice = s;
    },
  );
  assert.match(notice, /未能清理/);
});
