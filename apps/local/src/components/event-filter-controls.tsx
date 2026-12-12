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
import { useState } from "react";
import { usePhone } from "@/lib/use-phone.ts";
import { ResponsivePopover } from "./ui/responsive-popover.tsx";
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
/** A full-width row, so phone taps land on the label as well as the box. */
const OPTION_ROW =
  "flex min-h-9 cursor-pointer items-center gap-3 rounded-md px-2 py-1.5 text-sm hover:bg-muted";
const CHECKBOX = "size-4 shrink-0 accent-primary";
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
  const phone = usePhone();
  const [sortOpen, setSortOpen] = useState(false);
  const count = filters.levels.length + filters.loggers.length;
  const sortLabel =
    SORT_OPTIONS.find((option) => option.value === filters.sort)?.label ??
    filters.sort;
  return (
    <div className="flex flex-wrap items-center gap-1 text-xs">
      <ResponsivePopover
        title="Filters"
        align="end"
        className="max-h-80 w-64 overflow-auto p-2"
        bodyClassName="space-y-3"
        trigger={
          <Button
            variant="ghost"
            className={`${TOOLBAR_BUTTON} ${count ? "text-foreground" : ""}`}
          >
            <ListFilter className="size-3.5" aria-hidden="true" />
            Filters{count ? ` (${count})` : ""}
          </Button>
        }
      >
        <fieldset>
          <legend className="mb-1 px-2 text-xs font-semibold text-muted-foreground">
            Severity
          </legend>
          {levels.map((level) => (
            <label key={level} className={OPTION_ROW}>
              <input
                type="checkbox"
                className={CHECKBOX}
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
          <fieldset>
            <legend className="mb-1 px-2 text-xs font-semibold text-muted-foreground">
              Logger
            </legend>
            {loggers.map((logger) => (
              <label key={logger} className={`${OPTION_ROW} break-all`}>
                <input
                  type="checkbox"
                  className={CHECKBOX}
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
      </ResponsivePopover>
      {phone ? (
        <ResponsivePopover
          title="Sort"
          open={sortOpen}
          onOpenChange={setSortOpen}
          trigger={
            <Button
              variant="ghost"
              className={TOOLBAR_BUTTON}
              aria-label={`Sort: ${sortLabel}`}
            >
              <ArrowDownUp className="size-3.5" aria-hidden="true" />
              {sortLabel}
              <ChevronDown className="size-3" aria-hidden="true" />
            </Button>
          }
        >
          <div role="radiogroup" aria-label="Sort" className="flex flex-col">
            {SORT_OPTIONS.map((option) => (
              <Button
                key={option.value}
                type="button"
                variant="ghost"
                // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a list of one-tap choices that closes the sheet
                role="radio"
                aria-checked={option.value === filters.sort}
                className="h-11 justify-start gap-3 px-3 text-sm"
                onClick={() => {
                  onChange({ ...filters, sort: option.value });
                  setSortOpen(false);
                }}
              >
                <Check
                  aria-hidden="true"
                  className={`size-4 ${option.value === filters.sort ? "" : "invisible"}`}
                />
                {option.label}
              </Button>
            ))}
          </div>
        </ResponsivePopover>
      ) : (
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
      )}
      <ResponsivePopover
        title="Columns"
        align="end"
        className="w-52 p-2"
        trigger={
          <Button variant="ghost" className={TOOLBAR_BUTTON}>
            <Columns3 className="size-3.5" aria-hidden="true" />
            Columns
          </Button>
        }
      >
        <p className="px-2 pb-1 text-xs text-muted-foreground">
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
          <label key={column} className={`${OPTION_ROW} capitalize`}>
            <input
              type="checkbox"
              className={CHECKBOX}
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
      </ResponsivePopover>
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
