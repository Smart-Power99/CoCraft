import { it, expect } from "vitest";
import { lstat, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { setup } from "./helpers.ts";
import { parseSkill } from "../src/skill-library.ts";

it("indexes large resource collections on demand and keeps paths private", async () => {
  const files = Array.from({ length: 3530 }, (_, i) => ({
    path: "reference/" + i + ".md",
    content: "guide",
  }));
  files.push({ path: "library/colors.json", content: "{}" });
  const source = "---\nname: layout\ndescription: Layout\n---\nReview";
  const skill = parseSkill(source, files);
  expect((await skill.resource!("library/", undefined, false)).text).toBe("library/colors.json");
  await expect(skill.resource!("missing/", undefined, false)).rejects.toThrow();
  expect(skill.instructions).not.toContain("reference/1.md");
  expect((await skill.resource!(".", undefined, false)).text).toContain("library/colors.json");
  expect(() => parseSkill(source, [{ path: "library/../private.json", content: "" }])).toThrow();
  await expect(skill.resource!("scripts/test.js", "", false)).rejects.toThrow();
});

const root = process.env.COCRAFT_TEST_SKILLS;
it.skipIf(!root)(
  "imports both design directories via the installation API and reopens their resources",
  async () => {
    const t = await setup({ office: true });
    for (const [dir, name] of [
      ["impeccable", "impeccable"],
      ["taste-skill", "design-taste-frontend"],
    ] as const) {
      const base = join(root!, dir);
      const source = await readFile(join(base, "SKILL.md"), "utf8");
      const files = [];
      for (const path of await readdir(base, { recursive: true })) {
        if (!path.includes("/")) continue;
        if (!(await lstat(join(base, path))).isFile()) continue;
        const content = await readFile(
          join(base, path),
          /\.(png|jpe?g|webp|woff2|mp4)$/i.test(path) ? "base64" : "utf8",
        );
        files.push({ path, content });
      }
      const response = await t.app.inject({
        method: "POST",
        url: "/skills",
        payload: { source, files },
      });
      expect(response.statusCode, response.body.slice(0, 220)).toBe(200);
      const id = "user-" + name;
      expect(response.json().id).toBe(id);
      await t.extensions.load();
      const skill = t.extensions.skills.get(id)!;
      const paths = (await skill.resource!(".", undefined, false)).text.split("\n");
      expect(paths).toHaveLength(files.length);
      for (const f of files.filter((f) => /^(references?|library)\//.test(f.path)))
        expect((await skill.resource!(f.path, undefined, false)).text === f.content).toBe(true);
      console.log(name, paths.length);
      await t.extensions.skills.remove(id);
    }
  },
  90000,
);
