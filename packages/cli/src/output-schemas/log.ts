/**
 * Output schemas of the `sentry log` commands.
 */

// Also validates the logs API response at runtime, so it stays in
// `types/sentry.ts`.
export { SentryLogSchema } from "../types/sentry.js";

export { DetailedSentryLogSchema } from "../types/sentry.js";
