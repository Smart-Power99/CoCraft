import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { ChevronUp, ChevronDown, Search, X } from "lucide-react";
import type { Turn } from "../conversation.ts";
import { questionList, threadHits } from "../lib/thread.ts";
import { IconButton } from "../ui.tsx";
import { GenieSelect } from "./leibox/GenieSelect.tsx";
import { FilterField } from "./SettingsFilter.tsx";

type Area = RefObject<HTMLDivElement | null>;
type Piece = { node: Text; start: number };
type Hit = { nodes: Piece[]; start: number; end: number };

function findText(container: HTMLElement, query: string) {
  const hits: Hit[] = [];
  for (const part of container.querySelectorAll("[data-chat-text]")) {
    let text = "";
    const nodes: Piece[] = [];
    const walker = document.createTreeWalker(part, NodeFilter.SHOW_TEXT);
    for (
      let node = walker.nextNode() as Text | null;
      node;
      node = walker.nextNode() as Text | null
    ) {
      if (
        !node.data ||
        node.parentElement?.closest("button, [aria-hidden=true], .sr-only") ||
        (node.parentElement?.closest(".code-toolbar") &&
          !node.parentElement.matches(".work-name > span"))
      )
        continue;
      nodes.push({ node, start: text.length });
      text += node.data;
    }
    for (const hit of threadHits(text, query)) hits.push({ nodes, ...hit });
  }
  return hits;
}

function rangeOf(hit: Hit) {
  const left = hit.nodes.findLast((p) => p.start <= hit.start)!;
  const right = hit.nodes.findLast((p) => p.start < hit.end)!;
  const range = new Range();
  range.setStart(left.node, hit.start - left.start);
  range.setEnd(right.node, hit.end - right.start);
  return range;
}

function FinderBar({
  scroller,
  turns,
  close,
}: {
  scroller: Area;
  turns: Turn[];
  close: () => void;
}) {
  const [query, search] = useState("");
  const [cursor, move] = useState(0);
  const navigate = useRef<((step: number) => void) | null>(null);
  const [count, countHits] = useState(0);
  const [question, jumpTo] = useState<string | null>(null);
  const bar = useRef<HTMLDivElement>(null);
  const needle = query.trim();
  const questions = needle ? [] : questionList(turns);

  useLayoutEffect(() => {
    bar.current?.querySelector("input")?.focus({ preventScroll: true });
  }, []);

  useLayoutEffect(() => {
    const pane = scroller.current;
    if (!pane) return;
    const locate = (rect: DOMRect) => {
      pane.scrollTop +=
        rect.top - pane.getBoundingClientRect().top - Math.min(92, pane.clientHeight * 0.28);
    };
    if (!needle) {
      if (!question) return;
      const element = pane.querySelector<HTMLElement>(
        '[data-question="' + CSS.escape(question) + '"]',
      );
      if (!element) return;
      locate(element.getBoundingClientRect());
      element.dataset.located = "";
      return () => {
        delete element.dataset.located;
      };
    }
    let marked: HTMLElement | null = null;
    let reveal = true;
    let timer: number | undefined;
    let hits: Hit[] = [];
    let index = 0;
    const highlight = CSS.highlights && typeof Highlight !== "undefined";
    const paint = () => {
      if (marked) delete marked.dataset.located;
      CSS.highlights?.delete("cc-current");
      move(index);
      if (!hits.length) return;
      const range = rangeOf(hits[index]!);
      const el = range.startContainer.parentElement!;
      if (highlight) {
        CSS.highlights.set("cc-current", new Highlight(range));
      } else {
        marked = el.closest<HTMLElement>("[data-chat-text]");
        if (marked) marked.dataset.located = "";
      }
      if (!reveal) return;
      reveal = false;
      const folded = el
        .closest(".code-scroll[data-folded=true]")
        ?.parentElement?.querySelector<HTMLButtonElement>(".code-expand");
      const hidden =
        folded ??
        el
          .closest("[inert]")
          ?.parentElement?.querySelector<HTMLButtonElement>('[aria-label="查看完整计划"]');
      if (hidden) {
        reveal = true;
        hidden.click();
        return;
      }
      const rect = range.getBoundingClientRect();
      const horizontal = el.closest<HTMLElement>(".code-scroll,.md-table");
      if (horizontal) {
        const box = horizontal.getBoundingClientRect();
        if (rect.left < box.left || rect.right > box.right)
          horizontal.scrollLeft += rect.left - box.left - 30;
        if (rect.top < box.top || rect.bottom > box.bottom)
          horizontal.scrollTop += rect.top - box.top - 30;
      }
      locate(range.getBoundingClientRect());
    };
    // Only rescan when the text changes. Moving through a long reply reuses the same offsets.
    const update = () => {
      clearTimeout(timer);
      timer = undefined;
      hits = findText(pane, needle);
      if (!hits.length || index >= hits.length) {
        index = 0;
        reveal = true;
      }
      countHits(hits.length);
      if (highlight) {
        const all = new Highlight();
        // Limit passive highlights, keeping every match reachable with the arrows.
        for (const hit of hits.slice(0, 500)) all.add(rangeOf(hit));
        CSS.highlights.set("cc-matches", all);
      }
      paint();
    };
    navigate.current = (step) => {
      if (timer !== undefined) update();
      if (!hits.length) return;
      index = (index + hits.length + step) % hits.length;
      reveal = true;
      paint();
    };
    const observer = new MutationObserver(() => {
      if (timer === undefined) timer = window.setTimeout(update, 120);
    });
    observer.observe(pane, { childList: true, subtree: true, characterData: true });
    update();
    return () => {
      observer.disconnect();
      clearTimeout(timer);
      navigate.current = null;
      CSS.highlights?.delete("cc-current");
      CSS.highlights?.delete("cc-matches");
      if (marked) delete marked.dataset.located;
    };
  }, [needle, question, scroller]);

  const next = (step: number) => navigate.current?.(step);
  return (
    <div
      ref={bar}
      className="thread-find"
      role="search"
      aria-label="对话内查找"
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.defaultPrevented) return;
        if (e.key === "Escape") {
          e.stopPropagation();
          e.preventDefault();
          close();
        }
        if (e.key === "Enter" && e.target instanceof HTMLInputElement) {
          e.preventDefault();
          next(e.shiftKey ? -1 : 1);
        }
      }}
    >
      <FilterField
        query={query}
        search={(value) => {
          search(value);
          jumpTo(null);
        }}
        placeholder="查找消息"
        label="查找当前对话"
      />
      {needle ? (
        <div className="flex shrink-0 items-center">
          <span role="status" className="px-1 text-xs text-muted tabular-nums">
            {count ? cursor + 1 + " / " + count : "无匹配"}
          </span>
          <IconButton label="上一个匹配" size="sm" disabled={!count} onClick={() => next(-1)}>
            <ChevronUp size={16} />
          </IconButton>
          <IconButton label="下一个匹配" size="sm" disabled={!count} onClick={() => next(1)}>
            <ChevronDown size={16} />
          </IconButton>
        </div>
      ) : (
        questions.length > 0 && (
          <div className="compact-select shrink-0">
            <GenieSelect
              wide
              label="跳到提问"
              value={question}
              placeholder="跳到提问"
              options={questions}
              onChange={jumpTo}
            />
          </div>
        )
      )}
      <IconButton label="关闭查找" size="sm" onClick={close}>
        <X size={16} />
      </IconButton>
    </div>
  );
}

