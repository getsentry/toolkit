import { z } from "zod";

/**
 * Zod schemas for the structured stack trace shape. The mappers live in
 * `@sentry/toolkit-core/event-threads`, shared with the CLI's
 * `event view --json`, so both describe frames and threads the same way.
 */

export {
  countFramesOmitted,
  mapStructuredFrame,
  mapStructuredStacktrace,
  mapStructuredThread,
  mapStructuredThreadSummary,
  nonEmptyString,
  type StructuredFrame,
  type StructuredStacktrace,
  type StructuredThread,
  type StructuredThreadSummary,
} from "@sentry/toolkit-core/event-threads";

/**
 * One stack frame. Shared by `get_issue_details` and `get_event_stacktrace` so
 * both tools describe frames the same way. Fields with no value are left out.
 */
export const structuredFrameSchema = z.object({
  filename: z.string().optional(),
  absPath: z
    .string()
    .optional()
    .describe("Present only when it differs from filename."),
  module: z.string().optional(),
  package: z.string().optional(),
  function: z.string().optional(),
  lineNo: z.number().optional(),
  colNo: z.number().optional(),
  inApp: z.literal(true).optional().describe("Present on application frames."),
  contextLine: z.string().optional().describe("The source line at lineNo."),
  preContext: z
    .array(z.string())
    .optional()
    .describe(
      "Up to 3 source lines before lineNo, on the most relevant frame only.",
    ),
  postContext: z
    .array(z.string())
    .optional()
    .describe(
      "Up to 3 source lines after lineNo, on the most relevant frame only.",
    ),
  vars: z
    .record(z.string(), z.unknown())
    .optional()
    .describe(
      "Local variables, on the most relevant frame only. Values longer than 200 characters of JSON are cut to a string.",
    ),
});

export const structuredStacktraceSchema = z.object({
  frames: z
    .array(structuredFrameSchema)
    .describe(
      "Most recent call last. The most relevant frame is the last in-app frame.",
    ),
  framesOmitted: z.number().nullable(),
  libraryFramesOmitted: z
    .number()
    .optional()
    .describe(
      "Library frames left out away from application code. get_event_stacktrace returns every frame.",
    ),
});

export const structuredThreadSummarySchema = z.object({
  id: z.union([z.number(), z.string()]).nullable(),
  name: z.string().nullable(),
  state: z.string().nullable(),
  crashed: z.boolean(),
  current: z.boolean(),
  frameCount: z.number(),
});

export const structuredThreadSchema = structuredThreadSummarySchema.extend({
  stacktrace: structuredStacktraceSchema.nullable(),
});
