import {
  Check,
  Copy,
  CodeXml,
  PanelRightOpen,
  ChevronDown,
  AppWindow,
  FileText,
  Shapes,
  Workflow,
  Component,
} from "lucide-react";
import { OpenPreview, RegisterArtifact, kinds, WorkEdits } from "./preview.ts";
import {
  useContext,
  useSyncExternalStore,
  createContext,
  useId,
  memo,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import remarkGfm from "remark-gfm";
import {
  displayMarkdown,
  openFence,
  workTitle,
  type FragmentState,
} from "../lib/stream-markdown.ts";
import { copyText, cx, toast } from "../ui.tsx";

const LANGUAGE_NAMES: Record<string, string> = {
  js: "JavaScript",
  javascript: "JavaScript",
  jsx: "React · JSX",
  react: "React",
  mermaid: "Mermaid",
  svg: "SVG",
  ts: "TypeScript",
  typescript: "TypeScript",
  tsx: "React · TSX",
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

const BlockContext = createContext<{ text: string; origin?: string; state?: FragmentState }>({
  text: "",
});

function CodeBlock({
  language,
  children,
  start,
  end,
}: {
  language: string;
  children: ReactNode;
  start?: number;
  end?: number;
}) {
  const { text, origin, state } = useContext(BlockContext);
  const pending = state && openFence(text.slice(start, end)) ? state : undefined;
  const open = useContext(OpenPreview);
  const [expanded, setExpanded] = useState(false);
  const raw = textContent(children).replace(/\n$/, "");
  const ext = language === "markdown" ? "md" : language.replace(/[^a-z0-9]/gi, "") || "txt";
  const kind = Object.hasOwn(kinds, ext) ? kinds[ext] : undefined;
  const artifact = !!kind && !!open;
  const fallback = useId();
  const inlineId = origin && start !== undefined ? origin + ":" + start + ":" + ext : fallback;
  const register = useContext(RegisterArtifact);
  const edits = useContext(WorkEdits);
  const changed = useSyncExternalStore(edits.subscribe, () => edits.has(inlineId));
  const name = "预览." + ext;
  const title = artifact ? workTitle(ext, raw) : undefined;
  const canOpen = !!open && !pending && !!raw.trim();
  const Icon =
    ext === "html"
      ? AppWindow
      : ext === "md"
        ? FileText
        : ext === "svg"
          ? Shapes
          : ext === "mermaid" || ext === "mmd"
            ? Workflow
            : Component;
  useEffect(() => {
    if (artifact && register && canOpen) return register({ inlineId, name, text: raw, title });
  }, [register, artifact, canOpen, inlineId, name, raw, title]);
  const lines = raw.split("\n").length;
  const folded = (artifact || lines > 12) && !expanded;
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    if (!(await copyText(raw))) {
      toast("error", "复制失败，请展开代码后手动复制");
      return;
    }
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 2000);
  };
  return (
    <div className="code-card bg-code text-code-fg" data-artifact={artifact}>
      <div className="code-toolbar">
        {artifact ? (
          <>
            <span className="work-icon" aria-hidden="true">
              <Icon size={19} strokeWidth={1.7} />
            </span>
            <div className="work-name">
              <span title={title ?? kind}>{title ?? kind}</span>
              <small title={changed ? "预览包含本地修改，展开和复制使用原始代码" : undefined}>
                {pending
                  ? pending === "streaming"
                    ? "正在生成 · "
                    : "代码未写完 · "
                  : title && kind + " · "}
                {changed ? "本地修改" : lines + " 行"}
              </small>
            </div>
            <button
              type="button"
              className="code-expand code-toggle"
              aria-expanded={expanded}
              aria-label={expanded ? "收起代码" : "展开代码"}
              title={expanded ? "收起代码" : changed ? "展开原始代码" : "展开代码"}
              onClick={() => setExpanded((value) => !value)}
            >
              <CodeXml size={16} />
            </button>
          </>
        ) : (
          <>
            <CodeXml size={16} className="shrink-0 text-[var(--studio-accent)]" />
            <span className="mr-auto truncate font-mono text-xs font-medium">
              {LANGUAGE_NAMES[language] ?? (language || "代码")}
            </span>
            {pending && (
              <span className="text-xs shrink-0 text-muted">
                {pending === "streaming" ? "生成中" : "未写完"}
              </span>
            )}
          </>
        )}
        <button
          type="button"
          title={copied ? "已复制" : changed ? "复制原始代码" : "复制代码"}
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
          <span className="sr-only">
            {copied ? "已复制" : changed ? "复制原始代码" : "复制代码"}
          </span>
        </button>
        {canOpen && (
          <button
            type="button"
            className="code-preview"
            onClick={() => open({ inlineId, name, text: raw, title })}
          >
            <PanelRightOpen size={14} /> 预览
          </button>
        )}
      </div>
      {!(artifact && folded) && (
        <div key={folded ? "folded" : "full"} className="code-scroll" data-folded={folded}>
          <span aria-hidden="true" className="code-lines">
            {Array.from({ length: folded ? 12 : lines }, (_, i) => i + 1).join("\n")}
          </span>
          <pre>{children}</pre>
        </div>
      )}
      {!artifact && lines > 12 && (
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
  pre({ children, node }) {
    const code = Array.isArray(children) ? children[0] : children;
    const className =
      code && typeof code === "object" && "props" in code
        ? ((code.props as { className?: string }).className ?? "")
        : "";
    const language = /language-([\w+-]+)/.exec(className)?.[1]?.toLowerCase() ?? "";
    return (
      <CodeBlock
        language={language}
        start={node?.position?.start.offset}
        end={node?.position?.end.offset}
      >
        {code}
      </CodeBlock>
    );
  },
  table({ children }) {
    return (
      <div className="md-table">
        <table>{children}</table>
      </div>
    );
  },
  img({ src, alt, title }) {
    // Incomplete image placeholders have no usable URL after Markdown sanitization.
    return src ? (
      <img src={src} alt={alt ?? ""} title={title} />
    ) : (
      <span className="text-muted">{alt}</span>
    );
  },
  a({ children, href }) {
    if (!href) return <>{children}</>;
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
  interrupted,
  origin,
  answer,
  image,
}: {
  image?: (src: string) => { ref: string; url?: string };
  text: string;
  streaming?: boolean;
  interrupted?: boolean;
  origin?: string;
  answer?: boolean;
}) {
  const state = streaming ? "streaming" : interrupted ? "interrupted" : undefined;
  const shown = displayMarkdown(text, state);
  return (
    <BlockContext.Provider value={{ text: shown, state, origin }}>
      <div
        data-chat-text={answer ? "answer" : undefined}
        className={cx("md", streaming && "md-streaming")}
      >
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
                      <span className="text-muted">
                        〔{alt || resolved.ref || "图片"} · 未关联〕
                      </span>
                    );
                  },
                }
              : components
          }
        >
          {shown}
        </ReactMarkdown>
      </div>
    </BlockContext.Provider>
  );
});
