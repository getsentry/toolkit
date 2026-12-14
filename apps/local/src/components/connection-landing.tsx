import {
  Check,
  Copy,
  History,
  LoaderCircle,
  Radio,
  RotateCw,
  ShieldAlert,
  X,
} from "lucide-react";
import { type FormEvent, type ReactNode, useId } from "react";
import { useCopyToClipboard } from "@uidotdev/usehooks";
import { Button } from "./ui/button.tsx";
import { Input } from "./ui/input.tsx";
import {
  requestLoopbackAccess,
  useLoopbackPermission,
} from "@/lib/loopback-permission.ts";

export type ConnectionFormProps = {
  endpoint: string;
  error?: string | undefined;
  isConnecting: boolean;
  onConnect: () => void;
  onEndpointChange: (value: string) => void;
  recentReceivers: string[];
  onSelectRecent: (url: string) => void;
  onForgetRecent: (url: string) => void;
};

/** Shared receiver entry and recent receivers for the landing and modal. */
export function ConnectionForm({
  endpoint,
  error,
  isConnecting,
  onConnect,
  onEndpointChange,
  recentReceivers,
  onSelectRecent,
  onForgetRecent,
}: ConnectionFormProps) {
  const inputId = useId();
  const errorId = useId();
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!isConnecting) onConnect();
  };
  return (
    <div className="min-w-0 space-y-4">
      <form onSubmit={submit} className="space-y-2">
        <label htmlFor={inputId} className="sr-only">
          Receiver endpoint
        </label>
        <div className="flex gap-2">
          <Input
            id={inputId}
            type="url"
            required
            value={endpoint}
            aria-invalid={Boolean(error)}
            aria-describedby={error ? errorId : undefined}
            onChange={(event) => onEndpointChange(event.target.value)}
            className="min-w-0 flex-1 font-mono"
            placeholder="http://localhost:8969/stream"
          />
          <Button
            type="submit"
            disabled={isConnecting}
            aria-busy={isConnecting}
            aria-label={isConnecting ? "Connecting to receiver" : "Connect"}
          >
            {isConnecting ? (
              <LoaderCircle
                className="size-4 animate-spin motion-reduce:animate-none"
                aria-hidden="true"
              />
            ) : null}
            {isConnecting ? "Connecting" : "Connect"}
          </Button>
        </div>
        {error ? (
          <p
            id={errorId}
            role="alert"
            aria-label="Receiver connection error"
            className="text-sm text-destructive"
          >
            {error}
          </p>
        ) : null}
      </form>
      {recentReceivers.length ? (
        <RecentReceivers
          receivers={recentReceivers}
          disabled={isConnecting}
          onSelect={onSelectRecent}
          onForget={onForgetRecent}
        />
      ) : null}
    </div>
  );
}

