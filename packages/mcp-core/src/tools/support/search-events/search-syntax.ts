import type { PublicEventsDataset } from "../../../utils/events-datasets";

/** Where callers learn the search syntax: operators, OR, wildcards, regex. */
const SEARCH_SYNTAX_DOCS_URL = "https://docs.sentry.io/concepts/search/";

/**
 * Tool descriptions point at the docs instead of teaching the syntax inline,
 * which keeps tools/list small. Dashboard widget queries share it.
 */
export const SEARCH_SYNTAX_POINTER = `The query uses Sentry search syntax (${SEARCH_SYNTAX_DOCS_URL}) and runs as written`;

export const EVENT_SEARCH_SYNTAX_POINTER = `${SEARCH_SYNTAX_POINTER}; a rejected or empty search suggests a fix.`;

/** Issue search has no AND, OR, or parentheses. */
export const ISSUE_SEARCH_SYNTAX_POINTER = `The query uses Sentry issue search syntax (${SEARCH_SYNTAX_DOCS_URL}), with no OR or parentheses, and runs as written; a rejected search suggests a fix.`;

/** The `query` param description for the event search tools. */
export const EVENT_QUERY_DESCRIPTION =
  "Sentry search syntax, run as written. Put environment, release, and other filters here.";

/** The `query` param description for search_issues. */
export const ISSUE_QUERY_DESCRIPTION =
  "Sentry issue search syntax, run as written, e.g. `is:unresolved level:error firstSeen:-24h assigned:me`.";

/** The `query` param description for search_issue_events. */
export const ISSUE_EVENT_QUERY_DESCRIPTION =
  "Sentry event search syntax, run as written, e.g. `environment:production release:1.0.0 user.email:alice@example.com`.";

/**
 * The rest teaches the suggestion agent the syntax it writes in. Only its
 * prompt uses this text, so it does not count toward tools/list tokens.
 */
export const EVENT_SEARCH_SYNTAX =
  'Sentry search syntax: `key:value`, `!key:value`, `key:>10`, `key:[a,b]`, `key:*part*`, `"phrase"`, `has:key`, `(a OR b)`.';

const TIME =
  "`period` sets relative time; `timestamp:>=2025-01-01` sets absolute bounds.";
const FIND_KEYS = "Look up keys with search_attributes.";

/** Per dataset: what bare words match, how to bound time, and examples. */
export const EVENT_QUERY_DESCRIPTIONS: Record<PublicEventsDataset, string> = {
  errors: `Bare words match the error message. ${TIME} E.g. \`level:error environment:production\`, \`error.type:TypeError release:1.2.3\`, \`transaction:/api/checkout\`.`,
  logs: `Bare words match the log message. ${TIME} ${FIND_KEYS} E.g. \`severity:[error,fatal]\`, \`message:"*timeout*"\`, regex \`message://took \\d+ms//\`.`,
  spans: `Bare words match the span description. ${TIME} ${FIND_KEYS} E.g. \`span.op:db span.duration:>500ms\`, \`transaction:"GET /api/users"\`, \`has:gen_ai.request.model\`.`,
  metrics: `Metrics have no free text; filter by key. ${TIME} ${FIND_KEYS} E.g. \`metric.name:http.request.duration\`, \`environment:production release:1.2.3\`.`,
  profiles: `Bare words match the transaction name. ${TIME} E.g. \`transaction:/api/checkout release:1.2.3\`, \`environment:production platform.name:python\`.`,
};
