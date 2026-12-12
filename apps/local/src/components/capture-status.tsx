import {
  type CaptureStatusInput,
  type CaptureTone,
  useCaptureStatus,
} from "../lib/capture-status.ts";

const DOT_COLORS: Record<CaptureTone, string> = {
  live: "bg-emerald-500",
  connecting: "bg-amber-400",
  lost: "bg-destructive",
  saved: "bg-muted-foreground/60",
  idle: "border border-muted-foreground/60",
};

/** A status dot that pulses while the capture is receiving events. */
export function CaptureStatusDot({ tone }: { tone: CaptureTone }) {
  return (
    <span className="relative flex size-2 shrink-0" aria-hidden="true">
      {tone === "live" ? (
        <span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-500 opacity-60 motion-reduce:animate-none" />
      ) : null}
      <span
        className={`relative inline-flex size-2 rounded-full ${DOT_COLORS[tone]}`}
      />
    </span>
  );
}

/**
 * The capture state for the sidebar. A collapsed sidebar shows only the dot;
 * the label stays for screen readers and in the tooltip.
 */
export function CaptureStatus({
  collapsed = false,
  ...input
}: CaptureStatusInput & { collapsed?: boolean }) {
  const { label, tone } = useCaptureStatus(input);
  return (
    <div
      title={collapsed ? label : undefined}
      className={`flex h-8 items-center text-sm ${collapsed ? "justify-center" : "gap-2.5 px-2.5"} ${tone === "live" ? "text-foreground" : "text-muted-foreground"}`}
    >
      <output aria-label="Capture state" className="contents">
        <CaptureStatusDot tone={tone} />
        <span className={collapsed ? "sr-only" : "truncate"}>{label}</span>
      </output>
    </div>
  );
}
