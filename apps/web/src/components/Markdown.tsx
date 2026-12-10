import { Check, Copy } from "lucide-react";
import { memo, useEffect, useRef, useState, type ReactNode } from "react";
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
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    if (!(await copyText(textContent(children).replace(/\n$/, "")))) return;
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 2000);
  };
  return (
    <div className="code-card overflow-hidden rounded-xl bg-code text-code-fg">
      <div className="flex h-10 items-center justify-between bg-code-head pr-1.5 pl-4">
        <span className="font-mono text-xs tracking-wide text-[#c4c7c5]">
          {LANGUAGE_NAMES[language] ?? (language || "代码")}
        </span>
        <button
          type="button"
          onClick={() => void copy()}
          aria-live="polite"
          className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full px-3 text-xs text-[#c4c7c5] transition-colors duration-150 hover:bg-white/10 hover:text-white active:scale-95"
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
                "absolute inset-0 size-3.5 text-[#81c995] transition-all duration-200",
                copied ? "scale-100 opacity-100" : "scale-50 opacity-0",
              )}
            />
          </span>
          {copied ? "已复制" : "复制代码"}
        </button>
      </div>
      <pre className="code-scroll overflow-x-auto px-4 py-3.5 font-mono text-[13.5px] leading-6">
        {children}
      </pre>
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
}: {
  text: string;
  streaming?: boolean;
}) {
  return (
    <div className={cx("md", streaming && "md-streaming")}>
      <ReactMarkdown
        remarkPlugins={plugins}
        rehypePlugins={rehype as never}
        components={components}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
});
