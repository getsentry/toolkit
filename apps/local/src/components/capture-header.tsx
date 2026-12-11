import { Folder, LoaderCircle, Radio, RefreshCw } from "lucide-react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";
import {
  type ConnectionState,
  folderName,
  formatTimeAgo,
} from "../lib/presentation.ts";
import type { ViewerSession } from "../lib/session-directory.ts";
import { parseStreamEndpoint } from "../lib/spotlight.ts";
import { Badge } from "./ui/badge.tsx";
import { Button } from "./ui/button.tsx";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "./ui/tooltip.tsx";

export type CaptureHeaderProps = {
  streamUrl: string | null;
  connection: ConnectionState;
  isClosed: boolean;
  expiresAt?: number | undefined;
  session?: ViewerSession | undefined;
  latestEventTime?: number | undefined;
  sessionPicker?: ReactNode;
  /** Capture actions, shown from the md breakpoint; narrow screens use their menu. */
  actions?: ReactNode;
  onReload: () => void;
  isReloading: boolean;
  isAwaitingSession?: boolean;
};

function validDate(timestamp: number | undefined): Date | undefined {
  return typeof timestamp === "number" &&
    Number.isSafeInteger(timestamp) &&
    timestamp > 0 &&
    timestamp <= 8.64e15
    ? new Date(timestamp)
    : undefined;
}

const MAX_TIMEOUT = 2_147_483_647;

/** A frozen receiver deadline needs one wake-up, with long delays bounded safely. */
function useCaptureExpired(deadline: number | undefined): boolean {
  const subscribe = useCallback(
    (notify: () => void) => {
      if (deadline === undefined) return () => {};
      let timer: ReturnType<typeof setTimeout> | undefined;
      const check = () => {
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          notify();
          return;
        }
        timer = setTimeout(check, Math.min(remaining, MAX_TIMEOUT));
      };
      check();
      return () => clearTimeout(timer);
    },
    [deadline],
  );
  const getSnapshot = useCallback(
    () => deadline !== undefined && Date.now() >= deadline,
    [deadline],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** The current time, refreshed often enough to keep "2 mins ago" honest. */
function useNow(enabled: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    // A stale start time only makes a new event read "just now" until the
    // first tick, because times after now never count as ago.
    if (!enabled) return;
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, [enabled]);
  return now;
}

const RECEIVER_STATES: Record<ConnectionState, string> = {
  connected: "Receiver connected",
  connecting: "Connecting to receiver",
  reconnecting: "Reconnecting to receiver",
  failed: "Receiver unavailable",
  missing: "Disconnected",
  closed: "Showing saved events",
};

