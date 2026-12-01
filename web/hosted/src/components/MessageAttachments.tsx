import { useState } from "react";
import type { FileRef, PendingAttachment } from "../api/types";
import { hashBucket } from "../lib/avatar";

export type AttachmentLike = FileRef | PendingAttachment;

type MessageAttachmentsProps = {
  attachments: AttachmentLike[];
  seed: string;
  isSelf?: boolean;
  isSending?: boolean;
  onOpenImage?: (
    images: AttachmentLike[],
    index: number,
    trigger: HTMLButtonElement | null,
  ) => void;
};

const SINGLE_MAX_W = 240;
const SINGLE_MAX_H = 320;
const SINGLE_MIN_EDGE = 96;

function computeSingleDisplayWidth(width: number, height: number): number {
  const safeW = width > 0 ? width : 240;
  const safeH = height > 0 ? height : 180;
  const ratio = safeW / safeH;

  let displayW = Math.min(SINGLE_MAX_W, safeW);
  let displayH = displayW / ratio;
  if (displayH > SINGLE_MAX_H) {
    displayH = SINGLE_MAX_H;
    displayW = displayH * ratio;
  }

  // Keep tiny images easily clickable while strictly preserving aspect ratio
  if (displayW < SINGLE_MIN_EDGE && displayH < SINGLE_MIN_EDGE) {
    const upScale = Math.min(140 / safeW, 140 / safeH, SINGLE_MAX_W / safeW, SINGLE_MAX_H / safeH);
    displayW = safeW * upScale;
  }

  return Math.max(48, Math.min(SINGLE_MAX_W, Math.round(displayW)));
}

function getPreviewUrl(att: AttachmentLike): string | undefined {
  return "previewUrl" in att ? att.previewUrl : undefined;
}

type PhotoImageProps = {
  attachment: AttachmentLike;
  alt: string;
  className: string;
};

function PhotoImage({ attachment, alt, className }: PhotoImageProps) {
  const previewUrl = getPreviewUrl(attachment);
  const [useServerFallback, setUseServerFallback] = useState(false);
  const [failed, setFailed] = useState(false);

  const src = !useServerFallback && previewUrl ? previewUrl : attachment.url;

  if (failed) {
    return (
      <span className="photo-fallback" role="img" aria-label="图片加载失败">
        图片加载失败
      </span>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      width={attachment.width > 0 ? attachment.width : undefined}
      height={attachment.height > 0 ? attachment.height : undefined}
      loading="lazy"
      decoding="async"
      className={className}
      onError={() => {
        if (!useServerFallback && previewUrl && previewUrl !== attachment.url) {
          setUseServerFallback(true);
        } else {
          setFailed(true);
        }
      }}
    />
  );
}

function CornerTapes() {
  return (
    <>
      <span className="photo-corner photo-corner--tl" aria-hidden="true" />
      <span className="photo-corner photo-corner--tr" aria-hidden="true" />
      <span className="photo-corner photo-corner--bl" aria-hidden="true" />
      <span className="photo-corner photo-corner--br" aria-hidden="true" />
    </>
  );
}

export function MessageAttachments({
  attachments,
  seed,
  isSelf = false,
  isSending = false,
  onOpenImage,
}: MessageAttachmentsProps) {
  if (attachments.length === 0) return null;

  const tiltVariant = hashBucket(seed, 3);
  const sheetBase = `photo-sheet photo-sheet--t${tiltVariant}${isSelf ? " photo-sheet--self" : ""}${isSending ? " is-sending" : ""}`;

  if (attachments.length === 1) {
    const att = attachments[0]!;
    const safeW = att.width > 0 ? att.width : 240;
    const safeH = att.height > 0 ? att.height : 180;
    const displayWidth = computeSingleDisplayWidth(safeW, safeH);

    return (
      <div className={`${sheetBase} photo-sheet--single`}>
        <CornerTapes />
        <button
          type="button"
          className="photo-single-btn"
          style={{ width: `${displayWidth}px` }}
          aria-label="查看大图"
          onClick={(e) => onOpenImage?.(attachments, 0, e.currentTarget)}
        >
          <span
            className="photo-viewport"
            style={{ aspectRatio: `${safeW} / ${safeH}` }}
          >
            <PhotoImage attachment={att} alt="聊天图片" className="photo-img photo-img--single" />
          </span>
        </button>
      </div>
    );
  }

  const isTwo = attachments.length === 2;

  return (
    <div className={`${sheetBase} photo-sheet--grid${isTwo ? " photo-sheet--two" : ""}`}>
      <CornerTapes />
      <div
        className={`photo-grid${isTwo ? " photo-grid--two" : ""}`}
        role="group"
        aria-label={`共 ${attachments.length} 张图片`}
      >
        {attachments.map((att, idx) => (
          <button
            key={`${att.id}-${idx}`}
            type="button"
            className="photo-tile"
            aria-label={`查看第 ${idx + 1} 张图片，共 ${attachments.length} 张`}
            onClick={(e) => onOpenImage?.(attachments, idx, e.currentTarget)}
          >
            <PhotoImage
              attachment={att}
              alt={`聊天图片 ${idx + 1}`}
              className="photo-img photo-img--tile"
            />
          </button>
        ))}
      </div>
    </div>
  );
}
