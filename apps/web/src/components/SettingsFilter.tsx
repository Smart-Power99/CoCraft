import { useRef } from "react";
import { ChoiceStrip } from "./ChoiceStrip.tsx";
import { Search, X } from "lucide-react";
export function SettingsFilter<T extends string>({
  label,
  items,
  value,
  onSelect,
  query,
  search,
  placeholder,
}: {
  label: string;
  items: { id: T; label: string; count: number | string }[];
  value: T;
  onSelect: (id: T) => void;
  query: string;
  search: (q: string) => void;
  placeholder: string;
}) {
  return (
    <div className="settings-filter flex flex-wrap items-center justify-between gap-3">
      {items.length > 0 && (
        <ChoiceStrip label={label} value={value} items={items} onSelect={onSelect} wrap />
      )}
      <FilterField placeholder={placeholder} query={query} search={search} />
    </div>
  );
}

export function FilterField({
  query,
  search,
  placeholder,
  label = placeholder,
}: {
  query: string;
  search: (q: string) => void;
  placeholder: string;
  label?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="filter-field flex h-9 min-w-0 w-full items-center gap-2 rounded-lg border border-line pl-3 pr-1 text-muted">
      <Search className="size-4 shrink-0" />
      <input
        ref={input}
        type="search"
        aria-label={label}
        placeholder={placeholder}
        className="min-w-0 flex-1 bg-transparent text-sm text-fg outline-none! max-sm:text-base"
        onKeyDown={(e) => {
          if (e.key === "Escape" && query && !e.nativeEvent.isComposing) {
            e.preventDefault();
            e.stopPropagation();
            search("");
          }
        }}
        value={query}
        onChange={(e) => search(e.target.value)}
      />
      {query && (
        <button
          type="button"
          className="grid size-7 shrink-0 cursor-pointer place-items-center rounded-lg hover:bg-hover hover:text-fg"
          aria-label="清除关键词"
          onClick={() => {
            search("");
            input.current?.focus({ preventScroll: true });
          }}
        >
          <X size={14} />
        </button>
      )}
    </div>
  );
}