export function ThreadFinder({
  slot,
  turns,
  scroller,
}: {
  slot: HTMLElement | null;
  turns: Turn[];
  scroller: Area;
}) {
  const [open, toggle] = useState(false);
  useEffect(() => {
    function find(e: KeyboardEvent) {
      if (
        !(e.metaKey || e.ctrlKey) ||
        e.altKey ||
        e.shiftKey ||
        e.key.toLowerCase() !== "f" ||
        e.defaultPrevented ||
        e.isComposing
      )
        return;
      const main = scroller.current?.closest("main");
      if (
        !main ||
        !scroller.current?.clientHeight ||
        document.querySelector('[role="dialog"],dialog[open],[role="listbox"],[role="menu"]')
      )
        return;
      if (
        e.target instanceof Element &&
        !main.contains(e.target) &&
        !slot?.contains(e.target) &&
        (e.target !== document.body || main.closest(".room-conversation"))
      )
        return;
      if (e.target === document.body && document.querySelector(".studio-pane,aside.work-files"))
        return;
      e.preventDefault();
      toggle(true);
      main.querySelector<HTMLInputElement>(".thread-find input")?.select();
    }
    window.addEventListener("keydown", find);
    return () => window.removeEventListener("keydown", find);
  }, [scroller, slot]);
  return (
    <>
      {slot &&
        createPortal(
          <IconButton
            label="查找当前对话"
            side="bottom"
            aria-expanded={open}
            className="thread-find-trigger"
            onClick={() => toggle(!open)}
          >
            <Search size={17} />
          </IconButton>,
          slot,
        )}
      {open && (
        <FinderBar
          scroller={scroller}
          turns={turns}
          close={() => {
            toggle(false);
            slot?.querySelector("button")?.focus({ preventScroll: true });
          }}
        />
      )}
    </>
  );
}
