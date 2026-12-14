import { useState } from "react";
import { Download } from "lucide-react";
import { describeError, request, sendJson } from "../api.ts";
import { ghostButton, primaryButton } from "./ModelSettings.tsx";
import { LabelInput } from "./bencho/LabelInput.tsx";
type Reload = { reload: () => void };
const muted = "text-[13px] leading-5 text-muted";
const danger = "rounded-xl bg-danger-soft px-3 py-2 text-sm wrap-anywhere text-danger";
export function SkillInstaller({ reload }: Reload) {
  const [via, setVia] = useState("");
  const [link, setLink] = useState("");
  const [source, setSource] = useState("");
  const [error, fail] = useState("");
  const [busy, lock] = useState(false);
  async function run(install: boolean) {
    lock(true);
    fail("");
    try {
      if (install) {
        await request("/skills", sendJson("POST", { source }));
        reload();
      } else {
        const preview = await request<{ source: string; via: string }>(
          "/skills/preview",
          sendJson("POST", { url: link.trim() }),
        );
        setSource(preview.source);
        setVia(preview.via);
      }
    } catch (e) {
      fail(describeError(e));
    } finally {
      lock(false);
    }
  }
  return (
    <div className="space-y-4">
      <h4 className="text-lg font-semibold">安装技能</h4>{" "}
      <fieldset disabled={busy} className="min-w-0 space-y-3 rounded-2xl border border-line p-4">
        <p className={muted}>
          粘贴公开 GitHub 技能目录或 SKILL.md 链接，也可直接粘贴文件全文。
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
            label="GitHub 链接"
            value={link}
            onValue={(v) => {
              setVia("");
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
            读取
          </button>
        </div>
        {via && (
          <p className={muted} role="status">
            已从 {via} 读取，请核对正文。
          </p>
        )}
        <textarea
          aria-label="SKILL.md 全文"
          value={source}
          onChange={(e) => {
            setVia("");
            setSource(e.target.value);
          }}
          className="block h-44 w-full rounded-xl border border-line bg-sidebar p-3 font-mono text-sm"
          placeholder={"---\nname: my-skill\ndescription: 技能用途\n---\n具体执行步骤"}
        />
        <p className={muted}>
          请核对来源、许可与正文。仅安装指令，不运行脚本或下载附属资源。启用后可读取本对话附件并生成文件。安装结果对本工作台所有人可见。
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
          确认安装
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
          仅连接可信服务。令牌保存在服务端，工作台所有使用者均可调用。公网需
          HTTPS，内网需预先许可。stdio 由服务器配置。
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
