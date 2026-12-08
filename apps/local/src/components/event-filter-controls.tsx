import type { LocalFeedItem } from "@/lib/spotlight.ts";
import {
  defaultEventFilters,
  loggerForItem,
  type EventFilters,
  type EventColumn,
} from "@/lib/event-filters.ts";
import {
  ArrowDownUp,
  Check,
  ChevronDown,
  Columns3,
  ListFilter,
} from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover.tsx";
import { Button } from "./ui/button.tsx";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu.tsx";
import { pluralize } from "@/lib/presentation.ts";

const SORT_OPTIONS: { value: EventFilters["sort"]; label: string }[] = [
  { value: "received", label: "Received order" },
  { value: "newest", label: "Newest first" },
  { value: "oldest", label: "Oldest first" },
  { value: "duration", label: "Longest duration" },
];
const TOOLBAR_BUTTON = "h-8 gap-1.5 px-2 text-xs text-muted-foreground";
function toggle(values: string[], value: string) {
  return values.includes(value)
    ? values.filter((entry) => entry !== value)
    : [...values, value];
}
export function EventFilterControls({
  items,
  filters,
  onChange,
  showLogger,
}: {
  items: readonly LocalFeedItem[];
  filters: EventFilters;
  onChange: (filters: EventFilters) => void;
  showLogger: boolean;
}) {
  const levels = [
    ...new Set(items.map((item) => item.metadata?.level ?? "unknown")),
  ].sort();
  const loggers = [
    ...new Set(items.map((item) => loggerForItem(item) ?? "unknown")),
  ].sort();
  const count = filters.levels.length + filters.loggers.length;
  const sortLabel =
    SORT_OPTIONS.find((option) => option.value === filters.sort)?.label ??
    filters.sort;
  return (
    <div className="flex flex-wrap items-center gap-1 text-xs">
      <Popover>
        <PopoverTrigger asChild>
          <Button
            variant="ghost"
            className={`${TOOLBAR_BUTTON} ${count ? "text-foreground" : ""}`}
          >
            <ListFilter className="size-3.5" aria-hidden="true" />
            Filters{count ? ` (${count})` : ""}
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="end"
          className="max-h-80 w-64 space-y-3 overflow-auto"
        >
          <fieldset className="space-y-1">
            <legend className="mb-1 text-xs font-semibold">Severity</legend>
            {levels.map((level) => (
              <label key={level} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={filters.levels.includes(level)}
                  onChange={() =>
                    onChange({
                      ...filters,
                      levels: toggle(filters.levels, level),
                    })
                  }
                />
                {level}
              </label>
            ))}
          </fieldset>
          {showLogger ? (
            <fieldset className="space-y-1">
              <legend className="mb-1 text-xs font-semibold">Logger</legend>
              {loggers.map((logger) => (
                <label
                  key={logger}
                  className="flex items-start gap-2 break-all text-sm"
                >
                  <input
                    type="checkbox"
                    className="mt-1"
                    checked={filters.loggers.includes(logger)}
                    onChange={() =>
                      onChange({
                        ...filters,
                        loggers: toggle(filters.loggers, logger),
                      })
                    }
                  />
                  {logger}
                </label>
              ))}
            </fieldset>
          ) : null}
        </PopoverContent>
      </Popover>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            className={TOOLBAR_BUTTON}
            aria-label={`Sort: ${sortLabel}`}
          >
            <ArrowDownUp className="size-3.5" aria-hidden="true" />
            {sortLabel}
            <ChevronDown className="size-3" aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {SORT_OPTIONS.map((option) => (
            <DropdownMenuItem
              key={option.value}
              onSelect={() => onChange({ ...filters, sort: option.value })}
            >
              <Check
                aria-hidden="true"
                className={`size-3.5 ${option.value === filters.sort ? "" : "invisible"}`}
              />
              {option.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <Popover>
        <PopoverTrigger asChild>
          <Button variant="ghost" className={TOOLBAR_BUTTON}>
            <Columns3 className="size-3.5" aria-hidden="true" />
            Columns
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-48 space-y-2">
          <p className="text-xs text-muted-foreground">
            Message is always shown.
          </p>
          {(
            [
              "time",
              "type",
              "level",
              ...(showLogger ? ["logger"] : []),
              "duration",
            ] as EventColumn[]
          ).map((column) => (
            <label
              key={column}
              className="flex items-center gap-2 text-sm capitalize"
            >
              <input
                type="checkbox"
                checked={filters.columns.includes(column)}
                onChange={() =>
                  onChange({
                    ...filters,
                    columns: toggle(filters.columns, column) as EventColumn[],
                  })
                }
              />
              {column}
            </label>
          ))}
        </PopoverContent>
      </Popover>
      {count ? (
        <Button
          variant="ghost"
          className={TOOLBAR_BUTTON}
          onClick={() =>
            onChange({
              ...defaultEventFilters,
              sort: filters.sort,
              columns: filters.columns,
            })
          }
        >
          Clear {pluralize(count, "filter")}
        </Button>
      ) : null}
      {count ? (
        <p className="text-muted-foreground">
          {[...filters.levels, ...filters.loggers].join(" · ")}
        </p>
      ) : null}
    </div>
  );
}
