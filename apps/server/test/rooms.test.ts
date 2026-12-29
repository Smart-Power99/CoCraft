import { it, expect } from "vitest";
import { setup } from "./helpers.ts";
import { provision } from "../src/auth.ts";
it("limits invitations, snapshots and concurrent moves to room members", async () => {
  const { db, app } = await setup({ auth: true, office: true });
  const cookies = new Map<string, string>();
  async function login(username: string) {
    const password = "fixture-only";
    await provision(db, username, password);
    const cookie =
      "cocraft=" +
      (await app.inject({ url: "/auth/login", method: "POST", payload: { username, password } }))
        .cookies[0]!.value;
    cookies.set(username, cookie);
    return (
      url: string,
      payload?: object,
      method: "POST" | "GET" | "PATCH" | "PUT" | "DELETE" = payload ? "POST" : "GET",
    ) => app.inject({ url, headers: { cookie }, method, payload });
  }
  const a = await login("alice"),
    b = await login("bobby");
  const room = "/rooms/" + (await a("/rooms", { name: "设计" })).json().id;
  expect((await b(room)).statusCode).toBe(404);
  expect((await b(room + "/items", { type: "chat", body: "非法" })).statusCode).toBe(404);
  const invite = (await a(room + "/invite", { rotate: false })).json();
  const next = (await a(room + "/invite", { rotate: true })).json();
  expect((await b("/rooms/join", invite)).statusCode).toBe(404);
  expect((await b("/rooms/join", next)).statusCode).toBe(200);
  expect((await b(room + "/invite", { rotate: false })).statusCode).toBe(404);
  const personal = (await a("/sessions", { title: "个人" })).json();
  const legacy = (await a("/sessions", { title: "私人工作记录" })).json();
  expect((await b(room + "/session", { previous: legacy.id })).statusCode).toBe(404);
  expect((await a(room + "/session", { previous: legacy.id })).json().id).toBe(legacy.id);
  expect((await a(room + "/session", {})).json().id).toBe(legacy.id);
  expect((await a("/sessions")).json().sessions.map((s: { id: string }) => s.id)).toEqual([
    personal.id,
  ]);
  expect((await a("/rooms")).json()[0].sessionTitle).toBe("私人工作记录");
  expect((await b("/rooms")).body).not.toContain("私人工作记录");
  expect((await b(room)).body).not.toContain(legacy.id);
  const threads = await Promise.all([b(room + "/session", {}), b(room + "/session", {})]);
  expect(threads[0]!.json().id).toBe(threads[1]!.json().id);
  expect(threads[0]!.json().id).not.toBe(legacy.id);
  expect((await b("/sessions")).json().sessions).toHaveLength(0);
  expect((await b("/sessions/" + legacy.id)).statusCode).toBe(404);
  await a(room + "/items", { type: "chat", body: "你好" });
  const note = (await b(room + "/items", { type: "note", body: "草稿", title: "文档" })).json();
  const move = { x: 20, y: 45, version: 0 };
  const url = room + "/items/" + note.id;
  expect((await a(url, move, "PATCH")).statusCode).toBe(200);
  expect((await b(url, move, "PATCH")).statusCode).toBe(409);
  const data = (await b(room)).json();
  expect(data.messages[0].body).toBe("你好");
  expect(data.cards[0].x).toBe(20);
  expect((await a(room + "?revision=" + data.revision)).statusCode).toBe(204);
  const hide = { onCanvas: false, version: 1 };
  expect((await b(url, hide, "PATCH")).statusCode).toBe(200);
  expect((await a(room + "?revision=" + data.revision)).json().cards[0].onCanvas).toBe(false);
  expect((await a(url, { ...move, version: 2 }, "PATCH")).statusCode).toBe(409);
  expect((await a(url + "?version=1", undefined, "DELETE")).statusCode).toBe(409);
  expect((await a(url, { onCanvas: true, version: 2 }, "PATCH")).statusCode).toBe(200);
  const own = (await a(room + "/items", { type: "note", title: "房主", body: "测试" })).json();
  const ownUrl = room + "/items/" + own.id;
  expect((await b(ownUrl, { ...hide, version: 0 }, "PATCH")).statusCode).toBe(409);
  expect((await b(ownUrl + "?version=0", undefined, "DELETE")).statusCode).toBe(409);
  expect(
    (await a(room + "/items/" + data.messages[0].id + "?version=0", undefined, "DELETE"))
      .statusCode,
  ).toBe(409);
  expect((await a(url + "?version=3", undefined, "DELETE")).statusCode).toBe(204);
  const result = (await b(room)).json();
  expect(result.cards.map((i: { id: string }) => i.id)).toEqual([own.id]);
  expect(result.messages).toHaveLength(1);
  const changes = { version: 0, title: "新标题", body: "手动更新" };
  expect((await b(ownUrl + "/content", changes, "PUT")).statusCode).toBe(409);
  expect((await a(ownUrl + "/content", changes, "PUT")).json()).toMatchObject({
    ...changes,
    version: 1,
  });
  expect((await a(ownUrl + "/content", changes, "PUT")).statusCode).toBe(409);
  expect((await b(room)).json().cards[0].body).toBe(changes.body);
  const session = (await a("/sessions", {})).json().id;
  expect((await b(room + "/items", { type: "file", session, file: "not-owned" })).statusCode).toBe(
    404,
  );
  const file = "a".repeat(32);
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR8sAAAAASUVORK5CYII=",
    "base64",
  );
  const upload = await app.inject({
    url: "/sessions/" + session + "/files/" + file + "?name=photo.png",
    method: "PUT",
    headers: { cookie: cookies.get("alice")!, "content-type": "application/octet-stream" },
    payload: png,
  });
  expect(upload.statusCode).toBe(200);
  const photo = { type: "chat-image", session, file, body: "好看！🎉" };
  expect((await b(room + "/items", photo)).statusCode).toBe(404);
  const sent = (await a(room + "/items", photo)).json();
  expect(sent).toMatchObject({ kind: "png", title: null, body: photo.body });
  const shared = (await b(room)).json();
  expect(shared.cards).toHaveLength(1);
  expect(shared.messages.at(-1).id).toBe(sent.id);
  const src = room + "/items/" + sent.id;
  expect((await b(src)).rawPayload).toEqual(png);
  const other = await login("carol");
  expect((await other(src)).statusCode).toBe(404);
  expect((await a(src + "?version=0", undefined, "DELETE")).statusCode).toBe(409);
  const publish = { type: "file", session, file, publishId: "b".repeat(32) };
  const copies = await Promise.all([a(room + "/items", publish), a(room + "/items", publish)]);
  expect(copies.map((r) => r.statusCode)).toEqual([200, 200]);
  const copy = copies[0]!.json();
  expect(copies[1]!.json().id).toBe(copy.id);
  expect(copy).toMatchObject({ title: "photo.png", kind: "png", onCanvas: true });
  const after = (await b(room)).json();
  expect(after.cards).toHaveLength(2);
  expect(after.revision).toBe(shared.revision + 1);
  expect(JSON.stringify(after)).not.toContain(session);
  expect(JSON.stringify(after)).not.toContain(file);
  expect((await b(room + "/items", publish)).statusCode).toBe(404);
  const second = "c".repeat(32);
  const uploadCopy = async (owner: string, s: string, name: string, bytes: Buffer) =>
    app.inject({
      url: "/sessions/" + s + "/files/" + second + "?name=" + name,
      method: "PUT",
      headers: { cookie: cookies.get(owner)!, "content-type": "application/octet-stream" },
      payload: bytes,
    });
  const sessionB = (await b("/sessions", {})).json().id;
  expect((await uploadCopy("bobby", sessionB, "photo.png", png)).statusCode).toBe(200);
  expect(
    (await b(room + "/items", { ...publish, session: sessionB, file: second })).statusCode,
  ).toBe(409);
  expect((await uploadCopy("alice", session, "hello.md", Buffer.from("draft"))).statusCode).toBe(
    200,
  );
  expect((await a(room + "/items", { ...publish, file: second })).statusCode).toBe(409);
  const secondRoom = "/rooms/" + (await a("/rooms", { name: "其他" })).json().id;
  expect((await a(secondRoom + "/items", publish)).statusCode).toBe(409);
  expect((await a(secondRoom)).json().cards).toHaveLength(0);
  expect((await a("/sessions/" + session, undefined, "DELETE")).statusCode).toBe(204);
  expect((await b(room + "/items/" + copy.id)).rawPayload).toEqual(png);
  expect((await other(room + "/items/" + copy.id)).statusCode).toBe(404);
}, 30000);
