import { Check, Copy, LoaderCircle, Radio } from "lucide-react";
import { type FormEvent, useId } from "react";
import { useCopyToClipboard } from "@uidotdev/usehooks";
import { Button } from "./ui/button.tsx";
import { Input } from "./ui/input.tsx";

export type ConnectionFormProps = {
  endpoint: string;
  error?: string | undefined;
  isConnecting: boolean;
  onConnect: () => void;
  onEndpointChange: (value: string) => void;
};

/** Shared receiver entry for the landing and modal. */
export function ConnectionForm({
  endpoint,
  error,
  isConnecting,
  onConnect,
  onEndpointChange,
}: ConnectionFormProps) {
  const inputId = useId();
  const errorId = useId();
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!isConnecting) onConnect();
  };
  return (
    <div className="space-y-4">
      <form onSubmit={submit} className="space-y-2">
        <label htmlFor={inputId} className="text-sm font-medium">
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
        <p className="text-xs leading-5 text-muted-foreground">
          Paste a local /stream address or an HTTPS stream URL.
        </p>
      </form>
    </div>
  );
}

export type ConnectionLandingProps = ConnectionFormProps & {
  phase: "probing" | "failed" | "editing";
};

/** A focused landing when no captured events are available to inspect. */
export function ConnectionLanding({ phase, ...form }: ConnectionLandingProps) {
  const titleId = useId();
  const isProbing = phase === "probing";
  const [copied, copyToClipboard] = useCopyToClipboard();
  const command = "sentry local run --session web --open -- <your dev command>";
  return (
    <section
      aria-labelledby={titleId}
      className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto bg-muted/10 px-4 py-8 sm:p-8"
    >
      <div className="my-auto w-full max-w-lg space-y-6 rounded-xl border bg-card p-5 shadow-sm sm:p-7">
        <div className="flex items-start gap-3">
          <div
            role={isProbing ? "status" : undefined}
            aria-label={isProbing ? "Checking receiver" : undefined}
            className="relative mt-0.5 flex size-5 shrink-0 items-center justify-center"
          >
            {isProbing ? (
              <span className="absolute -inset-1 rounded-full border-2 border-primary/15 border-r-primary/50 border-t-primary motion-safe:animate-[spin_1.1s_linear_infinite] motion-reduce:animate-none" />
            ) : null}
            <Radio
              className={`size-5 ${isProbing ? "text-primary" : "text-muted-foreground"}`}
              aria-hidden="true"
            />
          </div>
          <div>
            <h2 id={titleId} className="text-lg font-semibold tracking-tight">
              {isProbing ? "Connecting to receiver" : "Capture a local session"}
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">
              {isProbing
                ? "Establishing a connection…"
                : "Inspect events from your local development sessions."}
            </p>
          </div>
        </div>
        <div className="space-y-3">
          <p className="text-sm leading-relaxed text-muted-foreground">
            Run this in your project to start capturing and open the viewer.
            Replace {"<your dev command>"} with your app’s development command.
          </p>
          <code className="block break-words rounded-md bg-muted p-3 font-mono text-xs leading-relaxed">
            {command}
          </code>
          <Button
            type="button"
            className="w-full"
            aria-label="Copy local run command"
            onClick={() => {
              void copyToClipboard(command);
            }}
          >
            {copied === command ? (
              <Check className="size-4" aria-hidden="true" />
            ) : (
              <Copy className="size-4" aria-hidden="true" />
            )}
            {copied === command ? "Copied" : "Copy command"}
          </Button>
        </div>
        <section
          className="space-y-4 border-t pt-5"
          aria-label="Connect an existing receiver"
        >
          <h3 className="text-sm font-medium">Connect an existing receiver</h3>
          <ConnectionForm {...form} />
        </section>
      </div>
    </section>
  );
}
