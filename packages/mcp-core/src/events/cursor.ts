/**
 * Event cursors for issue-backed event types.
 *
 * Sentry's issue search has no change feed, so a cursor is a watermark on an
 * issue's `firstSeen` plus the IDs already delivered at exactly that
 * timestamp. The next check searches `firstSeen:>=watermark` and skips those
 * IDs, so issues that share a timestamp are neither lost nor repeated.
 */
import { z } from "zod";

const CURSOR_VERSION = 1;

const CursorSchema = z.object({
  v: z.literal(CURSOR_VERSION),
  /** Watermark: the `firstSeen` of the newest delivered issue, in ISO 8601. */
  w: z.string().datetime(),
  /** IDs already delivered whose `firstSeen` equals the watermark. */
  ids: z.array(z.string()),
});

export type IssueCursor = {
  watermark: Date;
  deliveredAtWatermark: string[];
};

export function encodeCursor(cursor: IssueCursor): string {
  const json = JSON.stringify({
    v: CURSOR_VERSION,
    w: cursor.watermark.toISOString(),
    ids: cursor.deliveredAtWatermark,
  });
  return Buffer.from(json, "utf8").toString("base64url");
}

/** Decodes a cursor from `encodeCursor`, or returns `undefined` if it is not one. */
export function decodeCursor(value: string): IssueCursor | undefined {
  let json: unknown;
  try {
    json = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
  } catch {
    return undefined;
  }
  const parsed = CursorSchema.safeParse(json);
  if (!parsed.success) {
    return undefined;
  }
  return {
    watermark: new Date(parsed.data.w),
    deliveredAtWatermark: parsed.data.ids,
  };
}
