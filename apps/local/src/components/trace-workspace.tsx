import { profileMatchesTrace } from "@/lib/profiles.ts";
import { useEffect, useRef, useState } from "react";
import type { LocalFeedItem } from "../lib/spotlight";
import { ResizableWorkspace } from "./resizable-workspace";
import { SpanDetail } from "./span-detail";
import { isLogOnlyTrace, type TraceGroup } from "../lib/trace-model";
import { TraceWaterfall } from "./trace-waterfall";
import { pluralize } from "../lib/presentation";

type TraceWorkspaceProps = {
  emptyState?: { title: string; description: string };
  onSelect: (traceId: string) => void;
  selectedTraceId?: string | undefined;
  selectedSpanId?: string | undefined;
  onSelectSpan?: (traceId: string, spanId: string) => void;
  onClearSpan?: () => void;
  onSelectRelatedItem?: (item: LocalFeedItem) => void;
  traces: TraceGroup[];
  profiles?: readonly LocalFeedItem[];
  onSelectProfile?: (id: string) => void;
};

function formatDuration(durationMs: number | undefined) {
  if (durationMs === undefined) {
    return "—";
  }

  if (durationMs < 1_000) {
    return `${Math.round(durationMs)} ms`;
  }

  return `${(durationMs / 1_000).toFixed(2)} s`;
}

export function TraceWorkspace({
  emptyState = {
    title: "No traces captured",
    description:
      "Transactions and spans from your receiver will appear here as a single trace.",
  },
  onSelect,
  selectedTraceId,
  selectedSpanId,
  onSelectSpan,
  onClearSpan,
  onSelectRelatedItem,
  traces,
  profiles = [],
  onSelectProfile,
}: TraceWorkspaceProps) {
  const selectedTrace =
    traces.find((trace) => trace.id === selectedTraceId) ?? traces[0];

  const selectedSpan =
    selectedTrace?.id === selectedTraceId
      ? selectedTrace?.spans.find((span) => span.id === selectedSpanId)
      : undefined;
  // Continuous profiles arrive as many chunks; the profile view joins them,
  // so one link per trace is enough.
  const profile = selectedTrace
    ? profiles.find((entry) => profileMatchesTrace(entry, selectedTrace))
    : undefined;
  const inspector = useRef<HTMLDivElement>(null);
  const previousSpan = useRef<{ traceId: string; spanId: string } | undefined>(
    undefined,
  );
  const activeSpanId = selectedSpan?.id;
  const activeTraceId = selectedTrace?.id;
  // Back to trace remounts the waterfall with no selected span. Remember the
  // inspected span so a sampled row stays unfolded and can take focus again.
  const [inspectedSpanId, setInspectedSpanId] = useState<string>();
  if (activeSpanId && activeSpanId !== inspectedSpanId)
    setInspectedSpanId(activeSpanId);
  useEffect(() => {
    if (activeSpanId && activeTraceId) {
      previousSpan.current = { traceId: activeTraceId, spanId: activeSpanId };
      inspector.current
        ?.querySelector<HTMLButtonElement>("[data-span-back]")
        ?.focus();
    } else if (previousSpan.current) {
      const previous = previousSpan.current;
      previousSpan.current = undefined;
      if (previous.traceId === activeTraceId) {
        const button = [
          ...(inspector.current?.querySelectorAll<HTMLButtonElement>(
            "[data-span-id]",
          ) ?? []),
        ].find((entry) => entry.dataset["spanId"] === previous.spanId);
        button?.focus();
      }
    }
  }, [activeSpanId, activeTraceId]);

  if (!selectedTrace) {
    return (
      <section
        className="flex min-h-0 flex-1 items-center justify-center p-6"
        aria-label="Traces"
      >
        <div className="max-w-sm text-center">
          <h1 className="text-lg font-semibold text-foreground">
            {emptyState.title}
          </h1>
          <p className="mt-2 text-sm leading-6 text-muted-foreground">
            {emptyState.description}
          </p>
        </div>
      </section>
    );
  }

  return (
    <ResizableWorkspace
      storageKey="sentry.local.trace-list-width"
      listLabel="Trace list"
      list={
        <>
          <header className="flex shrink-0 items-center justify-between border-b border-border px-3 py-2">
            <h2
              id="trace-list-heading"
              className="text-sm font-semibold text-foreground"
            >
              Traces
            </h2>
            <span className="font-mono text-xs text-muted-foreground">
              {pluralize(traces.length, "trace")}
            </span>
          </header>

          <ol
            className="min-h-0 flex-1 space-y-px overflow-y-auto"
            aria-labelledby="trace-list-heading"
          >
            {traces.map((trace) => {
              const isSelected = trace.id === selectedTrace.id;

              return (
                <li key={trace.id}>
                  <button
                    type="button"
                    data-opens-detail
                    aria-current={isSelected ? "true" : undefined}
                    aria-label={`View trace ${trace.title}`}
                    className={`flex w-full items-center justify-between gap-3 px-2 py-2 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset ${
                      isSelected
                        ? "bg-muted text-foreground"
                        : "text-foreground hover:bg-muted/60"
                    }`}
                    onClick={() => onSelect(trace.id)}
                  >
                    <div className="min-w-0 space-y-1">
                      <span className="block whitespace-pre-wrap break-words text-sm">
                        {trace.title}
                      </span>
                      <div className="flex gap-2 text-xs text-muted-foreground">
                        <span>
                          {isLogOnlyTrace(trace)
                            ? "Logs only"
                            : pluralize(trace.spanCount, "span")}
                        </span>
                        {trace.errorCount > 0 ? (
                          <span className="text-red-500 dark:text-red-400">
                            {pluralize(trace.errorCount, "error")}
                          </span>
                        ) : null}
                        {trace.logCount > 0 ? (
                          <span>{pluralize(trace.logCount, "log")}</span>
                        ) : null}
                      </div>
                    </div>
                    <span className="shrink-0 font-mono text-sm text-muted-foreground">
                      {formatDuration(trace.durationMs)}
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        </>
      }
    >
      <div ref={inspector} className="flex min-h-0 min-w-0 flex-1 flex-col">
        {onSelectProfile && profile ? (
          <button
            type="button"
            className="shrink-0 border-b border-border px-3 py-2 text-left text-xs text-primary hover:bg-muted"
            onClick={() => onSelectProfile(profile.id)}
          >
            Inspect profile for this trace
          </button>
        ) : null}
        {selectedSpan ? (
          <SpanDetail
            span={selectedSpan}
            trace={selectedTrace}
            onBack={onClearSpan}
            onSelectRelatedItem={onSelectRelatedItem}
          />
        ) : (
          <TraceWaterfall
            key={selectedTrace.id}
            trace={selectedTrace}
            selectedSpanId={
              selectedTrace.id === selectedTraceId ? selectedSpanId : undefined
            }
            revealSpanId={inspectedSpanId}
            onSelectSpan={
              onSelectSpan
                ? (spanId) => onSelectSpan(selectedTrace.id, spanId)
                : undefined
            }
          />
        )}
      </div>
    </ResizableWorkspace>
  );
}
