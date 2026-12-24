import { skillResourceLimits as limits, binarySkillFile } from "@cocraft/protocol";
import Type, { type Static } from "typebox";
import { invalid, boundedDownload } from "./external.ts";
import { runSandbox } from "./sandbox.ts";
import { modelImage } from "./attachment-readers.ts";

export const resources = Type.Array(
  Type.Object(
    {
      path: Type.String({ maxLength: 180 }),
      content: Type.String({ maxLength: limits.perFile }),
    },
    { additionalProperties: false },
  ),
  { maxItems: limits.count },
);
export type Resources = Static<typeof resources>;
const image = /\.(png|jpe?g|webp)$/i;
function valid(path: string) {
  return (
    /^(reference|references|library|subskills|tools|scripts|assets|templates|agents)\//.test(
      path,
    ) &&
    path.length <= 180 &&
    path.split("/").every((p) => /^[\p{L}\p{N}_-][\p{L}\p{N}_. -]*$/u.test(p)) &&
    (/\.(toml|cmd|md|txt|json|csv|ya?ml|css|html|js|mjs|ts|py|sh|svg|xml|png|jpe?g|webp|woff2|mp4)$/i.test(
      path,
    ) ||
      /\/LICENSE$/i.test(path) ||
      /^scripts\/[-\w]+$/.test(path))
  );
}
export function validateFiles(files: Resources) {
  let size = 0;
  const seen = new Set<string>();
  if (files.length > limits.count) throw invalid("技能资源最多 4096 份。");
  for (const { path, content } of files) {
    if (!valid(path) || seen.has(path.toLowerCase()) || content.includes("\0"))
      throw invalid("不支持或重复的资源路径：" + path);
    if (binarySkillFile.test(path) && Buffer.from(content, "base64").toString("base64") !== content)
      throw invalid("二进制素材格式错误。");
    seen.add(path.toLowerCase());
    size += Buffer.byteLength(content);
    if (size > limits.bytes || Buffer.byteLength(content) > limits.perFile)
      throw invalid("资源总计最多 160 MiB，每份最多 1.6 MB。");
  }
}
export async function directory(owner: string, repo: string, ref: string, root: string) {
  const signal = AbortSignal.timeout(30000);
  const api = "https://api.github.com/repos/" + owner + "/" + repo;
  const tree = JSON.parse(
    (
      await boundedDownload(
        api + "/git/trees/" + encodeURIComponent(ref) + "?recursive=1",
        4000000,
        signal,
      )
    ).toString(),
  );
  if (tree.truncated || !Array.isArray(tree.tree) || !/^[a-f0-9]{40}$/.test(tree.sha))
    throw invalid("目录过大，请用本地目录安装。");
  const prefix = root ? root + "/" : "";
  const paths: { path: string; sha: string; size: number; mode: string }[] = tree.tree
    .filter((e: { path: string; type: string }) => e.type !== "tree" && e.path.startsWith(prefix))
    .map((e: { path: string }) => ({ ...e, path: e.path.slice(prefix.length) }))
    .filter(
      (e: { path: string }) =>
        e.path === "SKILL.md" ||
        /^(reference|references|library|subskills|tools|scripts|assets|templates|agents)\//.test(
          e.path,
        ),
    );
  if (
    !paths.some((p) => p.path === "SKILL.md") ||
    paths.length > 41 ||
    paths.some(
      (p) =>
        !/^100(644|755)$/.test(p.mode) ||
        !/^[a-f0-9]{40}$/.test(p.sha) ||
        (p.path !== "SKILL.md" && !valid(p.path)),
    ) ||
    paths.reduce((n, p) => n + p.size, 0) > 700000
  )
    throw invalid(
      "缺少 SKILL.md、含不支持的文件或超过 GitHub 读取限制（40 份资源、700 KB）。大型技能请选择本地目录。",
    );
  const files: Resources = [];
  let source = "";
  const queue = paths.values();
  async function worker() {
    for (const item of queue) {
      const data = await boundedDownload(
        api + "/git/blobs/" + item.sha,
        item.path === "SKILL.md" ? 65536 : 400000,
        signal,
        { Accept: "application/vnd.github.raw+json" },
      );
      const content = binarySkillFile.test(item.path)
        ? data.toString("base64")
        : new TextDecoder("utf-8", { fatal: true }).decode(data);
      if (item.path === "SKILL.md") source = content;
      else files.push({ path: item.path, content });
    }
  }
  await Promise.all([worker(), worker(), worker()]);
  validateFiles(files);
  return {
    source,
    files: files.sort((a, b) => a.path.localeCompare(b.path)),
    via: "GitHub · " + tree.sha.slice(0, 10),
  };
}
export function packageReader(files: Resources, canRun: boolean) {
  validateFiles(files);
  return async (path: string, input: string | undefined, vision: boolean, signal?: AbortSignal) => {
    if (path === "." && input === undefined) return { text: files.map((f) => f.path).join("\n") };
    if (input === undefined && path.endsWith("/")) {
      const children = files.filter((f) => f.path.startsWith(path));
      if (!children.length) throw Error("技能中没有这个目录。");
      return { text: children.map((f) => f.path).join("\n") };
    }
    const file = files.find((f) => f.path === path);
    if (!file) throw Error("技能中没有这个资源。");
    if (input !== undefined) {
      if (!canRun || !process.env.COCRAFT_SANDBOX_SOCKET || !/^scripts\/.+\.m?js$/.test(path))
        throw Error("仅支持声明 bash 的技能在容器中运行独立 Node 脚本。");
      const script = path.endsWith(".mjs") ? "main.mjs" : "main.cjs";
      return {
        text: await runSandbox(
          "node " + script + " < input.txt",
          { ["/work/" + script]: file.content, "/work/input.txt": input },
          signal,
        ),
      };
    }
    if (image.test(path)) {
      if (!vision) throw Error("当前模型不支持看图。");
      return {
        text: path,
        image: (await modelImage(Buffer.from(file.content, "base64"))).toString("base64"),
      };
    }
    if (binarySkillFile.test(path))
      return {
        text:
          path +
          " 为二进制素材，仅提供文件信息。大小 " +
          Buffer.byteLength(file.content, "base64") +
          " 字节。",
      };
    return { text: file.content };
  };
}
