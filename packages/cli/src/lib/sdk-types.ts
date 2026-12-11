/**
 * Shared types for the SDK layer.
 *
 * Lives in `lib/` so both `index.ts` (public API) and `sdk-invoke.ts`
 * (internal) can import without circular dependencies.
 *
 * @module
 */

import { redactCredentialText } from "./credential-redaction.js";

/** Options for programmatic CLI invocation. */
export type SentryOptions = {
  /**
   * Auth token override. When omitted, falls back to stored credentials from
   * `sentry auth login`, then the `SENTRY_AUTH_TOKEN` or `SENTRY_TOKEN`
   * environment variables (set `SENTRY_FORCE_ENV_TOKEN=1` to prefer them).
   */
  token?: string;

  /**
   * Sentry instance URL for self-hosted installations.
   * Defaults to `sentry.io`. Accepts with or without protocol
   * (e.g., `"sentry.example.com"` or `"https://sentry.example.com"`).
   */
  url?: string;

  /**
   * Default organization slug. When set, commands that need an org
   * will use this instead of requiring it on every call.
   */
  org?: string;

  /**
   * Default project slug. When set, commands that need a project
   * will use this instead of requiring it on every call.
   */
  project?: string;

  /**
   * Treat `org` and `project` as a limit, not only as defaults (default
   * `true`). A command then refuses an issue, event, trace or replay
   * outside them, including one named by an ID that says nothing about its
   * project (a numeric issue ID, an event ID, a share link, `@latest`). Has
   * no effect without `org`. Set `false` to use `org` and `project` only as
   * defaults.
   */
  limitToTarget?: boolean;

  /**
   * Return human-readable text instead of parsed JSON.
   * When `true`, the `run()` function returns a `string` instead of a parsed object.
   */
  text?: boolean;

  /**
   * Working directory for this invocation.
   * Affects DSN auto-detection and project root resolution.
   * Defaults to `process.cwd()`.
   */
  cwd?: string;

  /**
   * Extra HTTP headers to send with every request to a self-hosted Sentry
   * instance, for reverse proxies that require them (e.g., Google IAP,
   * Cloudflare Access). Same rules as `SENTRY_CUSTOM_HEADERS`, which this
   * option replaces when set (even when empty); ignored when targeting sentry.io.
   */
  headers?: Record<string, string>;

  /**
   * Set `false` to run commands without the CLI's telemetry. The CLI's
   * telemetry initializes `@sentry/node` for each call, which replaces a
   * Sentry client the host application set up (the MCP server's).
   */
  telemetry?: boolean;

  /**
   * Environment variables each invocation starts from, before the options
   * above are applied. Defaults to `process.env`. Pass `{}` on a server whose
   * `process.env` holds its own settings (such as a `SENTRY_DSN`) that must not
   * change how commands resolve their target.
   */
  env?: Readonly<Record<string, string | undefined>>;

  /**
   * Write local state, as the CLI does (default `false`). When off, calls
   * still read what the CLI stored in `cli.db` (logins, defaults, cached
   * lookups) and `.sentryclirc` files, but write nothing: no `cli.db` writes
   * (and no `cli.db` is created), no response cache, and no version check.
   * List commands then reject `cursor: "next"` and `"prev"`; pass the
   * `nextCursor` of the previous result instead.
   */
  persist?: boolean;

  /**
   * Abort signal for cancelling streaming commands.
   * When aborted, streaming iterables stop on the next poll cycle.
   * Consumer `break` in `for await...of` also triggers abort automatically.
   * Has no effect on non-streaming (Promise-based) commands.
   */
  signal?: AbortSignal;
};

/**
 * Error thrown when a CLI command exits with a non-zero code.
 *
 * Wraps the stderr output and exit code for programmatic error handling.
 */
export class SentryError extends Error {
  /** CLI exit code (non-zero). */
  readonly exitCode: number;

  /** Captured stderr output with recognizable credentials redacted. */
  readonly stderr: string;

  constructor(message: string, exitCode: number, stderr: string) {
    super(redactCredentialText(message));
    this.name = "SentryError";
    this.exitCode = exitCode;
    this.stderr = redactCredentialText(stderr);
  }
}
