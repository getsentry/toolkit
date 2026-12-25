/**
 * The Sentry server that holds an organization.
 *
 * Almost every organization is on the configured server, SaaS or self-hosted,
 * which {@link SENTRY} describes. A built-in server is one the CLI knows by
 * its organization instead of by URL and login. `@local`, Sentry Local, is the
 * only one (`local-server.ts`).
 *
 * Code that depends on the server reads one of these fields through
 * {@link serverOf}, so what a built-in server does differently is written once,
 * where it is defined, and no command checks for one by name.
 */

import type { ResolutionError } from "./errors.js";
import { LOCAL_ORG, LOCAL_SERVER } from "./local-server.js";

/** What a request asked for that the server doesn't have. */
export type MissingResource =
  | { readonly kind: "project"; readonly project: string }
  | {
      readonly kind: "event";
      readonly id: string;
      readonly project?: string | undefined;
    }
  /** `argument` is the issue as typed, such as `@local/12`. */
  | { readonly kind: "issue"; readonly argument: string }
  /** No issue at all to choose from. */
  | {
      readonly kind: "selector";
      readonly selector: string;
      readonly project?: string | undefined;
    };

export type OrgServer = {
  /** Base URL of the API. Absent: the organization's region is looked up. */
  readonly resolveUrl?: () => Promise<string>;
  /** Base URL of web pages, after {@link resolveUrl}. Absent: the configured one. */
  readonly webUrl?: () => string;
  /** Whether its projects have the numeric IDs that searches select them by. */
  readonly numericProjectIds: boolean;
  /** Whether `<org>/`, without a project, is enough to read telemetry. */
  readonly projectOptional: boolean;
  /**
   * Whether logs become readable in the order of their timestamps, so a poll
   * can ask for those after the last one it saw.
   */
  readonly logsInOrder: boolean;
  /** Whether an event it doesn't have may be in another organization. */
  readonly sharesEvents: boolean;
  /** Whether issues have Sentry's short IDs and can be explained by Seer. */
  readonly sentryIssues: boolean;
  /** What to know about the issues it returns, for a hint. */
  readonly issuesNote?: string;
  /**
   * Set when it computes no aggregates: plain fields to suggest instead, by
   * dataset.
   */
  readonly plainFields?: Readonly<Record<string, readonly string[]>>;
  /**
   * The error for a resource it doesn't have, when Sentry's advice, such as
   * `project list`, doesn't apply.
   */
  readonly missing?: (
    org: string,
    resource: MissingResource,
  ) => ResolutionError;
};

/** SaaS or self-hosted Sentry. */
const SENTRY: OrgServer = {
  numericProjectIds: true,
  projectOptional: false,
  logsInOrder: true,
  sharesEvents: true,
  sentryIssues: true,
};

/** Servers the CLI knows by organization. */
const BUILT_IN: ReadonlyMap<string, OrgServer> = new Map([
  [LOCAL_ORG, LOCAL_SERVER],
]);

/** The server that holds an organization. */
export function serverOf(org: string | null | undefined): OrgServer {
  return (org && BUILT_IN.get(org)) || SENTRY;
}
