import { expect, it, vi } from "vitest";
import JSZip from "jszip";
import { parseCommand, archiveSkill } from "../src/skill-command.ts";
import * as external from "../src/impeccable-bundle.ts";
import { setup } from "./helpers.ts";
it("recognizes supported commands as data and rejects arbitrary shell syntax", () => {
  expect(parseCommand("$ npx impeccable skills install")).toEqual({
    repo: "pbakaus/impeccable",
    skill: "impeccable",
    update: false,
  });
  expect(
    parseCommand(
      'npx skills@latest add https://github.com/Leonxlnx/taste-skill --skill "design-taste-frontend" -g -y',
    ).skill,
  ).toBe("design-taste-frontend");
  for (const bad of [
    "npx evil install",
    "npx impeccable skills install && echo test",
    "npx skills add a/b;exit",
    "npx skills add a/b\nnpx skills add a/c",
    "npx skills add https://example.com/foo/bar",
  ])
    expect(() => parseCommand(bad)).toThrow();
});
it("previews install and update without executing code, preserves previous resources and rejects stale updates", async () => {
  const t = await setup({ office: true });
  const zip = new JSZip();
  const root = ".agents/skills/impeccable/";
  const source = "---\nname: impeccable\ndescription: Design\n---\nReview";
  zip
    .file(root + "SKILL.md", source)
    .file(root + "agents/check.toml", "old")
    .file(root + "scripts/a.js", "throw Error('must not run')");
  zip.file("repo-HEAD/skills/other/SKILL.md", source.replace("impeccable", "other"));
  const bytes = () => zip.generateAsync({ type: "nodebuffer" });
  await expect(
    archiveSkill(await bytes(), parseCommand("npx skills add owner/repo")),
  ).rejects.toThrow("--skill");
  const spy = vi.spyOn(external, "impeccableBundle").mockImplementation(async () => ({
    bytes: Buffer.from(await bytes()),
    version: "4.13.20",
  }));
  try {
    const preview = (op: string) =>
      t.app.inject({
        method: "POST",
        url: "/skills/preview",
        payload: { url: "npx impeccable skills " + op },
      });
    expect((await preview("update")).statusCode).toBe(400);
    const first = await preview("install");
    expect(first.statusCode).toBe(200);
    const { files } = first.json();
    expect(files).toHaveLength(2);
    expect(t.extensions.skills.get("user-impeccable")).toBeUndefined();
    expect(
      (
        await t.app.inject({
          method: "POST",
          url: "/skills",
          payload: { source, files, origin: first.json().origin },
        })
      ).statusCode,
    ).toBe(200);
    const check = () =>
      t.app.inject({ method: "POST", url: "/skills/user-impeccable/check", payload: {} });
    expect((await check()).json()).toEqual({ unchanged: true });
    expect((await t.app.inject({ url: "/plugins" })).json().origins["user-impeccable"].origin).toBe(
      "npx impeccable skills install",
    );
    zip.file(root + "agents/check.toml", "new");
    expect((await check()).json().update).toEqual({ id: "user-impeccable", revision: 1 });
    const second = (await preview("update")).json();
    expect(second.update).toEqual({ id: "user-impeccable", revision: 1 });
    const apply = () =>
      t.app.inject({
        method: "PUT",
        url: "/skills/user-impeccable/version",
        payload: { source, files: second.files, revision: second.update.revision },
      });
    expect((await apply()).statusCode).toBe(200);
    expect((await apply()).statusCode).toBe(400);
    await t.extensions.skills.update("user-impeccable", 2);
    expect((await t.extensions.skills.version("user-impeccable")).files).toEqual(files);
  } finally {
    spy.mockRestore();
  }
}, 30000);

it("lists skills from a repository and ignores unrelated manifests", async () => {
  const zip = new JSZip();
  for (const name of ["design", "review"])
    zip.file(
      "demo-HEAD/skills/" + name + "/SKILL.md",
      "---\nname: " + name + "\ndescription: UI\n---\nReview",
    );
  zip.file("demo-HEAD/tests/foo/SKILL.md", "unrelated");
  const list: { name: string; repo: string; description: string }[] = [];
  await archiveSkill(
    await zip.generateAsync({ type: "nodebuffer" }),
    parseCommand("npx skills add owner/demo"),
    undefined,
    list,
  );
  expect(list.map((x) => x.name)).toEqual(["design", "review"]);
});
