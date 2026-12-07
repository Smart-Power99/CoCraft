import { useEffect, useRef, useState, type TouchEvent } from "react";
import { createPortal } from "react-dom";
import { downloadBlob } from "../lib/download";
import { isWeChatBrowser } from "../lib/image";
import type { AttachmentLike } from "./MessageAttachments";

type ImageLightboxProps = {
  images: AttachmentLike[];
  index: number;
  onChangeIndex: (nextIndex: number) => void;
  onClose: () => void;
};

function getPreviewUrl(att: AttachmentLike): string | undefined {
  return "previewUrl" in att ? att.previewUrl : undefined;
}

function DownloadImage({ file }: { file: AttachmentLike }) {
  const request = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => () => request.current?.abort(), []);

  async function download() {
    const controller = new AbortController();
    request.current = controller;
    setError("");
    setBusy(true);
    try {
      const response = await fetch(`/api/files/${encodeURIComponent(file.id)}`, {
        signal: controller.signal, cache: "no-store", redirect: "error",
      });
      if (!response.ok || response.headers.get("content-type") !== file.mediaType) {
        throw new Error([401, 403].includes(response.status) ? "当前账号无权下载这张图片。" : "图片下载失败，请重试。");
      }
      const blob = await response.blob();
      if (!controller.signal.aborted) downloadBlob(blob, `CoCraft-${file.id}.${file.mediaType.slice(6)}`);
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof TypeError ? "图片下载失败，请检查网络后重试。" : cause instanceof Error ? cause.message : "图片下载失败，请重试。");
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return <>
    <button type="button" className="lightbox-download" disabled={busy} onClick={() => void download()}>{busy ? "下载中…" : "下载图片"}</button>
    {error && <span role="alert">{error}</span>}
  </>;
}

export function ImageLightbox({
  images,
  index,
  onChangeIndex,
  onClose,
}: ImageLightboxProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const [fallbackKey, setFallbackKey] = useState<string | null>(null);
  const [failedKey, setFailedKey] = useState<string | null>(null);

  const safeIndex = Math.max(0, Math.min(index, images.length - 1));
  const current = images[safeIndex];
  const hasMultiple = images.length > 1;
  const hasPrev = hasMultiple && safeIndex > 0;
  const hasNext = hasMultiple && safeIndex < images.length - 1;
  const isWeChat = isWeChatBrowser();

  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeBtnRef.current?.focus();

    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === "ArrowLeft") {
        if (hasPrev) {
          e.preventDefault();
          onChangeIndex(safeIndex - 1);
        }
        return;
      }
      if (e.key === "ArrowRight") {
        if (hasNext) {
          e.preventDefault();
          onChangeIndex(safeIndex + 1);
        }
        return;
      }
      if (e.key === "Home" && hasMultiple && safeIndex !== 0) {
        e.preventDefault();
        onChangeIndex(0);
        return;
      }
      if (e.key === "End" && hasMultiple && safeIndex !== images.length - 1) {
        e.preventDefault();
        onChangeIndex(images.length - 1);
        return;
      }
      if (e.key === "Tab" && dialogRef.current) {
        const focusable = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), [tabindex]:not([tabindex="-1"])',
          ),
        );
        if (focusable.length === 0) return;
        const first = focusable[0]!;
        const last = focusable[focusable.length - 1]!;
        if (e.shiftKey) {
          if (document.activeElement === first || !dialogRef.current.contains(document.activeElement)) {
            e.preventDefault();
            last.focus();
          }
        } else if (
          document.activeElement === last ||
          !dialogRef.current.contains(document.activeElement)
        ) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [hasMultiple, hasNext, hasPrev, images.length, onChangeIndex, onClose, safeIndex]);

  if (!current) return null;

  const itemKey = `${current.id}:${safeIndex}`;
  const previewUrl = getPreviewUrl(current);
  const src = fallbackKey !== itemKey && previewUrl ? previewUrl : current.url;
  const isFailed = failedKey === itemKey;

  const handleTouchStart = (e: TouchEvent<HTMLDivElement>) => {
    if (!hasMultiple || e.touches.length !== 1) return;
    const touch = e.touches[0]!;
    touchStartRef.current = { x: touch.clientX, y: touch.clientY };
  };

  const handleTouchEnd = (e: TouchEvent<HTMLDivElement>) => {
    const start = touchStartRef.current;
    touchStartRef.current = null;
    if (!start || !hasMultiple || e.changedTouches.length !== 1) return;
    const touch = e.changedTouches[0]!;
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    if (Math.abs(dx) < 48 || Math.abs(dx) < Math.abs(dy) * 1.2) return;
    if (dx < 0 && hasNext) {
      onChangeIndex(safeIndex + 1);
    } else if (dx > 0 && hasPrev) {
      onChangeIndex(safeIndex - 1);
    }
  };

  return createPortal(
    <div
      ref={dialogRef}
      className="lightbox-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="查看大图"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className="lightbox-top"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        {hasMultiple ? (
          <span className="lightbox-counter" aria-live="polite">
            {safeIndex + 1} / {images.length}
          </span>
        ) : (
          <span />
        )}
        <button
          ref={closeBtnRef}
          type="button"
          className="lightbox-close"
          aria-label="关闭大图"
          onClick={onClose}
        >
          ×
        </button>
      </div>

      <div
        className="lightbox-stage"
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        {hasMultiple ? (
          <button
            type="button"
            className="lightbox-nav lightbox-nav--prev"
            aria-label="上一张"
            disabled={!hasPrev}
            onClick={() => hasPrev && onChangeIndex(safeIndex - 1)}
          >
            ‹
          </button>
        ) : null}

        {isFailed ? (
          <div className="lightbox-error" role="status">
            图片加载失败
          </div>
        ) : (
          <img
            key={itemKey}
            src={src}
            alt={`大图预览（第 ${safeIndex + 1} 张，共 ${images.length} 张）`}
            decoding="async"
            className="lightbox-img"
            onError={() => {
              if (fallbackKey !== itemKey && previewUrl && previewUrl !== current.url) {
                setFallbackKey(itemKey);
              } else {
                setFailedKey(itemKey);
              }
            }}
          />
        )}

        {hasMultiple ? (
          <button
            type="button"
            className="lightbox-nav lightbox-nav--next"
            aria-label="下一张"
            disabled={!hasNext}
            onClick={() => hasNext && onChangeIndex(safeIndex + 1)}
          >
            ›
          </button>
        ) : null}
      </div>

      <div
        className="lightbox-foot"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        {isWeChat ? <span className="lightbox-wechat-hint">长按图片保存</span> :
          current.url === `/api/files/${current.id}` && <DownloadImage key={current.id} file={current} />}
      </div>
    </div>,
    document.body,
  );
}
