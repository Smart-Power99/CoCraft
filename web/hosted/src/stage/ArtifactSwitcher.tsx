import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import type { ArtifactSummary } from "../api/artifacts";
import type { Role } from "../api/types";
import { MAX_TITLE_LENGTH } from "./blocks";
import { errorMessage } from "./useArtifact";
import "./stage.css";

type ArtifactSwitcherProps = {
  roomName: string;
  artifacts: ArtifactSummary[];
  current: ArtifactSummary | null;
  role: Role;
  compact?: boolean;
  onSelect: (artifactId: string) => void;
  onCreate: (title: string) => Promise<ArtifactSummary>;
  onRename: (artifactId: string, title: string) => Promise<ArtifactSummary>;
};

export function ArtifactSwitcher({
  roomName,
  artifacts,
  current,
  role,
  compact = false,
  onSelect,
  onCreate,
  onRename,
}: ArtifactSwitcherProps) {
  const menuId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"list" | "create" | "rename">("list");
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canEdit = role !== "viewer";

  useEffect(() => {
    if (!open) return;
    const onOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) {
        setOpen(false);
        setMode("list");
        setError(null);
      }
    };
    document.addEventListener("pointerdown", onOutside);
    return () => document.removeEventListener("pointerdown", onOutside);
  }, [open]);

  function closeMenu(refocus = false) {
    setOpen(false);
    setMode("list");
    setError(null);
    if (refocus) triggerRef.current?.focus();
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const trimmed = title.trim();
    if (!trimmed) {
      setError("标题不能为空。");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (mode === "create") {
        await onCreate(trimmed);
      } else if (mode === "rename" && current) {
        await onRename(current.id, trimmed);
      }
      setTitle("");
      closeMenu(true);
    } catch (err) {
      setError(errorMessage(err, mode === "create" ? "新建作品失败，请重试。" : "修改标题失败，请重试。"));
    } finally {
      setBusy(false);
    }
  }

  const label = current ? current.title : compact ? roomName : "还没有作品";

  return (
    <div
      ref={rootRef}
      className={`cs-switcher${compact ? " cs-switcher--compact" : ""}`}
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) {
          event.stopPropagation();
          closeMenu(true);
        }
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        className="cs-switcher-trigger"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={current ? `切换作品，当前：${current.title}` : "选择或新建作品"}
        onClick={() => {
          setOpen((prev) => !prev);
          setMode("list");
          setError(null);
        }}
      >
        <span className="cs-switcher-title">{label}</span>
        <span className="cs-switcher-caret" aria-hidden="true">
          ▾
        </span>
        {current && !compact && (
          <span className="cs-switcher-version">主线 v{current.head.n}</span>
        )}
      </button>

      {open && (
        <div id={menuId} className="cs-popover cs-switcher-menu" role="dialog" aria-label="作品列表">
          {compact && (
            <p className="cs-switcher-room">
              {roomName}
              {current ? ` · 主线 v${current.head.n}` : ""}
            </p>
          )}

          {mode === "list" ? (
            <>
              {artifacts.length > 0 ? (
                <ul className="cs-switcher-list">
                  {artifacts.map((item) => {
                    const selected = item.id === current?.id;
                    return (
                      <li key={item.id}>
                        <button
                          type="button"
                          className={`cs-switcher-item${selected ? " is-active" : ""}`}
                          aria-pressed={selected}
                          onClick={() => {
                            onSelect(item.id);
                            closeMenu(true);
                          }}
                        >
                          <span className="cs-switcher-item__name">{item.title}</span>
                          <span className="cs-switcher-item__meta">v{item.head.n}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="cs-caption cs-switcher-empty">还没有作品</p>
              )}

              {canEdit && (
                <div className="cs-switcher-footer">
                  {current && (
                    <button
                      type="button"
                      className="cs-button cs-quiet cs-switcher-action"
                      onClick={() => {
                        setTitle(current.title);
                        setMode("rename");
                        setError(null);
                      }}
                    >
                      改当前作品名
                    </button>
                  )}
                  <button
                    type="button"
                    className="cs-button cs-quiet cs-switcher-action cs-switcher-create"
                    onClick={() => {
                      setTitle("");
                      setMode("create");
                      setError(null);
                    }}
                  >
                    ＋ 新建作品
                  </button>
                </div>
              )}
            </>
          ) : (
            <form className="cs-switcher-form" onSubmit={(event) => void handleSubmit(event)}>
              <label className="cs-field-label">
                {mode === "create" ? "新建空白作品" : "修改作品标题"}
                <input
                  type="text"
                  className="cs-text-input"
                  placeholder="输入作品标题…"
                  maxLength={MAX_TITLE_LENGTH}
                  autoFocus
                  disabled={busy}
                  value={title}
                  onChange={(event) => {
                    setTitle(event.target.value);
                    setError(null);
                  }}
                />
              </label>
              {error && (
                <p role="alert" className="cs-error">
                  {error}
                </p>
              )}
              <div className="cs-actions">
                <button
                  type="submit"
                  className="cs-button cs-primary"
                  disabled={busy || !title.trim()}
                >
                  {busy ? "保存中…" : mode === "create" ? "创建" : "保存"}
                </button>
                <button
                  type="button"
                  className="cs-button cs-quiet"
                  disabled={busy}
                  onClick={() => {
                    setMode("list");
                    setError(null);
                  }}
                >
                  返回
                </button>
              </div>
            </form>
          )}
        </div>
      )}
    </div>
  );
}
