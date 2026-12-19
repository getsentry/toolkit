/**
 * The slice of Relay's span and log normalization that `sentry local`
 * applies to converted OTLP telemetry, so it reads like what an SDK sends:
 * deprecated attributes are renamed per `sentry-conventions`
 * (`normalize_attribute_names`), and a span without `sentry.op` gets one
 * (`derive_op_for_v2_span`), both from Relay at
 * getsentry/relay@ddfba7e8bb1bda5ff9e410c062443227e426bc26.
 *
 * Out of scope, as Local shows telemetry and does not store or bill it: PII
 * scrubbing, grouping, user agent parsing, and AI costs. Span names from
 * the conventions' templates plug in at {@link getSpanName}.
 */

import {
  DB_SYSTEM_NAME,
  FAAS_TRIGGER,
  GEN_AI_OPERATION_NAME,
  HTTP_REQUEST_METHOD,
  MESSAGING_SYSTEM,
  RPC_SERVICE,
  SENTRY_HTTP_PREFETCH,
  SENTRY_KIND,
  SENTRY_OP,
} from "@sentry/conventions/attributes";
import {
  DB,
  HTTP,
  HTTP_CLIENT,
  HTTP_SERVER,
  RPC,
} from "@sentry/conventions/op";
import renames from "../../generated/attribute-renames.json" with { type: "json" };
import type {
  SentryAttributes,
  SentryLog,
  SentrySpanV2,
} from "./otlp-convert.js";

/** A replacement name, and whether the deprecated name stays. */
type Rename = { target: string; keep: boolean };

const PLACEHOLDER = "<key>";

/** Renames of literal names, and of names with one `<key>` segment. */
const literalRenames = new Map<string, Rename>();
const placeholderRenames: { segments: string[]; rename: Rename }[] = [];
for (const [key, [target = "", status]] of Object.entries(renames)) {
  const rename = { target, keep: status === "backfill" };
  if (key.includes(PLACEHOLDER)) {
    placeholderRenames.push({ segments: key.split("."), rename });
  } else {
    literalRenames.set(key, rename);
  }
}

/**
 * The replacement of a deprecated attribute name, and whether the old name
 * stays. A literal entry wins over a `<key>` entry, as in Relay's lookup,
 * and `<key>` matches one dot-separated segment.
 */
function renameOf(key: string): Rename | undefined {
  const literal = literalRenames.get(key);
  if (literal) return literal;
  const segments = key.split(".");
  for (const { segments: pattern, rename } of placeholderRenames) {
    if (pattern.length !== segments.length) continue;
    const index = pattern.indexOf(PLACEHOLDER);
    if (pattern.every((part, i) => i === index || part === segments[i])) {
      return {
        target: rename.target.replace(PLACEHOLDER, segments[index] ?? ""),
        keep: rename.keep,
      };
    }
  }
  return;
}

/**
 * Move `normalize` deprecations to their replacement, and copy `backfill`
 * ones. A replacement already present keeps its own value; a `normalize`
 * name goes either way.
 */
export function normalizeAttributeNames(attributes: SentryAttributes): void {
  const rewrites = Object.keys(attributes).flatMap((key) => {
    const rename = renameOf(key);
    return rename ? [{ key, ...rename }] : [];
  });
  for (const { key, target, keep } of rewrites) {
    const value = attributes[key];
    if (value === undefined) continue;
    if (!keep) delete attributes[key];
    attributes[target] ??= value;
  }
}

function stringValue(
  attributes: SentryAttributes,
  key: string,
): string | undefined {
  const attribute = attributes[key];
  return attribute?.type === "string" ? attribute.value : undefined;
}

/**
 * The operation an SDK would have named for a span, from its attributes:
 * `derive_op_for_v2_span`. `default` when nothing matches.
 */
export function deriveSpanOp(attributes: SentryAttributes): string {
  if (attributes[HTTP_REQUEST_METHOD]) {
    const kind = stringValue(attributes, SENTRY_KIND);
    if (kind === "client") return HTTP_CLIENT;
    if (kind === "server") return HTTP_SERVER;
    return attributes[SENTRY_HTTP_PREFETCH] ? "http.prefetch" : HTTP;
  }
  if (attributes[DB_SYSTEM_NAME]) return DB;
  const operation = stringValue(attributes, GEN_AI_OPERATION_NAME);
  if (operation !== undefined) return `gen_ai.${operation}`;
  if (attributes[RPC_SERVICE]) return RPC;
  if (attributes[MESSAGING_SYSTEM]) return "message";
  return stringValue(attributes, FAAS_TRIGGER) ?? "default";
}

/**
 * The span name that the `sentry-conventions` name templates give `op` and
 * `attributes`, for a span that has none, as Relay's `normalize_span_name`.
 * It has the signature of `getSpanName` from `@sentry/conventions/name`
 * (getsentry/sentry-conventions#862), so once that is released, importing
 * it replaces this stub. Until then no template applies.
 */
const getSpanName = (
  _op: string,
  _attributes: Readonly<Record<string, unknown>>,
): string | undefined => undefined;

/** Normalize a converted OTLP span in place. */
export function normalizeSpan(span: SentrySpanV2): void {
  normalizeAttributeNames(span.attributes);
  // After the renames: `http.method` derives an op once it is backfilled.
  span.attributes[SENTRY_OP] ??= {
    type: "string",
    value: deriveSpanOp(span.attributes),
  };
  const op = stringValue(span.attributes, SENTRY_OP);
  if (span.name === undefined && op !== undefined) {
    // The templates read plain attribute values, not typed attributes.
    const values = Object.fromEntries(
      Object.entries(span.attributes).map(([key, { value }]) => [key, value]),
    );
    const name = getSpanName(op, values);
    if (name !== undefined) span.name = name;
  }
}

/** Normalize a converted OTLP log in place. */
export function normalizeLog(log: SentryLog): void {
  normalizeAttributeNames(log.attributes);
}
