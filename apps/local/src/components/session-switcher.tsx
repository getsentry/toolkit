import { useEffect, useState } from "react";
import { Check, ChevronsUpDown, Layers3, RefreshCw } from "lucide-react";
import { Button } from "./ui/button.tsx";
import { Badge } from "./ui/badge.tsx";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "./ui/command.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover.tsx";
import { shortPath } from "../lib/presentation.ts";
import {
  parseViewerSessions,
  type ViewerSession,
} from "../lib/session-directory.ts";
import { LOCAL_SESSIONS_EVENT } from "../../../../packages/cli/src/commands/local/viewer-protocol.ts";

/** A read-only directory remains independent of the selected telemetry stream. */
export function SessionSwitcher({
  directoryUrl,
  streamUrl,
  onSelect,
  selectInitialSession = false,
  preferredSessionId,
  onPreferredSessionMissing,
  notice,
  refreshKey,
  onRetainedSession,
  onCurrentSessionChange,
  showState = true,
}: {
  selectInitialSession?: boolean;
  /** The session to select first when it is in the directory. */
  preferredSessionId?: string | undefined;
  /** Called with the session opened instead when the preferred one is gone. */
  onPreferredSessionMissing?: (fallback: ViewerSession) => void;
  notice?: string | undefined;
  onCurrentSessionChange?: (session: ViewerSession | undefined) => void;
  showState?: boolean;
  refreshKey?: string | undefined;
  onRetainedSession?: (streamUrl: string) => void;
  directoryUrl: string;
  streamUrl: string;
  onSelect: (streamUrl: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [sessions, setSessions] = useState<ViewerSession[]>([]);
  const [error, setError] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const show = (value: unknown) => {
      setSessions(parseViewerSessions(value, directoryUrl));
      setLoaded(true);
      setError(false);
    };
    // The daemon's /stream sends the list on connect and after every change.
    const source = new EventSource(directoryUrl);
    source.addEventListener(LOCAL_SESSIONS_EVENT, (event) => {
      try {
        show(JSON.parse((event as MessageEvent<string>).data));
      } catch {
        setError(true);
      }
    });
    source.addEventListener("error", () => setError(true));
    return () => source.close();
  }, [directoryUrl, refresh, refreshKey]);
  useEffect(() => {
    // Only the daemon-wide /stream entry point selects an initial run. Expiring
    // or closing a selected scoped session must never silently change feeds.
    if (!selectInitialSession || !sessions[0]) return;
    const preferred = sessions.find(
      (session) => session.id === preferredSessionId,
    );
    onSelect((preferred ?? sessions[0]).streamUrl);
    if (preferredSessionId && !preferred)
      onPreferredSessionMissing?.(sessions[0]);
  }, [
    selectInitialSession,
    preferredSessionId,
    sessions,
    onSelect,
    onPreferredSessionMissing,
  ]);
  const current = sessions.find((s) => s.streamUrl === streamUrl);
  useEffect(() => {
    onCurrentSessionChange?.(current);
  }, [current, onCurrentSessionChange]);
  useEffect(() => {
    if (current?.state === "retained") onRetainedSession?.(streamUrl);
  }, [current?.state, streamUrl, onRetainedSession]);
  return (
    <section
      aria-label="Local sessions"
      className="flex min-w-0 shrink-0 flex-wrap items-center gap-2"
    >
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            variant="outline"
            // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role, jsx-a11y/role-has-required-aria-props -- a select-only combobox button; Radix's PopoverTrigger sets aria-controls while open
            role="combobox"
            aria-label="Session"
            aria-expanded={open}
            className="h-9 min-w-0 flex-1 justify-between gap-2 px-2.5 sm:max-w-72"
          >
            <Layers3
              className="size-4 shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
            <span className="min-w-0 flex-1 truncate text-left">
              {current?.label ?? "Choose session"}
            </span>
            {current && showState ? (
              <Badge
                variant={current.state === "open" ? "success" : "default"}
                className="shrink-0 px-1.5 py-0 text-[10px] font-normal"
              >
                {current.state === "open" ? "Capturing" : "Saved"}
              </Badge>
            ) : null}
            <ChevronsUpDown
              className="size-3.5 shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          collisionPadding={12}
          aria-label="Switch session"
          className="w-[26rem] max-w-[calc(100vw-1.5rem)] overflow-hidden p-0"
        >
          <Command label="Search sessions">
            <CommandInput
              aria-label="Search sessions"
              placeholder="Search sessions…"
            />
            <CommandList className="max-h-80">
              <CommandEmpty>
                {error
                  ? "Sessions unavailable."
                  : !loaded
                    ? "Loading sessions…"
                    : sessions.length
                      ? "No matching sessions."
                      : "No sessions available."}
              </CommandEmpty>
              {(["open", "retained"] as const).map((state) => {
                const entries = sessions.filter(
                  (session) => session.state === state,
                );
                return entries.length ? (
                  <CommandGroup
                    key={state}
                    heading={state === "open" ? "Capturing" : "Saved"}
                  >
                    {entries.map((session) => (
                      <CommandItem
                        key={session.id}
                        aria-label={`${session.label} · ${state === "open" ? "Capturing" : "Saved"} · ${session.cwd} · ${session.id.slice(-8)}`}
                        value={`${session.id} ${session.label} ${session.cwd}`}
                        title={`${session.cwd}\nSession ${session.id}`}
                        className="min-w-0 gap-3 px-2.5 py-2.5"
                        onSelect={() => {
                          if (session.streamUrl !== streamUrl)
                            onSelect(session.streamUrl);
                          setOpen(false);
                        }}
                      >
                        <span
                          className={`size-1.5 shrink-0 rounded-full ${state === "open" ? "bg-emerald-500" : "bg-muted-foreground/50"}`}
                          aria-hidden="true"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-medium">
                            {session.label}
                          </div>
                          <div className="truncate font-mono text-xs text-muted-foreground">
                            {shortPath(session.cwd)}
                          </div>
                        </div>
                        <Check
                          className={`size-4 shrink-0 ${current?.id === session.id ? "text-primary opacity-100" : "opacity-0"}`}
                          aria-hidden="true"
                        />
                      </CommandItem>
                    ))}
                  </CommandGroup>
                ) : null;
              })}
            </CommandList>
          </Command>
          <div className="flex items-center gap-2 border-t border-border py-1 pl-3 pr-1 text-[11px] text-muted-foreground">
            <span className="flex-1">
              {sessions.length} {sessions.length === 1 ? "session" : "sessions"}{" "}
              on this receiver
            </span>
            <Button
              type="button"
              variant="ghost"
              aria-label="Refresh sessions"
              className="h-7 gap-1.5 px-2 text-[11px] text-muted-foreground"
              onClick={() => setRefresh((value) => value + 1)}
            >
              <RefreshCw className="size-3" aria-hidden="true" />
              Refresh
            </Button>
          </div>
        </PopoverContent>
      </Popover>
      {notice ? (
        <output className="block w-full text-xs text-muted-foreground">
          {notice}
        </output>
      ) : null}
      {error ? (
        <output className="block w-full text-xs text-muted-foreground">
          Could not refresh sessions. Your current feed is still available.
        </output>
      ) : null}
    </section>
  );
}
