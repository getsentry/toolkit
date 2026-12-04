import { useState } from "react";
import { ChevronRight } from "lucide-react";
import { attributeFields } from "./inspector-data.ts";
import { DetailFields } from "./span-detail.tsx";
import { Badge } from "@/components/ui/badge.tsx";
import {
  formatExceptionTitle,
  type EventException,
  type ExceptionFrame,
  type SourceLine,
} from "@/lib/exceptions.ts";

function expandable(frame: ExceptionFrame): boolean {
  return Boolean(frame.sourceLines || frame.variables);
}

/**
 * The frame to open first: the top in-app frame with something to show, or the
 * top frame with something to show when the SDK marked no frame as in-app.
 */
function culpritFrameIndex(frames: ExceptionFrame[]): number {
  const inApp = frames.findIndex(
    (frame) => frame.inApp === true && expandable(frame),
  );
  if (inApp !== -1) return inApp;
  return frames.some((frame) => frame.inApp === true)
    ? -1
    : frames.findIndex(expandable);
}

/** `:line:col`, or as much of it as the SDK sent. */
function position(frame: ExceptionFrame): string {
  return frame.line === undefined
    ? ""
    : `:${frame.line}${frame.column === undefined ? "" : `:${frame.column}`}`;
}

function editorHref(frame: ExceptionFrame): string | undefined {
  const path = frame.editorPath ?? frame.filename;
  if (!path.startsWith("/")) return undefined;
  return `vscode://file${encodeURI(path).replace(/[#?]/g, encodeURIComponent)}${position(frame)}`;
}

function SourceContext({ lines }: { lines: SourceLine[] }) {
  return (
    <pre className="overflow-x-auto bg-muted/40 py-1 text-xs">
      <code className="block min-w-fit">
        {lines.map((line, index) => (
          <span
            key={index}
            aria-current={line.culprit ? "location" : undefined}
            className={`flex ${line.culprit ? "bg-amber-500/15 text-foreground" : "text-muted-foreground"}`}
          >
            <span
              aria-hidden="true"
              className={`w-12 shrink-0 select-none border-r border-border pr-2 text-right ${line.culprit ? "font-semibold text-amber-800 dark:text-amber-300" : ""}`}
            >
              {line.number ?? ""}
            </span>
            <span className="whitespace-pre pl-3 pr-2">{line.text}</span>
          </span>
        ))}
      </code>
    </pre>
  );
}

function StackFrame({
  frame,
  defaultOpen,
}: {
  frame: ExceptionFrame;
  defaultOpen: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const canExpand = expandable(frame);
  const href = editorHref(frame);
  const library = frame.inApp === false;
  const heading = (
    <span className="min-w-0 space-y-0.5 text-left">
      <span className="flex flex-wrap items-center gap-2">
        <code
          className={`break-words ${library ? "text-muted-foreground" : "font-medium"}`}
        >
          {frame.function}
        </code>
        {frame.inApp === true ? (
          <Badge variant="warning" className="px-1.5 py-0">
            In app
          </Badge>
        ) : null}
      </span>
      <code
        className={`block break-all text-xs ${library ? "text-muted-foreground" : "text-foreground/80"}`}
      >
        {`${frame.filename}${position(frame)}`}
      </code>
    </span>
  );
  return (
    <li className={library ? "bg-muted/20" : undefined}>
      <div className="flex items-start gap-2 p-3">
        {canExpand ? (
          <button
            type="button"
            aria-expanded={open}
            className="flex min-w-0 flex-1 items-start gap-2"
            onClick={() => setOpen((value) => !value)}
          >
            <ChevronRight
              aria-hidden="true"
              className={`mt-0.5 size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none ${open ? "rotate-90" : ""}`}
            />
            {heading}
          </button>
        ) : (
          <div className="flex min-w-0 flex-1 items-start gap-2">
            <span aria-hidden="true" className="size-3.5 shrink-0" />
            {heading}
          </div>
        )}
        {href ? (
          <a className="shrink-0 text-xs text-primary underline" href={href}>
            Open in VS Code
          </a>
        ) : null}
      </div>
      {canExpand && open ? (
        <div className="space-y-2 px-3 pb-3">
          {frame.sourceLines ? (
            <SourceContext lines={frame.sourceLines} />
          ) : null}
          {frame.variables ? (
            <details open>
              <summary className="cursor-pointer text-xs">
                Local variables
              </summary>
              <DetailFields
                label="Frame variables"
                fields={attributeFields(frame.variables)}
              />
            </details>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

/** Render SDK text as text, including source lines; never execute or fetch source. */
export function ExceptionOverview({
  exceptions,
  label = "Exception",
}: {
  exceptions: EventException[];
  /** Name of the first section; a message's synthetic stack is not an exception. */
  label?: string;
}) {
  return (
    <div className="space-y-4">
      {exceptions.map((exception, index) => {
        const culprit = culpritFrameIndex(exception.frames);
        return (
          <section
            key={index}
            aria-label={
              index === 0
                ? label
                : exception.isCause
                  ? "Caused by"
                  : "Additional exception"
            }
            className="space-y-2"
          >
            {index > 0 ? (
              <p className="text-xs font-semibold text-muted-foreground">
                {exception.isCause ? "Caused by" : "Additional exception"}
              </p>
            ) : null}
            <h3 className="whitespace-pre-wrap break-words font-mono text-sm font-semibold">
              {formatExceptionTitle(exception)}
            </h3>
            {exception.frames.length ? (
              <>
                <p className="text-xs text-muted-foreground">
                  Stack trace · most recent call first
                </p>
                <ol
                  aria-label="Stack frames"
                  className="divide-y divide-border border border-border text-sm"
                >
                  {exception.frames.map((frame, frameIndex) => (
                    <StackFrame
                      key={frameIndex}
                      frame={frame}
                      defaultOpen={frameIndex === culprit}
                    />
                  ))}
                </ol>
              </>
            ) : (
              <p className="text-sm text-muted-foreground">
                No stack trace captured.
              </p>
            )}
          </section>
        );
      })}
    </div>
  );
}
