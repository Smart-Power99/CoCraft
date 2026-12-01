function tryExecCommandCopy(text: string): boolean {
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.left = "-9999px";
  textarea.style.top = "0";
  textarea.style.opacity = "0";
  textarea.style.fontSize = "16px";
  document.body.appendChild(textarea);

  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  let ok = false;
  try {
    textarea.focus({ preventScroll: true });
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  } finally {
    document.body.removeChild(textarea);
    if (active && typeof active.focus === "function") {
      try {
        active.focus({ preventScroll: true });
      } catch {
        // ignore focus restore failure
      }
    }
  }
  return ok;
}

/**
 * 3-level clipboard copy per UI spec 6.2:
 * 1. navigator.clipboard?.writeText (when available in secure context)
 * 2. Synchronous textarea + document.execCommand("copy") inside the click event
 * 3. Returns false so the caller can show an inline readonly input/textarea selected for manual copy
 */
export async function copyToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // fall through to level 2
    }
  }
  return tryExecCommandCopy(text);
}
