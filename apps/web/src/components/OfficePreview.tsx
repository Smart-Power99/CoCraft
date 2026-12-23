import { lazy, Suspense, useEffect, useState } from "react";
import { DocumentContent } from "./MessageAttachments.tsx";
const Word = lazy(() => import("./WordPreview.tsx"));
const Sheet = lazy(() => import("./SheetPreview.tsx"));

export function OfficePreview({ url, kind }: { url: string; kind: "docx" | "xlsx" }) {
  const [bytes, setBytes] = useState<ArrayBuffer>();
  const [failed, fail] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    fetch(url, { signal: abort.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const data = await response.arrayBuffer();
        if (!abort.signal.aborted) setBytes(data);
      })
      .catch(() => {
        if (!abort.signal.aborted) fail(true);
      });
    return () => abort.abort();
  }, [url]);
  const loading = (
    <p role="status" className="p-5 text-sm text-muted">
      正在打开文档…
    </p>
  );
  if (failed)
    return (
      <>
        <p role="alert" className="p-3 text-sm text-muted">
          原始排版未能加载，以下是简略预览。可下载查看原件。
        </p>
        <DocumentContent url={url} />
      </>
    );
  return bytes ? (
    <Suspense fallback={loading}>
      {kind === "docx" ? <Word bytes={bytes} fail={fail} /> : <Sheet bytes={bytes} fail={fail} />}
    </Suspense>
  ) : (
    loading
  );
}
