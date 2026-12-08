/**
 * Core type system for MCP tools.
 *
 * Defines TypeScript types derived from tool definitions, handler signatures,
 * and server context. Uses advanced TypeScript patterns for type-safe parameter
 * extraction and handler registration.
 */
import type { Skill } from "./skills";

/**
 * Project capabilities indicating what data types the project has
 */
export type ProjectCapabilities = {
  profiles?: boolean;
  replays?: boolean;
  logs?: boolean;
  traces?: boolean;
};

/**
 * Constraints that restrict the MCP session scope
 */
export type Constraints = {
  organizationSlug?: string | null;
  projectSlug?: string | null;
  regionUrl?: string | null;
  projectCapabilities?: ProjectCapabilities | null;
};

/**
 * Tool parameter keys that can be auto-injected from constraints.
 * These are filtered from tool schemas when constraints are active.
 */
export const CONSTRAINT_PARAMETER_KEYS = new Set<string>([
  "organizationSlug",
  "projectSlug",
  "projectSlugOrId", // Alias for projectSlug
  "regionUrl",
]);

export type TransportType = "stdio" | "http";

/**
 * The program serving this MCP session: `cli` for `sentry mcp`, `stdio` for
 * the `@sentry/mcp-server` npm package, and `cloud` for the hosted server at
 * mcp.sentry.dev. `transport` cannot tell `cli` and `stdio` apart, because
 * both serve over stdio. Telemetry reports it as `app.server.distribution`.
 */
export type Distribution = "cli" | "stdio" | "cloud";
export type SentryProtocol = "http" | "https";

/**
 * One upstream Sentry credential a {@link CredentialRouter} hands out.
 */
export type RoutedCredential = {
  /** Stable, non-secret id of the account behind the credential. */
  id: string;
  accessToken: string;
  /**
   * Fetch a fresh token for this same account after an upstream 401. It must
   * never return another account's token. Omitted for credentials that
   * cannot be refreshed.
   */
  refresh?: () => Promise<string>;
};

/**
 * Picks the credential for each tool call, for hosts that hold several
 * logins on the same Sentry server (the CLI's stdio server). The hosted MCP
 * has one grant per session and does not set it.
 */
export type CredentialRouter = {
  /**
   * The credential for a tool call that targets `organizationSlug`, or the
   * default credential when the call targets no organization or the router
   * does not know it.
   */
  resolve(target: {
    organizationSlug: string | null;
  }): Promise<RoutedCredential>;
  /**
   * Every usable credential, the default first, for tools that span
   * organizations (`find_organizations`, `whoami`).
   */
  list(): Promise<RoutedCredential[]>;
};

/** A Sentry Local session, as the daemon reports it. */
export type LocalSessionRecord = {
  id: string;
  label: string;
  /** Working directory of the command that created the session. */
  cwd: string;
  /** `open` while it accepts telemetry, `retained` once closed. */
  state: "open" | "retained";
  /** Epoch milliseconds. */
  createdAt: number;
  /** Epoch milliseconds. */
  lastActivityAt: number;
  /** Epoch milliseconds when a closed session is dropped. */
  expiresAt?: number;
};

/**
 * One decoded entry of a Sentry Local session: an envelope's identity and a
 * summary of its main item. Every summary field is optional.
 */
export type LocalEventRecord = {
  /** Event ID, `<replay_id>:<segment_id>`, or the envelope ID. */
  eventId: string;
  itemTypes: string[];
  /** `error`, `message`, or the main item type, such as `transaction` or `log`. */
  type?: string;
  level?: string;
  title?: string;
  /** ISO 8601 time the SDK recorded it. */
  timestamp?: string;
  traceId?: string;
  /** Logs or spans in a batch. */
  count?: number;
  /** ISO 8601 time the daemon received it. */
  receivedAt?: string;
};

/** A Sentry Local entry with its decoded envelope items. */
export type LocalEventDetailRecord = LocalEventRecord & {
  /** Each item's header type and decoded payload. */
  items: { type: string; payload: Record<string, unknown> }[];
};

export type LocalEventLookup =
  | { status: "found"; event: LocalEventDetailRecord }
  | { status: "not_found" }
  | { status: "session_not_found" }
  /** An event ID prefix matched several events. */
  | { status: "ambiguous"; eventIds: string[] };

/**
 * Reads the telemetry that `sentry local` captured on this machine. Only the
 * CLI's server (`sentry mcp`) provides it, because the daemon's address and
 * control token live in the CLI's config directory.
 */
export type LocalTelemetryReader = {
  /** The command that captures an app's telemetry, such as `sentry local run`. */
  captureCommand: string;
  /** Every session, newest first; empty when no daemon runs. */
  listSessions(): Promise<LocalSessionRecord[]>;
  /**
   * Entries of a session, by ID or name, newest first. Undefined when no
   * session matches.
   */
  listEvents(session: string): Promise<LocalEventRecord[] | undefined>;
  /** One entry of a session, by event ID or a unique prefix of it. */
  getEvent(session: string, eventId: string): Promise<LocalEventLookup>;
};

export type ServerContext = {
  sentryHost?: string;
  sentryProtocol?: SentryProtocol;
  mcpUrl?: string;
  accessToken: string;
  /** DCR-registered client name (freeform, as provided during Dynamic Client Registration) */
  clientName?: string | null;
  /** Bucketed client family (e.g. "claude-code", "cursor") resolved from User-Agent */
  clientFamily?: string | null;
  /** Sanitized MCP request attribution source forwarded to Sentry API requests */
  utmSource?: string | null;
  openaiBaseUrl?: string;
  userId?: string | null;
  userIpAddress?: string | null;
  clientId?: string;
  /** Primary authorization method - granted skills for tool access control */
  grantedSkills?: Set<Skill> | ReadonlySet<Skill>;
  // URL-based session constraints
  constraints: Constraints;
  /** Whether experimental tools are enabled */
  experimentalMode?: boolean;
  /** Tool names available after mode, skill, constraint, and capability filters */
  availableToolNames?: ReadonlySet<string>;
  /** Tool names registered directly in the current MCP tools/list surface */
  directToolNames?: ReadonlySet<string>;
  /** Transport type - affects error message formatting */
  transport?: TransportType;
  /**
   * The program serving this session; see {@link Distribution}. Each entry
   * point sets it. When unset, the session lists only tools that every
   * distribution serves.
   */
  distribution?: Distribution;
  /**
   * Reads `sentry local` telemetry for the tools that serve it. Set only by
   * the CLI distribution.
   */
  localTelemetry?: LocalTelemetryReader;
  /**
   * Invoked when a tool call surfaces an upstream 401. Transports wire this
   * to revoke the MCP grant so the session doesn't keep getting wrapper
   * tokens backed by an upstream token Sentry has already rejected. Hosts
   * that can refresh their credential return the new token, which later tool
   * calls use. Callback errors are swallowed.
   */
  onUpstreamUnauthorized?: () => void | string | Promise<void | string>;
  /**
   * Routes each tool call to the credential that can reach its organization.
   * When set, a call runs with the routed credential's `accessToken`, and an
   * upstream 401 refreshes only that credential. `accessToken` stays the
   * default credential's token.
   */
  credentialRouter?: CredentialRouter;
  /**
   * Aborts when the MCP client cancels the tool call. Set only on a per-call
   * copy of the context (see `withCallSignal`), never on the session context.
   */
  signal?: AbortSignal;
};
