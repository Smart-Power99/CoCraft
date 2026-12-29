export type TextEdit = { html: string; text: string; from: number; to: number };

// Locate the selected text in original source, keeping scripts, whitespace and doctype intact.
// The marked copy is only parsed in an inert template. Never serialize it back to disk.
export function locateText(html: string, index: number): TextEdit | undefined {
  const original = document.createElement("template");
  original.innerHTML = html;
  const element = original.content.querySelectorAll("*")[index];
  if (
    !element ||
    element.childNodes.length !== 1 ||
    element.firstChild?.nodeType !== Node.TEXT_NODE ||
    element.closest(
      "script,style,template,noscript,textarea,title,iframe,object,svg,math,select,pre,code",
    )
  )
    return;
  const text = element.textContent?.trim();
  if (!text) return;
  const offsets: number[] = [];
  const marked = document.createElement("template");
  marked.innerHTML = html.replace(/>([^<>]+)(?=<)/g, (_, raw: string, pos: number) => {
    if (!raw.trim()) return ">" + raw;
    const n = offsets.push(pos + 1) - 1;
    return ">cc_" + n + "_" + raw.length;
  });
  const marker = marked.content
    .querySelectorAll("*")
    .item(index)
    ?.textContent?.match(/^cc_(\d+)_(\d+)$/);
  if (!marker) return;
  const offset = offsets[Number(marker[1])];
  if (offset === undefined) return;
  const raw = html.slice(offset, offset + Number(marker[2]));
  const from = offset + raw.length - raw.trimStart().length;
  const to = offset + raw.trimEnd().length;
  // Reject ambiguous offsets, including malformed HTML and JavaScript strings.
  element.textContent = "cc_probe";
  marked.innerHTML = html.slice(0, offset) + "cc_probe" + html.slice(offset + raw.length);
  if (marked.innerHTML !== original.innerHTML) return;
  return { html, text, from, to };
}
export function replaceText(edit: TextEdit, value: string) {
  if (value === edit.text) return edit.html;
  const escaped = value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  return edit.html.slice(0, edit.from) + escaped + edit.html.slice(edit.to);
}
