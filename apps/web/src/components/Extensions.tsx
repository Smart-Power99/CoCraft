import { skillResourceLimits as limits, binarySkillFile } from "@cocraft/protocol";
import { useState } from "react";
import { Download } from "lucide-react";
import { describeError, request, sendJson } from "../api.ts";
import { ghostButton, primaryButton } from "./ModelSettings.tsx";
import { LabelInput } from "./bencho/LabelInput.tsx";
type Reload = { reload: () => void };
export type Preview = {
  origin?: string;
  source: string;
  via: string;
  files?: { path: string; content: string }[];
  update?: { id: string; revision: number };
  omitted?: number;
};
const muted = "text-[13px] leading-5 text-muted";
const danger = "rounded-xl bg-danger-soft px-3 py-2 text-sm wrap-anywhere text-danger";
export function SkillInstaller({ reload, initial }: Reload & { initial?: Preview }) {
  const [files, setFiles] = useState<{ path: string; content: string }[]>(initial?.files ?? []);
  const [update, setUpdate] = useState<Preview["update"]>(initial?.update);
  const [origin, setOrigin] = useState(initial?.origin);
  const [omitted, setOmitted] = useState(initial?.omitted ?? 0);
  function resetPreview() {
    setUpdate(undefined);
    setOrigin(undefined);
    setOmitted(0);
    inspect("");
    fail("");
  }
  async function folder(entries: File[]) {
    lock(true);
    fail("");
    setFiles([]);
    setSource("");
    setVia("");
    setLink("");
    resetPreview();
    try {
      const paths = entries.map((file) => ({
        file,
        path: file.webkitRelativePath.split("/").slice(1).join("/"),
      }));
      const main = paths.find((p) => p.path === "SKILL.md");
      if (!main || main.file.size > 65536)
        throw Error("请选择根目录含 SKILL.md 的单个 Skills 目录。");
      const assets = paths.filter((p) =>
        /^(reference|references|library|subskills|tools|assets|scripts|agents|templates)\//.test(
          p.path,
        ),
      );
      if (
        assets.length > limits.count ||
        assets.reduce((n, p) => n + p.file.size, 0) > limits.bytes
      )
        throw Error("资源超过 4096 份或 160 MiB。");
      const data: typeof files = [];
      for (let i = 0; i < assets.length; i += 16) {
        data.push(
          ...(await Promise.all(
            assets.slice(i, i + 16).map(async ({ file, path }) => {
              if (file.size > limits.perFile) throw Error(path + " 超过 1.6 MB。");
              if (!binarySkillFile.test(path))
                return {
                  path,
                  content: new TextDecoder("utf-8", { fatal: true }).decode(
                    await file.arrayBuffer(),
                  ),
                };
              const content = await new Promise<string>((resolve, reject) => {
                const reader = new FileReader();
                reader.onerror = () => reject(Error("无法读取 " + path));
                reader.onload = () => resolve(String(reader.result).split(",")[1]!);
                reader.readAsDataURL(file);
              });
              return { path, content };
            }),
          )),
        );
        setProgress(data.length + " / " + assets.length);
      }
      const encoder = new TextEncoder();
      if (
        data.some((f) => encoder.encode(f.content).length > limits.perFile) ||
        data.reduce((sum, f) => sum + encoder.encode(f.content).length, 0) > limits.bytes
      )
        throw Error("编码后超过单份 1.6 MB 或总计 160 MiB。");
      setSource(await main.file.text());
      setFiles(data);
      setVia("本地目录");
    } catch (e) {
      fail(describeError(e));
    } finally {
      setProgress("");
      lock(false);
    }
  }
  const [progress, setProgress] = useState("");
  const [preview, inspect] = useState("");
  const [via, setVia] = useState(initial?.via ?? "");
  const [link, setLink] = useState("");
  const [source, setSource] = useState(initial?.source ?? "");
  const [error, fail] = useState("");
  const [busy, lock] = useState(false);
  async function run(install: boolean) {
    lock(true);
    fail("");
    try {
      if (install) {
        if (update)
          await request(
            "/skills/" + update.id + "/version",
            sendJson("PUT", { source, files, revision: update.revision }),
          );
        else await request("/skills", sendJson("POST", { source, files, origin }));
        reload();
      } else {
        resetPreview();
        setSource("");
        setFiles([]);
        setVia("");
        const preview = await request<Preview>(
          "/skills/preview",
          sendJson("POST", { url: link.trim() }),
        );
        setFiles(preview.files ?? []);
        setSource(preview.source);
        setVia(preview.via);
        setUpdate(preview.update);
        setOrigin(preview.origin);
        setOmitted(preview.omitted ?? 0);
      }
    } catch (e) {
      fail(describeError(e));
    } finally {
      lock(false);
    }
  }
  return (
    <div className="space-y-4">
      <h4 className="text-lg font-semibold">
        {update ? "预览更新" : initial ? "预览安装" : "安装 Skills"}
      </h4>{" "}
      <fieldset disabled={busy} className="min-w-0 space-y-3 rounded-2xl border border-line p-4">
        {!initial && (
          <>
            {" "}
            <p className={muted}>
              粘贴安装命令或公开 GitHub 链接，也可选择本地目录。仅导入 Skills 文件，不执行命令。
              <a
                className="underline"
                href="https://github.com/anthropics/skills/tree/main/skills"
                target="_blank"
                rel="noreferrer"
              >
                浏览示例
              </a>
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <LabelInput
                label="安装命令或 GitHub 链接"
                value={link}
                onValue={(v) => {
                  setVia("");
                  setFiles([]);
                  resetPreview();
                  setLink(v);
                  setSource("");
                }}
                className="min-w-40 flex-1"
              />
              <button
                type="button"
                disabled={!link.trim()}
                className={ghostButton}
                onClick={() => void run(false)}
              >
                <Download className="size-4" />
                {busy && !source ? "读取中…" : "读取"}
              </button>
            </div>
            <div className="space-y-1 text-xs text-muted">
              <p>npx impeccable skills install · 已安装时可将 install 换成 update</p>
              <p>npx skills add 作者/仓库 --skill Skills 名</p>
            </div>
            <label className={ghostButton}>
              选择本地 Skills 目录
              <input
                type="file"
                multiple
                className="sr-only"
                ref={(el) => {
                  el?.setAttribute("webkitdirectory", "");
                }}
                onChange={(e) => {
                  const items = Array.from(e.target.files ?? []);
                  e.target.value = "";
                  if (items.length) void folder(items);
                  else fail("未读取到文件，请重新选择包含 SKILL.md 的目录。");
                }}
              />
            </label>
          </>
        )}
        {progress && (
          <p role="status" className={muted}>
            正在读取 {progress}
          </p>
        )}
        {omitted > 0 && (
          <p role="alert" className={danger}>
            Skills 包超过容量限制，未包含 assets 下的 {omitted} 份素材。依赖这些素材的步骤不可用。
          </p>
        )}
        {update && (
          <p className={muted}>
            将替换已安装的 {update.id.slice(5)}（v{update.revision}），可在版本管理中回退。
          </p>
        )}
        {files.length > 0 && (
          <details className="rounded-xl bg-chip p-3 text-sm">
            <summary className="cursor-pointer">{files.length} 份资源 · 展开核对</summary>
            <div className="max-h-56 overflow-auto">
              {files.map((f) => (
                <details
                  key={f.path}
                  onToggle={(e) => {
                    if (e.currentTarget.open) inspect(f.path);
                  }}
                  open={preview === f.path}
                >
                  <summary className="cursor-pointer py-1 wrap-anywhere">{f.path}</summary>
                  {preview === f.path &&
                    (/\.(png|jpe?g|webp)$/i.test(f.path) ? (
                      <img
                        alt={f.path}
                        src={"data:image/" + f.path.split(".").pop() + ";base64," + f.content}
                      />
                    ) : /\.(woff2|mp4)$/i.test(f.path) ? (
                      <span>二进制素材</span>
                    ) : (
                      <pre className="text-xs whitespace-pre-wrap wrap-anywhere">{f.content}</pre>
                    ))}
                </details>
              ))}
            </div>
          </details>
        )}
        {via && (
          <p className={muted} role="status">
            已从 {via} 读取，请核对正文。
          </p>
        )}
        <textarea
          aria-label="SKILL.md 全文"
          readOnly={!!origin}
          value={source}
          onChange={(e) => {
            setVia("");
            setSource(e.target.value);
          }}
          className="block h-44 w-full rounded-xl border border-line bg-sidebar p-3 font-mono text-sm"
          placeholder={"---\nname: my-skill\ndescription: Skills 用途\n---\n具体执行步骤"}
        />
        <p className={muted}>
          目录导入 reference、references、library、assets、templates、agents 和
          scripts。不会自动运行钩子。安装后全站可用，请核对许可与内容。声明 bash 的独立 Node
          脚本可在断网沙箱运行，其他脚本仅供阅读。
        </p>
        {error && (
          <p role="alert" className={danger}>
            {error}
          </p>
        )}
        <button
          type="button"
          disabled={!source.trim()}
          className={primaryButton}
          onClick={() => void run(true)}
        >
          {update ? "确认更新" : omitted ? "仅安装已列出的内容" : "确认安装"}
        </button>
      </fieldset>
    </div>
  );
}
export function McpPanel({ reload }: Reload) {
  const [id, setId] = useState(""),
    [url, setUrl] = useState(""),
    [token, setToken] = useState("");
  const [busy, lock] = useState(false),
    [error, fail] = useState(""),
    [result, report] = useState("");
  async function act(action: "test" | "save") {
    lock(true);
    fail("");
    report("");
    try {
      const response = await request<{ tools: string[] }>(
        action === "save" ? "/mcp" : "/mcp/test",
        sendJson("POST", { id: id.trim(), url: url.trim(), ...(token ? { token } : {}) }),
      );
      if (action === "test") {
        report("测试通过 · " + response.tools.join("、"));
        return;
      }
      reload();
    } catch (e) {
      fail(describeError(e));
    } finally {
      lock(false);
    }
  }
  const ready = /^[a-z][a-z0-9-]{0,31}$/.test(id) && url.trim();
  return (
    <div className="space-y-5">
      <h3 className="text-xl font-semibold">MCP 服务</h3>
      <fieldset
        disabled={busy}
        className="grid min-w-0 gap-3"
        onChange={() => {
          report("");
          fail("");
        }}
      >
        <LabelInput
          label="服务标识"
          value={id}
          onValue={setId}
          placeholder="design"
          hint="小写字母开头，支持数字和连字符，最多 32 位。"
        />
        <LabelInput
          label="Streamable HTTP 地址"
          value={url}
          onValue={setUrl}
          placeholder="https://example.com/mcp"
        />
        <LabelInput
          label="Bearer 令牌（可选）"
          secret
          autoComplete="off"
          value={token}
          onValue={setToken}
        />
        <p className={muted}>
          仅连接可信服务。令牌保存在服务端，所有用户均可调用。公网需 HTTPS，内网需预先许可。stdio
          由服务器配置。
        </p>
        <div className="flex flex-wrap justify-end gap-2">
          <button
            type="button"
            disabled={!ready}
            className={ghostButton}
            onClick={() => void act("test")}
          >
            测试连接
          </button>
          <button
            type="button"
            disabled={!ready}
            className={primaryButton}
            onClick={() => void act("save")}
          >
            {busy ? "处理中…" : "连接并保存"}
          </button>
        </div>
      </fieldset>
      {error && (
        <p role="alert" className={danger}>
          {error}
        </p>
      )}
      {result && (
        <p role="status" className="text-sm wrap-anywhere">
          {result}
        </p>
      )}
    </div>
  );
}
