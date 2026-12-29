import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, ImageOff, Sheet, ZoomIn, ZoomOut } from "lucide-react";
import type { SessionFilePreview } from "@cocraft/protocol";
import { describeError, request } from "../api.ts";
import { Markdown } from "../components/Markdown.tsx";
import { Icon } from "./glass.tsx";

export function RoomImage({
  src,
  alt,
  preview = false,
}: {
  src: string;
  alt: string;
  preview?: boolean;
}) {
  const [state, set] = useState<"loading" | "ready" | "error">("loading");
  const [size, dimensions] = useState("");
  const [original, zoom] = useState(false);
  const viewport = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = viewport.current;
    if (box && original) {
      box.scrollLeft = (box.scrollWidth - box.clientWidth) / 2;
      box.scrollTop = (box.scrollHeight - box.clientHeight) / 2;
    }
  }, [original]);
  if (state === "error")
    return (
      <span className="rfNotice" role="alert">
        <ImageOff />
        图片加载失败
      </span>
    );
  const image = (
    <img
      draggable={false}
      src={src}
      alt={alt}
      hidden={state !== "ready"}
      onLoad={({ currentTarget: img }) => {
        if (preview) dimensions(img.naturalWidth + " × " + img.naturalHeight);
        set("ready");
      }}
      onError={() => set("error")}
    />
  );
  const loading = state === "loading" && (
    <span className="rfNotice" role="status">
      正在读取图片…
    </span>
  );
  if (!preview)
    return (
      <>
        {loading}
        {image}
      </>
    );
  return (
    <>
      <div ref={viewport} className="rfPhoto" data-original={original || undefined}>
        {loading}
        {image}
      </div>
      {size && (
        <div className="rfPagination rfZoom">
          <span>{size} px</span>
          <button type="button" onClick={() => zoom(!original)}>
            {original ? <ZoomOut size={15} /> : <ZoomIn size={15} />}
            {original ? "适应窗口" : "查看原图"}
          </button>
        </div>
      )}
    </>
  );
}

function SheetView({ sheet }: { sheet: Extract<SessionFilePreview, { kind: "sheet" }> }) {
  return (
    <div className="rfSheet">
      <strong>
        <Sheet />
        {sheet.title}
      </strong>
      {sheet.rows[0]?.length ? (
        <div className="rfCells">
          <table className="sheet-grid" aria-label={sheet.title}>
            <thead>
              <tr>
                <th />
                {sheet.rows[0].map((_, i) => (
                  <th scope="col" key={i}>
                    {String.fromCharCode(65 + i)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {sheet.rows.map((r, j) => (
                <tr key={j}>
                  <th scope="row">{j + 1}</th>
                  {r.map((v, k) => (
                    <td key={k}>{v}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="rfNotice">这张工作表为空</p>
      )}
    </div>
  );
}

export function FileView({
  url,
  thumbnail = false,
  format,
}: {
  url: string;
  thumbnail?: boolean;
  format: string;
}) {
  const [page, go] = useState(1);
  const [data, set] = useState<SessionFilePreview>();
  const [error, fail] = useState("");
  const [attempt, retry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    fail("");
    request<SessionFilePreview>(url + "?page=" + page, { signal: controller.signal })
      .then((v) => {
        if (!controller.signal.aborted) set(v);
      })
      .catch((e) => {
        if (!controller.signal.aborted) fail(describeError(e));
      });
    return () => controller.abort();
  }, [url, page, attempt]);
  const p = data?.page === page ? data : undefined;
  const pages = data?.pages ?? 1;
  return (
    <>
      <div className="rfPage" key={page}>
        {!p ? (
          error ? (
            <p className="rfNotice" role="alert">
              {error}
              {!thumbnail && <button onClick={() => retry(attempt + 1)}>重试</button>}
            </p>
          ) : (
            <p className="rfNotice" role="status">
              正在读取预览…
            </p>
          )
        ) : p.kind === "page" ? (
          <RoomImage src={p.src} alt={"PDF 第 " + page + " 页"} />
        ) : p.kind === "sheet" ? (
          <SheetView sheet={p} />
        ) : !p.text.trim() ? (
          <p className="rfNotice">此页没有可显示的文字</p>
        ) : format === "markdown" ? (
          <Markdown text={thumbnail ? p.text.slice(0, 2400) : p.text} image={(ref) => ({ ref })} />
        ) : (
          <pre>{thumbnail ? p.text.slice(0, 1800) : p.text}</pre>
        )}
        {!thumbnail && p && "truncated" in p && p.truncated && (
          <p className="rfLimited">仅显示部分内容，下载可查看全文。</p>
        )}
      </div>
      {pages > 1 &&
        (thumbnail ? (
          <span className="rfPages">
            {pages} {format === "sheet" ? "张工作表" : "页"}
          </span>
        ) : (
          <div className="rfPagination">
            <Icon label="上一页" disabled={page === 1} act={() => go(page - 1)}>
              <ChevronLeft />
            </Icon>
            {page} / {pages}
            <Icon label="下一页" disabled={page === pages} act={() => go(page + 1)}>
              <ChevronRight />
            </Icon>
          </div>
        ))}
    </>
  );
}
