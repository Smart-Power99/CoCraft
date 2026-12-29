import { it, expect } from "vitest";
import { provision } from "../src/auth.ts";
import { setup } from "./helpers.ts";

it("isolates conversations, files and runs, restricts settings and revokes logins", async () => {
  const { db, app, store } = await setup({ auth: true, office: true });
  const password = "fixture-only";
  await provision(db, "owner", password, true);
  await provision(db, "member", password);
  const legacy = await store.createSession({});
  const login = async (username: string, secret = password) =>
    app.inject({ method: "POST", url: "/auth/login", payload: { username, password: secret } });
  const catalog = (await app.inject("/guest/catalog")).json();
  expect(Object.keys(catalog).sort()).toEqual(["images", "models", "skills"]);
  expect(catalog.models).toEqual([]);
  expect(catalog.skills).toContainEqual(expect.objectContaining({ id: "word" }));
  for (const skill of catalog.skills)
    expect(Object.keys(skill).sort()).toEqual(["description", "id", "name"]);
  for (const path of ["/sessions", "/models", "/skills", "/mcp", "/plugins"])
    expect((await app.inject(path)).statusCode).toBe(401);
  expect((await login("owner", "bad")).statusCode).toBe(401);
  const response = await login("owner");
  expect(response.headers["set-cookie"]).toContain("HttpOnly");
  const cookie = "cocraft=" + response.cookies[0]!.value;
  const member = "cocraft=" + (await login("member")).cookies[0]!.value;
  const get = (url: string, token = cookie) => app.inject({ url, headers: { cookie: token } });
  expect((await get("/sessions/" + legacy.id)).statusCode).toBe(404);
  const id = (
    await app.inject({ url: "/sessions", method: "POST", headers: { cookie }, payload: {} })
  ).json().id;
  expect((await get("/sessions")).json().sessions).toHaveLength(1);
  expect((await get("/sessions", member)).json().sessions).toHaveLength(0);
  await app.inject({
    url: "/sessions",
    method: "POST",
    headers: { cookie },
    payload: { title: "second" },
  });
  const ordered = (await get("/sessions")).json().sessions;
  expect(ordered).toHaveLength(2);
  expect((await get("/sessions?offset=1&limit=1")).json().sessions).toEqual(ordered.slice(1));
  expect((await get("/sessions?offset=1&limit=1", member)).json().sessions).toEqual([]);
  expect((await get("/sessions?offset=-1")).statusCode).toBe(400);
  const run = await store.createRun({ sessionId: id, model: "faux/alpha" });
  for (const path of [
    "/sessions/" + id,
    "/sessions/" + id + "/files",
    "/runs/" + run.id,
    "/runs/" + run.id + "/events",
  ]) {
    expect((await get(path, member)).statusCode, path).toBe(404);
  }
  expect((await get("/sessions/" + id + "/files")).statusCode).toBe(200);
  expect((await get("/mcp", member)).statusCode).toBe(403);
  expect((await get("/mcp")).statusCode).toBe(200);
  const change = {
    url: "/auth/presence",
    method: "PATCH" as const,
    payload: { presence: "focus" },
  };
  expect(
    (await app.inject({ ...change, headers: { cookie, origin: "https://other.invalid" } }))
      .statusCode,
  ).toBe(403);
  expect((await app.inject({ ...change, headers: { cookie } })).statusCode).toBe(200);
  expect((await get("/auth/me")).json().presence).toBe("focus");
  expect(
    (await app.inject({ method: "POST", url: "/auth/logout", headers: { cookie } })).statusCode,
  ).toBe(204);
  expect((await get("/auth/me")).statusCode).toBe(401);
  expect((await login("owner")).json().presence).toBe("focus");
}, 30000);