/** Capture lifecycle and viewer transport stay separate, including finite replay. */
export function CaptureHeader({
  streamUrl,
  connection,
  isClosed,
  expiresAt,
  session,
  latestEventTime,
  sessionPicker,
  actions,
  onReload,
  isReloading,
  isAwaitingSession = false,
}: CaptureHeaderProps) {
  const endpoint = parseStreamEndpoint(streamUrl);
  const currentSession = session?.streamUrl === streamUrl ? session : undefined;
  const awaiting = isAwaitingSession || !endpoint;
  const saved = !awaiting && (isClosed || currentSession?.state === "retained");
  const received = validDate(latestEventTime);
  const now = useNow(received !== undefined);
  const savedUntil = saved
    ? validDate(expiresAt ?? currentSession?.expiresAt)
    : undefined;
  const expired = useCaptureExpired(savedUntil?.getTime());
  const state = awaiting
    ? "Choose a capture"
    : saved
      ? expired
        ? "Saved capture expired"
        : "Saved capture"
      : connection === "connected"
        ? "Capturing"
        : connection === "connecting" || connection === "reconnecting"
          ? "Connecting"
          : "Connection lost";
  const receiverLabel = endpoint ? new URL(endpoint.url).origin : undefined;
  const canReload =
    !awaiting &&
    (saved ||
      connection === "connected" ||
      connection === "failed" ||
      connection === "closed" ||
      isReloading);
  const tone =
    saved || awaiting
      ? "default"
      : connection === "connected"
        ? "success"
        : connection === "failed"
          ? "warning"
          : "default";
  const reloadIcon = isReloading ? (
    <LoaderCircle
      className="size-4 animate-spin motion-reduce:animate-none"
      aria-hidden="true"
    />
  ) : (
    <RefreshCw className="size-4" aria-hidden="true" />
  );
  const connectionText =
    connection === "connected"
      ? endpoint?.kind === "loopback"
        ? "Connected to local receiver"
        : "Connected to receiver"
      : RECEIVER_STATES[connection];
  const folder = currentSession?.cwd ? (
    // The folder name is enough to recognize a capture; the session
    // picker and this tooltip keep the full path.
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="flex min-w-0 shrink items-center gap-1">
          <Folder className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="sr-only">
            Working directory {currentSession.cwd}
          </span>
          <span className="truncate" aria-hidden="true">
            {folderName(currentSession.cwd)}
          </span>
        </span>
      </TooltipTrigger>
      <TooltipContent
        side="bottom"
        align="start"
        className="max-w-[min(40rem,90vw)] break-all font-mono"
      >
        {currentSession.cwd}
      </TooltipContent>
    </Tooltip>
  ) : null;
  return (
    <TooltipProvider delayDuration={300}>
      <header
        aria-label="Capture context"
        className="shrink-0 border-b border-border bg-muted/10 px-3 py-2 sm:px-4"
      >
        {/* One row on wide screens; on narrow ones the details wrap under the name. */}
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 md:flex-nowrap">
          <div className="flex min-w-0 flex-1 items-center gap-2 md:flex-none">
            <div className="min-w-0 flex-1 md:max-w-64 md:flex-none">
              {sessionPicker ?? (
                // Same box as the session switcher, so the name sits in one
                // place whether or not the receiver has sessions.
                <div className="flex h-8 w-fit min-w-0 max-w-full items-center gap-2 rounded-md border border-border px-2.5">
                  <Radio
                    className="size-4 shrink-0 text-muted-foreground"
                    aria-hidden="true"
                  />
                  <h2 className="truncate text-sm font-medium">
                    {currentSession?.label ??
                      (endpoint?.kind === "remote"
                        ? "Remote capture"
                        : "Local capture")}
                  </h2>
                </div>
              )}
            </div>
            <Badge
              variant={tone}
              className="shrink-0 px-1.5 py-0 text-[11px] font-normal"
            >
              <output aria-label="Capture state">{state}</output>
            </Badge>
          </div>
          <div className="order-last flex w-full min-w-0 items-center gap-x-3 overflow-hidden whitespace-nowrap text-xs text-muted-foreground md:order-none md:w-auto md:flex-1">
            {folder}
            {/* The badge already says a capture is live or saved, so the
                connection only shows when something is wrong. */}
            <span
              className={
                connection === "connected" || connection === "closed"
                  ? "sr-only"
                  : "shrink-0"
              }
            >
              {connectionText}
            </span>
            {receiverLabel ? (
              <span
                className="hidden min-w-0 truncate lg:inline"
                title={receiverLabel}
              >
                {receiverLabel}
              </span>
            ) : null}
            {received ? (
              <span className="shrink-0">
                Last received{" "}
                <time
                  dateTime={received.toISOString()}
                  title={received.toLocaleString()}
                >
                  {formatTimeAgo(received.getTime(), now)}
                </time>
              </span>
            ) : null}
            {savedUntil ? (
              <span className="min-w-0 truncate">
                Saved until{" "}
                <time
                  dateTime={savedUntil.toISOString()}
                  title={savedUntil.toLocaleString()}
                >
                  {savedUntil.toDateString() === new Date(now).toDateString()
                    ? savedUntil.toLocaleTimeString(undefined, {
                        hour: "numeric",
                        minute: "2-digit",
                      })
                    : savedUntil.toLocaleString()}
                </time>
              </span>
            ) : null}
            {expired ? (
              <span className="min-w-0 truncate">
                Events already loaded in this tab remain available.
              </span>
            ) : null}
          </div>
          {canReload || actions ? (
            <div className="ml-auto flex shrink-0 items-center gap-1">
              {canReload ? (
                connection === "failed" ? (
                  // Reconnecting is the next step, so it keeps its label.
                  <Button
                    type="button"
                    variant="ghost"
                    className="h-8 shrink-0 px-2 text-xs"
                    disabled={isReloading || expired}
                    aria-busy={isReloading}
                    onClick={onReload}
                  >
                    {reloadIcon}
                    Reconnect
                  </Button>
                ) : (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label="Reload capture"
                        className="size-8 shrink-0 text-muted-foreground"
                        disabled={isReloading || expired}
                        aria-busy={isReloading}
                        onClick={onReload}
                      >
                        {reloadIcon}
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent side="bottom">
                      Reload capture
                    </TooltipContent>
                  </Tooltip>
                )
              ) : null}
              {actions ? (
                <div className="hidden items-center border-l border-border pl-1 md:flex">
                  {actions}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </header>
    </TooltipProvider>
  );
}
