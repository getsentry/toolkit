/**
 * Output schemas of the `sentry trial` commands.
 */

import {
  boolean,
  description,
  type InferOutput,
  nullable,
  number,
  object,
  optional,
  picklist,
  pipe,
  string,
} from "valibot";
import { ProductTrialSchema } from "../types/sentry.js";

const { category, isStarted, lengthDays, startDate, endDate } =
  ProductTrialSchema.pipe[0].entries;

/**
 * JSON output of `trial list`, one per trial: the API trial's fields plus the
 * ones the CLI derives (name, status, daysRemaining).
 */
export const TrialListEntrySchema = object({
  name: pipe(
    string(),
    description('CLI trial name (e.g. seer), or "plan" for the plan trial'),
  ),
  category,
  status: pipe(
    picklist(["available", "active", "expired"]),
    description("Trial status"),
  ),
  daysRemaining: pipe(
    nullable(number()),
    description("Days left on an active trial"),
  ),
  isStarted,
  lengthDays,
  startDate,
  endDate,
});

/** JSON output of one trial of `trial list`. */
export type TrialListEntryOutput = InferOutput<typeof TrialListEntrySchema>;

/**
 * `trial start`: the started trial. For the plan trial it writes the
 * upgrade page's `url` and `qr` first, then the trial with `opened`.
 */
export const TrialStartOutputSchema = object({
  name: pipe(optional(string()), description("Trial name")),
  category: pipe(optional(string()), description("Trial category")),
  organization: pipe(optional(string()), description("Organization slug")),
  lengthDays: pipe(
    optional(nullable(number())),
    description("Trial length in days"),
  ),
  started: pipe(optional(boolean()), description("Whether the trial started")),
  url: pipe(
    optional(string()),
    description("Plan trial: the page that starts it"),
  ),
  qr: pipe(optional(string()), description("Plan trial: QR code of url")),
  opened: pipe(
    optional(boolean()),
    description("Plan trial: whether the page was opened in a browser"),
  ),
});
