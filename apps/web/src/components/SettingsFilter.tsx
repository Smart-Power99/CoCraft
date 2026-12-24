import { Search } from "lucide-react";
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
        <div role="group" className="category-tabs" aria-label={label}>
          {items.map((item) => (
            <button
              type="button"
              key={item.id}
              aria-pressed={value === item.id}
              onClick={() => onSelect(item.id)}
              className="category-tab"
            >
              {item.label}
              <span className="category-count">{item.count}</span>
            </button>
          ))}
        </div>
      )}
      <label className="flex h-9 w-full items-center gap-2 rounded-lg border border-line px-3 text-muted focus-within:border-muted">
        <Search className="size-4 shrink-0" />
        <input
          type="search"
          aria-label={placeholder}
          placeholder={placeholder}
          className="min-w-0 flex-1 bg-transparent text-sm text-fg outline-none max-sm:text-base"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
      </label>
    </div>
  );
}
