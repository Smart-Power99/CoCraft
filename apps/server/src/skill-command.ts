import { skillResourceLimits as limits, binarySkillFile } from "@cocraft/protocol";
import { impeccableBundle } from "./impeccable-bundle.ts";
import { fromBufferPromise, type Entry } from "yauzl";
import { HarnessError, parseManifest } from "@cocraft/harness";
import { boundedResponse, invalid } from "./external.ts";
import { directory, validateFiles, type Resources } from "./skill-files.ts";
import type { SkillLibrary } from "./skill-library.ts";

// Translate supported installation syntax into immutable input data. Never invoke a shell.
export function parseCommand(command: string) {
  const line = command.trim().replace(/^\$[ \t]*/, "");
  const official = /^npx[ \t]+impeccable(?:@latest)?[ \t]+(?:skills[ \t]+)?(install|update)$/.exec(
    line,
  );
  if (official)
    return { repo: "pbakaus/impeccable", skill: "impeccable", update: official[1] === "update" };
  const add =
    /^npx[ \t]+skills(?:@latest)?[ \t]+add[ \t]+(?:https:\/\/github\.com\/)?([a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_-][a-z0-9_.-]{0,99})\/?(?:[ \t]+--skill[ \t]+(["']?)([a-z0-9-]{1,64})\2)?(?:[ \t]+(?:-g|--global|-y|--yes))*$/i.exec(
      line,
    );
  if (!add)
    throw invalid(
      "支持 npx impeccable skills install / update 或 npx skills add 作者/仓库 --skill 技能名。请只粘贴一条命令。",
    );
  return { repo: add[1]!.replace(/\.git$/i, ""), skill: add[3], update: false };
}
type Command = ReturnType<typeof parseCommand>;
type Listing = { name: string; description: string; repo: string };
export async function archiveSkill(
  bytes: Buffer,
  command: Command,
  version?: string,
  listing?: Listing[],
) {
  const zip = await fromBufferPromise(bytes, {
    lazyEntries: true,
    validateEntrySizes: true,
    autoClose: false,
  });
  try {
    if (zip.entryCount > 15000) throw invalid("仓库文件过多，请使用本地目录。");
    const entries = new Map<string, Entry>();
    const manifests = new Map<string, { base: string; source: string }>();
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let total = 0;
    async function read(e: Entry, max: number) {
      if (e.uncompressedSize > max || ((e.externalFileAttributes >>> 16) & 0xf000) === 0xa000)
        throw invalid("文件过大或含符号链接，请改用本地目录。");
      const stream = await zip.openReadStreamPromise(e);
      const parts: Buffer[] = [];
      for await (const chunk of stream) {
        total += chunk.length;
        if (total > limits.bytes) throw invalid("解压资源过大。");
        parts.push(chunk);
      }
      return Buffer.concat(parts);
    }
    for await (const e of zip.eachEntry()) {
      if (e.fileName.endsWith("/")) continue;
      if (version && !e.fileName.startsWith(".agents/skills/impeccable/")) continue;
      const path = version ? e.fileName : e.fileName.slice(e.fileName.indexOf("/") + 1);
      if (entries.has(path)) throw invalid("目录中存在重复路径。");
      entries.set(path, e);
    }
    for (const [path, e] of entries) {
      if (!/^(?:(?:\.agents\/skills\/|skills\/)?[\w.-]+\/)?SKILL\.md$/.test(path)) continue;
      if (manifests.size >= 1000) throw invalid("仓库技能过多，请指定本地目录。");
      const source = decoder.decode(await read(e, 65536));
      if (command.skill && !source.includes(command.skill)) continue;
      let manifest;
      try {
        manifest = parseManifest(source);
      } catch (error) {
        if (listing || command.skill) continue;
        throw error;
      }
      const { name, description } = manifest;
      if (listing) listing.push({ name, description, repo: command.repo });
      if (command.skill && name !== command.skill) continue;
      const base = path.slice(0, -8);
      if (manifests.has(name)) throw invalid("存在多个同名技能，请选择明确的技能目录。");
      manifests.set(name, { base, source });
    }
    if (!manifests.size) throw invalid("仓库中没有找到匹配的技能，请检查 --skill 名称。");
    if (listing) return { source: "", files: [], via: command.repo, omitted: 0, id: "" };
    if (manifests.size !== 1)
      throw invalid("请加 --skill 指定其中一项：" + [...manifests.keys()].join("、"));
    const [name, { base, source }] = [...manifests][0]!;
    const selected = [...entries].filter(
      ([p]) =>
        p.startsWith(base) &&
        /^(reference|references|library|subskills|tools|scripts|assets|templates|agents)\//.test(
          p.slice(base.length),
        ),
    );
    const large =
      selected.length > limits.count ||
      selected.reduce((n, [, e]) => n + e.uncompressedSize, 0) > limits.bytes;
    const files: Resources = [];
    let omitted = 0;
    for (const [p, e] of selected) {
      const path = p.slice(base.length);
      if (large && path.startsWith("assets/")) {
        omitted++;
        continue;
      }
      if (files.length >= limits.count) throw invalid("技能资源超过 4096 份。");
      const data = await read(e, limits.perFile);
      files.push({
        path,
        content: binarySkillFile.test(path) ? data.toString("base64") : decoder.decode(data),
      });
    }
    validateFiles(files);
    const commit = String(zip.comment);
    return {
      source,
      files,
      via: version
        ? "Impeccable v" + version + " · 官方签名已验证"
        : command.repo +
          "/" +
          base +
          " · " +
          name +
          (/^[a-f0-9]{40}$/.test(commit) ? " · " + commit.slice(0, 10) : ""),
      omitted,
      id: "user-" + name,
    };
  } finally {
    zip.close();
  }
}
let cached: { repo: string; bytes: Buffer; until: number } | undefined;
async function download(repo: string, refresh = false) {
  if (!refresh && cached?.repo === repo && cached.until > Date.now()) return cached.bytes;
  const { bytes } = await boundedResponse(
    "https://codeload.github.com/" + repo + "/zip/HEAD",
    128 * 1024 * 1024,
    undefined,
    undefined,
    undefined,
    false,
    120000,
  );
  if (bytes.length <= 32 * 1024 * 1024) cached = { repo, bytes, until: Date.now() + 300000 };
  return bytes;
}
const repository = /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_-][a-z0-9_.-]{0,99}$/i;
export async function discover(query: string, kind: string) {
  const q = query.trim();
  if (kind === "search") {
    if (q.length < 2) throw invalid("请输入至少两个字符。");
    const { bytes } = await boundedResponse(
      "https://skills.sh/api/search?limit=40&q=" + encodeURIComponent(q),
      512000,
    );
    const payload = JSON.parse(bytes.toString());
    if (!Array.isArray(payload.skills)) throw invalid("无法读取 skills.sh 搜索结果。");
    return payload.skills
      .slice(0, 40)
      .flatMap((x: { source?: string; skillId?: string; installs?: number }) =>
        typeof x?.source === "string" &&
        repository.test(x.source) &&
        typeof x.skillId === "string" &&
        /^[a-z0-9-]{1,64}$/.test(x.skillId)
          ? [
              {
                repo: x.source,
                name: x.skillId,
                description: Number.isSafeInteger(x.installs) ? x.installs + " 次安装" : "",
              },
            ]
          : [],
      );
  }
  const repo = q
    .replace(/^https:\/\/github\.com\//i, "")
    .replace(/\/$/, "")
    .replace(/\.git$/i, "");
  if (!repository.test(repo)) throw invalid("请输入 GitHub 的 作者/仓库 或仓库链接。");
  if (loading) throw invalid("正在读取其他技能包，请稍后重试。");
  loading = true;
  try {
    // Fetch only the index when possible. Large repositories may contain unrelated media.
    try {
      const { bytes } = await boundedResponse(
        "https://api.github.com/repos/" + repo + "/git/trees/HEAD?recursive=1",
        4000000,
        AbortSignal.timeout(10000),
      );
      const tree = JSON.parse(bytes.toString());
      if (!tree.truncated && Array.isArray(tree.tree)) {
        const paths = new Map<string, string>();
        for (const entry of tree.tree) {
          if (entry.type !== "blob" || !/^100(644|755)$/.test(entry.mode)) continue;
          const match = /^(?:(?:\.agents\/skills|skills)\/)?([a-z0-9-]{1,64})\/SKILL\.md$/.exec(
            entry.path,
          );
          if (match) paths.set(match[1]!, entry.path.slice(0, -9));
        }
        if (paths.size) {
          recent = { repo, paths };
          return [...paths].map(([name, path]) => ({
            name,
            repo,
            description: path + "/SKILL.md",
          }));
        }
      }
    } catch {
      /* Use the bounded archive reader when the tree API is unavailable. */
    }
    const rows: Listing[] = [];
    await archiveSkill(
      await download(repo, true),
      { repo, skill: undefined, update: false },
      undefined,
      rows,
    );
    return rows;
  } finally {
    loading = false;
  }
}
let recent: { repo: string; paths: Map<string, string> } | undefined;
async function loadSkill(command: Command, refresh: boolean) {
  const { repo, skill } = command;
  const path = skill && recent?.repo === repo ? recent.paths.get(skill) : undefined;
  if (skill && (path || repo === "anthropics/skills")) {
    const [owner, name] = repo.split("/");
    try {
      const pkg = await directory(owner!, name!, "HEAD", path ?? "skills/" + skill);
      const manifest = parseManifest(pkg.source);
      return { ...pkg, via: repo + " · " + pkg.via, id: "user-" + manifest.name, omitted: 0 };
    } catch {
      /* Larger packages require the archive reader. */
    }
  }
  return archiveSkill(await download(repo, refresh), command);
}
let loading = false;
export async function commandPreview(input: string, skills: SkillLibrary, refresh = false) {
  const command = parseCommand(input);
  if (loading) throw invalid("正在读取其他技能包，请稍后重试。");
  loading = true;
  try {
    const official = command.repo === "pbakaus/impeccable" && command.skill === "impeccable";
    const bundle = official ? await impeccableBundle() : undefined;
    const result = bundle
      ? await archiveSkill(bundle.bytes, command, bundle.version)
      : await loadSkill(command, command.update || refresh);
    const revision = await skills.revision(result.id);
    if (command.update && !revision) throw invalid("尚未安装，请先使用 install。");
    if (command.update && result.omitted) throw invalid("资源不完整，无法更新。");
    return {
      ...result,
      origin: official
        ? "npx impeccable skills install"
        : "npx skills add " + command.repo + " --skill " + result.id.slice(5),
      update: command.update ? { id: result.id, revision } : undefined,
    };
  } catch (error) {
    if (error instanceof HarnessError) throw error;
    throw invalid("读取 GitHub 技能包失败，请检查仓库、网络或改用本地目录。");
  } finally {
    loading = false;
  }
}
