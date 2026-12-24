import { ModulePath } from "@cocraft/protocol";
import { build } from "esbuild";
import { posix } from "node:path";
import Type, { type Static } from "typebox";
import Value from "typebox/value";

export const projectFiles = Type.Array(
  Type.Object(
    {
      path: ModulePath,
      content: Type.String({ maxLength: 200000 }),
    },
    { additionalProperties: false },
  ),
  { minItems: 1, maxItems: 32 },
);
type Files = Static<typeof projectFiles>;
const signature = "<!--cocraft-project-v1:";
export function unpack(html: string) {
  const i = html.lastIndexOf(signature);
  if (i < 0 || !html.endsWith("-->")) return;
  const value = JSON.parse(Buffer.from(html.slice(i + signature.length, -3), "base64").toString());
  if (typeof value?.index !== "string" || !Value.Check(projectFiles, value.files))
    throw Error("项目源文件格式无效。");
  return value as { index: string; files: Files };
}
export async function compile(index: string, files: Files) {
  const sources = new Map(files.map((f) => [f.path, f.content]));
  const entry = files.filter((f) => /^main\.(js|ts)$/.test(f.path));
  if (
    !Value.Check(projectFiles, files) ||
    sources.size !== files.length ||
    entry.length !== 1 ||
    index.length > 200000
  )
    throw Error("项目需唯一 main.js 或 main.ts，文件路径不能重复。");
  const snapshot = Buffer.from(JSON.stringify({ index, files }));
  if (snapshot.length > 700000) throw Error("项目源文件总计超过 700 KB。");
  const result = await build({
    entryPoints: [entry[0]!.path],
    bundle: true,
    write: false,
    outfile: "page.js",
    platform: "browser",
    target: "es2022",
    logLevel: "silent",
    legalComments: "inline",
    metafile: true,
    plugins: [
      {
        name: "session",
        setup(b) {
          b.onResolve({ filter: /.*/ }, (args) => {
            if (
              args.kind !== "entry-point" &&
              !args.path.startsWith("./") &&
              !args.path.startsWith("../")
            )
              throw Error("仅可导入项目内相对路径：" + args.path);
            const base = posix.join(posix.dirname(args.importer), args.path);
            const path = [base, base + ".ts", base + ".js"].find((p) => sources.has(p));
            if (!path) throw Error("未找到项目文件 " + base);
            return { path, namespace: "project" };
          });
          b.onLoad({ filter: /.*/, namespace: "project" }, ({ path }) => ({
            contents: sources.get(path)!,
            loader: posix.extname(path).slice(1) as "js" | "ts" | "css" | "json",
          }));
        },
      },
    ],
  });
  const unused = files.filter((f) => !Object.hasOwn(result.metafile.inputs, "project:" + f.path));
  if (unused.length) throw Error("入口没有引用：" + unused.map((f) => f.path).join("、"));
  const css = result.outputFiles.find((f) => f.path.endsWith(".css"))?.text ?? "";
  const js = result.outputFiles.find((f) => f.path.endsWith(".js"))!.text;
  const inject = (text: string, tag: string, value: string) => {
    const pos = text.toLowerCase().lastIndexOf("</" + tag + ">");
    return pos < 0 ? text + value : text.slice(0, pos) + value + text.slice(pos);
  };
  const html = inject(
    inject(index, "head", "<style>" + css + "</style>"),
    "body",
    "<script>" + js + "</script>",
  );
  const output = html + signature + snapshot.toString("base64") + "-->";
  if (Buffer.byteLength(output) > 2 * 1024 * 1024) throw Error("项目构建结果超过 2 MiB。");
  return output;
}