function RecentReceivers({
  receivers,
  disabled,
  onSelect,
  onForget,
}: {
  receivers: string[];
  disabled: boolean;
  onSelect: (url: string) => void;
  onForget: (url: string) => void;
}) {
  const titleId = useId();
  return (
    <section aria-labelledby={titleId} className="space-y-1.5">
      <h3
        id={titleId}
        className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground"
      >
        <History className="size-3.5" aria-hidden="true" />
        Recent receivers
      </h3>
      <ul className="divide-y overflow-hidden rounded-md border">
        {receivers.map((url) => (
          <li key={url} className="flex min-w-0 items-center">
            <button
              type="button"
              disabled={disabled}
              title={url}
              aria-label={`Connect to ${url}`}
              onClick={() => onSelect(url)}
              className="flex min-h-11 min-w-0 flex-1 items-center gap-2 px-3 text-left font-mono text-xs outline-none hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:pointer-events-none disabled:opacity-50 sm:min-h-9"
            >
              <Radio
                className="size-3.5 shrink-0 text-muted-foreground"
                aria-hidden="true"
              />
              <span className="truncate">{url}</span>
            </button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              title="Forget receiver"
              aria-label={`Forget ${url}`}
              onClick={() => onForget(url)}
              className="size-11 shrink-0 rounded-none text-muted-foreground sm:size-9"
            >
              <X className="size-3.5" aria-hidden="true" />
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * Ask for Chrome's local network permission when this page can't reach
 * localhost yet. Shown until the user allows it, including after a "Block".
 */
export function LoopbackPermissionCard({ endpoint }: { endpoint: string }) {
  const titleId = useId();
  const permission = useLoopbackPermission();
  if (permission !== "prompt" && permission !== "denied") return null;
  const denied = permission === "denied";
  return (
    <section
      aria-labelledby={titleId}
      className="space-y-3 rounded-lg border border-amber-500/40 bg-amber-500/10 p-4"
    >
      <div className="flex items-start gap-3">
        <ShieldAlert
          className="mt-0.5 size-5 shrink-0 text-amber-600 dark:text-amber-400"
          aria-hidden="true"
        />
        <div className="space-y-1">
          <h3 id={titleId} className="text-sm font-semibold">
            {denied
              ? "Your browser is blocking localhost"
              : "Allow access to localhost"}
          </h3>
          <p className="text-sm leading-relaxed text-muted-foreground">
            {denied
              ? "This page needs local network access to read events from your receiver. Click the icon left of the address bar, turn on Local network access, then reload."
              : "Your browser asks before a website can reach your computer. Allow local network access so this page can read events from your receiver."}
          </p>
        </div>
      </div>
      <Button
        type="button"
        className="w-full"
        onClick={() =>
          denied ? window.location.reload() : requestLoopbackAccess(endpoint)
        }
      >
        {denied ? (
          <RotateCw className="size-4" aria-hidden="true" />
        ) : (
          <ShieldAlert className="size-4" aria-hidden="true" />
        )}
        {denied ? "Reload page" : "Allow access"}
      </Button>
    </section>
  );
}

export type ConnectionLandingProps = ConnectionFormProps & {
  phase: "probing" | "failed" | "editing";
};

const RUN_ARGS = "local run --session web --open";
const NPX_COMMAND = `npx sentry@latest ${RUN_ARGS}`;
const RUN_COMMAND = `sentry ${RUN_ARGS}`;

/** A focused landing when no captured events are available to inspect. */
export function ConnectionLanding({ phase, ...form }: ConnectionLandingProps) {
  const titleId = useId();
  const isProbing = phase === "probing";
  const [copied, copyToClipboard] = useCopyToClipboard();
  return (
    <section
      aria-labelledby={titleId}
      className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto bg-muted/10 px-4 py-8 sm:p-8"
    >
      <div className="my-auto w-full max-w-lg space-y-6 rounded-xl border bg-card p-5 shadow-sm sm:p-7">
        <LoopbackPermissionCard endpoint={form.endpoint} />
        <div>
          <div className="flex items-center gap-3">
            <div
              role={isProbing ? "status" : undefined}
              aria-label={isProbing ? "Checking receiver" : undefined}
              className="relative flex size-5 shrink-0 items-center justify-center"
            >
              {isProbing ? (
                <span className="absolute -inset-1 rounded-full border-2 border-primary/15 border-r-primary/50 border-t-primary motion-safe:animate-[spin_1.1s_linear_infinite] motion-reduce:animate-none" />
              ) : null}
              <Radio
                className={`size-5 ${isProbing ? "text-primary" : "text-muted-foreground"}`}
                aria-hidden="true"
              />
            </div>
            <h2 id={titleId} className="text-lg font-semibold tracking-tight">
              {isProbing ? "Connecting to receiver" : "Capture a local session"}
            </h2>
          </div>
          <p className="mt-2 text-sm text-muted-foreground">
            {isProbing
              ? "Establishing a connection…"
              : "See the errors, traces, and logs your app sends while you develop."}
          </p>
        </div>
        <LandingStep title="Start your app">
          <CommandLine
            command={NPX_COMMAND}
            copied={copied}
            onCopy={copyToClipboard}
            copyLabel="Copy npx local run command"
          />
          <p className="text-xs text-muted-foreground">
            With{" "}
            <a
              className="text-primary underline"
              href="https://cli.sentry.dev/"
              target="_blank"
              rel="noreferrer"
            >
              Sentry CLI
            </a>{" "}
            installed:
          </p>
          <CommandLine
            command={RUN_COMMAND}
            copied={copied}
            onCopy={copyToClipboard}
            copyLabel="Copy local run command"
          />
          <p className="text-xs leading-5 text-muted-foreground">
            Run it in your project. It finds your dev command and opens this
            page. Add{" "}
            <code className="font-mono whitespace-nowrap">
              -- &lt;command&gt;
            </code>{" "}
            to pick it yourself.
          </p>
        </LandingStep>
        <div
          aria-hidden="true"
          className="flex items-center gap-3 text-xs text-muted-foreground"
        >
          <span className="h-px flex-1 bg-border" />
          or
          <span className="h-px flex-1 bg-border" />
        </div>
        <LandingStep title="Connect to a running app">
          <ConnectionForm {...form} />
        </LandingStep>
      </div>
    </section>
  );
}

function CommandLine({
  command,
  copied,
  copyLabel,
  onCopy,
}: {
  command: string;
  copied: string | null;
  copyLabel: string;
  onCopy: (text: string) => Promise<void>;
}) {
  const isCopied = copied === command;
  return (
    <div className="flex items-center gap-1 rounded-md bg-muted py-1 pr-1 pl-3">
      <code className="min-w-0 flex-1 overflow-x-auto py-1.5 font-mono text-xs whitespace-nowrap">
        <span className="text-muted-foreground select-none">$ </span>
        {command}
      </code>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-8"
        aria-label={isCopied ? "Copied" : copyLabel}
        onClick={() => {
          void onCopy(command);
        }}
      >
        {isCopied ? (
          <Check className="size-4" aria-hidden="true" />
        ) : (
          <Copy className="size-4" aria-hidden="true" />
        )}
      </Button>
    </div>
  );
}

function LandingStep({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <section className="space-y-2">
      <h3 className="text-sm font-medium">{title}</h3>
      {children}
    </section>
  );
}
