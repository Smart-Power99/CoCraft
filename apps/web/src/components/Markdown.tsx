import { Check, Copy, CodeXml, PanelRightOpen, ChevronDown } from "lucide-react";
import { OpenPreview } from "./preview.ts";
import { useContext, memo, useEffect, useRef, useState, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import remarkGfm from "remark-gfm";
import { copyText, cx } from "../ui.tsx";

const LANGUAGE_NAMES: Record<string, string> = {
  js: "JavaScript",
  javascript: "JavaScript",
  jsx: "JSX",
  ts: "TypeScript",
  typescript: "TypeScript",
  tsx: "TSX",
  py: "Python",
  python: "Python",
  sh: "Shell",
  bash: "Bash",
  shell: "Shell",
  zsh: "Zsh",
  json: "JSON",
  html: "HTML",
  xml: "XML",
  css: "CSS",
  sql: "SQL",
  go: "Go",
  rust: "Rust",
  java: "Java",
  yaml: "YAML",
  yml: "YAML",
  md: "Markdown",
  markdown: "Markdown",
  diff: "Diff",
};

function textContent(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textContent).join("");
  if (node && typeof node === "object" && "props" in node) {
    return textContent((node.props as { children?: ReactNode }).children);
  }
  return "";
}

export function CodeBlock({ language, children }: { language: string; children: ReactNode }) {
  const open = useContext(OpenPreview);
  const [expanded, setExpanded] = useState(false);
  const raw = textContent(children).replace(/\n$/, "");
  const lines = raw.split("\n").length;
  const folded = lines > 12 && !expanded;
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    if (!(await copyText(raw))) return;
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 2000);
  };
  return (
    <div className="code-card bg-code text-code-fg">
      <div className="code-toolbar">
        <CodeXml size={16} className="shrink-0 text-[var(--studio-accent)]" />
        <span className="mr-auto truncate font-mono text-xs font-medium">
          {LANGUAGE_NAMES[language] ?? (language || "代码")}
        </span>
        {open && (
          <button
            className="code-preview"
            onClick={() =>
              open({
                name:
                  "预览." +
                  (language === "markdown" ? "md" : language.replace(/[^a-z0-9]/gi, "") || "txt"),
                text: raw,
              })
            }
          >
            <PanelRightOpen size={14} /> 预览
          </button>
        )}
        <button
          type="button"
          title={copied ? "已复制" : "复制代码"}
          onClick={() => void copy()}
          aria-live="polite"
          className="code-copy"
        >
          <span className="relative size-3.5">
            <Copy
              aria-hidden="true"
              className={cx(
                "absolute inset-0 size-3.5 transition-all duration-200",
                copied ? "scale-50 opacity-0" : "scale-100 opacity-100",
              )}
            />
            <Check
              aria-hidden="true"
              className={cx(
                "absolute inset-0 size-3.5 text-[var(--studio-accent)] transition-all duration-200",
                copied ? "scale-100 opacity-100" : "scale-50 opacity-0",
              )}
            />
          </span>
          <span className="sr-only">{copied ? "已复制" : "复制代码"}</span>
        </button>
      </div>
      <div key={folded ? "folded" : "full"} className="code-scroll" data-folded={folded}>
        <span aria-hidden="true" className="code-lines">
          {Array.from({ length: folded ? 12 : lines }, (_, i) => i + 1).join("\n")}
        </span>
        <pre>{children}</pre>
      </div>
      {lines > 12 && (
        <button
          className="code-expand"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          <ChevronDown size={14} className={expanded ? "rotate-180" : ""} />
          {expanded ? "收起代码" : "展开代码"}
          <span>{lines} 行</span>
        </button>
      )}
    </div>
  );
}

const components: Components = {
  pre({ children }) {
    const code = Array.isArray(children) ? children[0] : children;
    const className =
      code && typeof code === "object" && "props" in code
        ? ((code.props as { className?: string }).className ?? "")
        : "";
    const language = /language-([\w+-]+)/.exec(className)?.[1]?.toLowerCase() ?? "";
    return <CodeBlock language={language}>{code}</CodeBlock>;
  },
  table({ children }) {
    return (
      <div className="md-table">
        <table>{children}</table>
      </div>
    );
  },
  a({ children, href }) {
    const label = textContent(children);
    const bare = typeof href === "string" && /^https?:\/\//i.test(label) && URL.parse(href);
    if (bare && bare.href === URL.parse(label)?.href && !bare.username && !bare.password) {
      return (
        <a
          href={href}
          title={href}
          target="_blank"
          rel="noreferrer noopener"
          className="inline-flex max-w-full items-center rounded-full bg-chip px-2 py-0.5 align-middle text-xs !text-muted !no-underline hover:!text-fg"
        >
          <span className="truncate">{bare.hostname.replace(/^www\./, "")}</span>
        </a>
      );
    }
    return (
      <a href={href} target="_blank" rel="noreferrer noopener">
        {children}
      </a>
    );
  },
};

const plugins = [remarkGfm];
const rehype = [[rehypeHighlight, { detect: false, ignoreMissing: true }]] as const;

export const Markdown = memo(function Markdown({
  text,
  streaming,
  image,
}: {
  image?: (src: string) => { ref: string; url?: string };
  text: string;
  streaming?: boolean;
}) {
  return (
    <div className={cx("md", streaming && "md-streaming")}>
      <ReactMarkdown
        remarkPlugins={plugins}
        rehypePlugins={rehype as never}
        components={
          image
            ? {
                ...components,
                img({ src, alt }) {
                  const resolved = image(typeof src === "string" ? src : "");
                  return resolved.url ? (
                    <a href={resolved.url} download={resolved.ref}>
                      <img
                        data-asset={resolved.ref}
                        className="my-4 max-w-full rounded-lg"
                        alt={alt ?? ""}
                        src={resolved.url}
                      />
                    </a>
                  ) : (
                    <span className="text-muted">〔{alt || resolved.ref || "图片"} · 未关联〕</span>
                  );
                },
              }
            : components
        }
      >
        {text}
      </ReactMarkdown>
    </div>
  );
});
