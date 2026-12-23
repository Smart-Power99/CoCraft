import ExcelJS from "exceljs";
import { useEffect, useState, useRef } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { GenieSelect } from "./leibox/GenieSelect.tsx";

const rows = 100,
  cols = 24;
function letters(n: number): string {
  return n > 0 ? letters(Math.floor((n - 1) / 26)) + String.fromCharCode(65 + ((n - 1) % 26)) : "";
}
function color(s?: string) {
  return s && /^[a-f0-9]{8}$/i.test(s) ? "#" + s.slice(2) : undefined;
}
function value(cell: ExcelJS.Cell) {
  if (cell.value instanceof Date && !Number.isNaN(cell.value.getTime()))
    return cell.value.toISOString().slice(0, 10);
  if (typeof cell.value === "number" && cell.numFmt?.endsWith("%"))
    return (
      (cell.value * 100).toFixed(
        Math.min(10, cell.numFmt.split(".")[1]?.split("%")[0]?.length ?? 0),
      ) + "%"
    );
  return cell.text || (cell.formula ? "=" + cell.formula : "");
}
export default function SheetPreview({
  bytes,
  fail,
}: {
  bytes: ArrayBuffer;
  fail: (value: boolean) => void;
}) {
  const [book, set] = useState<ExcelJS.Workbook>();
  const [index, select] = useState(0);
  const [row, start] = useState(1),
    [column, left] = useState(1);
  const [imageIndex, setImageIndex] = useState(-1);
  const [detail, inspect] = useState("");
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let active = true;
    const workbook = new ExcelJS.Workbook();
    workbook.xlsx
      .load(bytes)
      .then(() => {
        if (active) {
          if (workbook.worksheets.length) set(workbook);
          else fail(true);
        }
      })
      .catch(() => {
        if (active) fail(true);
      });
    return () => {
      active = false;
    };
  }, [bytes, fail]);
  useEffect(() => {
    scroller.current?.scrollTo(0, 0);
    inspect("");
  }, [row, column, index]);
  const sheet = book?.worksheets[index];
  if (!sheet || !book) return <p className="p-4 text-sm text-muted">正在打开工作簿…</p>;
  const images = sheet.getImages().map(({ imageId, range }) => ({
    image: book.getImage(Number(imageId)),
    r: range.tl.nativeRow + 1,
    c: range.tl.nativeCol + 1,
  }));
  const lastRow = Math.max(sheet.rowCount, 1, ...images.map((x) => x.r)),
    lastCol = Math.max(sheet.columnCount, 1, ...images.map((x) => x.c));
  const range = Array.from({ length: Math.min(cols, lastCol - column + 1) }, (_, i) => column + i);
  const end = Math.min(lastRow, row + rows - 1);
  return (
    <>
      <div className="viewer-tools">
        <div className="compact-select max-w-[52%]">
          <GenieSelect
            label="工作表"
            options={book.worksheets.map((s, i) => ({ value: String(i), label: s.name }))}
            value={String(index)}
            onChange={(v) => {
              select(Number(v));
              setImageIndex(-1);
              start(1);
              left(1);
            }}
          />
        </div>
        {!!images.length && (
          <button
            onClick={() => {
              const i = (imageIndex + 1) % images.length;
              setImageIndex(i);
              const { r, c } = images[i]!;
              start(Math.floor((r - 1) / rows) * rows + 1);
              left(Math.floor((c - 1) / cols) * cols + 1);
              requestAnimationFrame(() =>
                scroller.current
                  ?.querySelector('[data-address="' + letters(c) + r + '"]')
                  ?.scrollIntoView({ block: "center", inline: "center" }),
              );
            }}
          >
            定位图片 · {images.length}
          </button>
        )}
        <span className="ml-auto">
          {lastRow} 行 · {lastCol} 列
        </span>
      </div>
      {detail && (
        <div className="max-h-32 overflow-auto border-b border-line px-4 py-2 text-sm whitespace-pre-wrap wrap-anywhere">
          {detail}
        </div>
      )}
      <div ref={scroller} className="min-h-0 flex-1 overflow-auto bg-white">
        <table className="sheet-grid">
          <thead>
            <tr>
              <th />
              {range.map((n) => (
                <th key={n}>{letters(n)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: end - row + 1 }, (_, i) => {
              const r = row + i;
              return (
                <tr key={r}>
                  <th>{r}</th>
                  {range.map((n) => {
                    const cell = sheet.getCell(r, n),
                      text = value(cell),
                      fill = cell.fill;
                    const bg = fill?.type === "pattern" ? color(fill.fgColor?.argb) : undefined;
                    return (
                      <td
                        key={n}
                        data-address={cell.address}
                        style={{
                          minWidth: Math.max(
                            96,
                            Math.min(360, (sheet.getColumn(n).width ?? 16) * 8),
                          ),
                          background: bg,
                          color: color(cell.font?.color?.argb),
                          fontWeight: cell.font?.bold ? 700 : 400,
                          fontStyle: cell.font?.italic ? "italic" : undefined,
                          textAlign: typeof cell.value === "number" ? "right" : "left",
                        }}
                      >
                        <button
                          title={cell.address}
                          onClick={() =>
                            inspect(
                              cell.address +
                                "  " +
                                (cell.formula ? "=" + cell.formula + "  " : "") +
                                text,
                            )
                          }
                        >
                          {images
                            .filter((x) => x.r === r && x.c === n)
                            .map(({ image }, i) =>
                              image?.buffer ? <SheetPicture key={i} image={image} /> : null,
                            )}
                          {text}
                        </button>
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="viewer-tools justify-between">
        {[
          [row, end, lastRow, rows, start, "行"],
          [column, range.at(-1)!, lastCol, cols, left, "列"],
        ].map((tuple) => {
          const [n, m, max, step, go, title] = tuple as [
            number,
            number,
            number,
            number,
            (v: number) => void,
            string,
          ];
          return (
            <div key={title} className="flex items-center gap-1">
              <button aria-label={"上一组" + title} disabled={n <= 1} onClick={() => go(n - step)}>
                <ChevronLeft size={15} />
              </button>
              {title === "行" ? n + "–" + m : letters(n) + "–" + letters(m)} {title}
              <button
                aria-label={"下一组" + title}
                disabled={m >= max}
                onClick={() => go(n + step)}
              >
                <ChevronRight size={15} />
              </button>
            </div>
          );
        })}
      </div>
    </>
  );
}

function SheetPicture({ image }: { image: ExcelJS.Image }) {
  const [src, set] = useState("");
  useEffect(() => {
    if (!image.buffer || !["jpeg", "png", "gif", "jpg"].includes(image.extension)) return;
    const url = URL.createObjectURL(
      new Blob([new Uint8Array(image.buffer)], { type: "image/" + image.extension }),
    );
    set(url);
    return () => URL.revokeObjectURL(url);
  }, [image]);
  return src ? <img src={src} className="w-44 max-w-full" alt="工作表配图" /> : null;
}
