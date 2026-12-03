import type { PublicEventsDataset } from "../../../utils/events-datasets";

/**
 * Sentry search syntax that callers write, shared by the search tool
 * descriptions, their `query` param descriptions, and the suggestion agent
 * prompts, so callers and the agent learn the same syntax from one place.
 * Each string counts toward `tools/list` tokens, so keep them tight.
 */

/** Operators for event search, in each event search tool's description. */
export const EVENT_SEARCH_SYNTAX =
  'Queries use Sentry search syntax, run as written: `key:value`, `!key:value`, `key:>10`, `key:[a,b]`, `key:*part*`, `"phrase"`, `has:key`, `(a OR b)`. A rejected or empty search suggests a fix.';

/** Operators for issue search, which has no AND, OR, or parentheses. */
export const ISSUE_SEARCH_SYNTAX =
  "The query uses Sentry issue search syntax, run as written: `key:value`, `!key:value`, `key:>10`, `key:[a,b]`, `has:key`; terms are ANDed, with no OR or parentheses. A rejected or empty search suggests a fix.";

const TIME =
  "`period` sets relative time; `timestamp:>=2025-01-01` sets absolute bounds.";
const FIND_KEYS = "Look up keys with search_attributes.";

/**
 * The `query` param description for each dataset: what bare words match, how
 * to bound time, and examples with the most common keys.
 */
export const EVENT_QUERY_DESCRIPTIONS: Record<PublicEventsDataset, string> = {
  errors: `Bare words match the error message. ${TIME} E.g. \`level:error environment:production\`, \`error.type:TypeError release:1.2.3\`, \`transaction:/api/checkout\`.`,
  logs: `Bare words match the log message. ${TIME} ${FIND_KEYS} E.g. \`severity:[error,fatal]\`, \`message:"*timeout*"\`, regex \`message://took \\d+ms//\`.`,
  spans: `Bare words match the span description. ${TIME} ${FIND_KEYS} E.g. \`span.op:db span.duration:>500ms\`, \`transaction:"GET /api/users"\`, \`has:gen_ai.request.model\`.`,
  metrics: `Metrics have no free text; filter by key. ${TIME} ${FIND_KEYS} E.g. \`metric.name:http.request.duration\`, \`environment:production release:1.2.3\`.`,
  profiles: `Bare words match the transaction name. ${TIME} E.g. \`transaction:/api/checkout release:1.2.3\`, \`environment:production platform.name:python\`.`,
};

/** The `query` param description for search_events, which takes any dataset. */
export const MULTI_DATASET_QUERY_DESCRIPTION = `Sentry search syntax for the dataset, run as written: \`key:value\`, \`!key:value\`, \`key:>10\`, \`key:[a,b]\`, \`has:key\`, \`(a OR b)\`. ${TIME} E.g. \`span.op:db span.duration:>500ms\`.`;

/** The `query` param description for search_issues. */
export const ISSUE_QUERY_DESCRIPTION =
  "Bare words match issue text like the title. `period` is the activity window; for first or last seen use `firstSeen:-24h` or `lastSeen:>=2025-01-01`. E.g. `is:unresolved level:error assigned:me`, `release:latest userCount:>100`, `issue.category:feedback`.";

/** The `query` param description for search_issue_events. */
export const ISSUE_EVENT_QUERY_DESCRIPTION =
  "Sentry event search syntax, run as written: `key:value`, `!key:value`, `key:[a,b]`, `has:key`, `(a OR b)`. Bare words match the event message. E.g. `environment:production release:1.0.0`, `user.email:alice@example.com`, `trace:<id>`.";
