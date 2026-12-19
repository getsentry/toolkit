/**
 * Extract Relay's OTLP Conversion Tests as Golden Fixtures
 *
 * `sentry local` ports Relay's OTLP-to-Sentry conversion to TypeScript
 * (`src/commands/local/otlp-convert.ts`). Relay's unit tests feed one OTLP
 * JSON span or log record to the conversion and snapshot the Sentry JSON it
 * produces. This script copies each of those inputs and snapshots, unchanged,
 * into `test/fixtures/local/otlp/`, where `test/commands/local/otlp.test.ts`
 * runs them against the port. Rerun it against a newer Relay checkout to see
 * where the two drifted apart.
 *
 * Usage:   pnpm ts script/extract-relay-otlp-fixtures.ts <relay checkout>
 *          pnpm exec oxfmt test/fixtures/local/otlp
 * Output:  test/fixtures/local/otlp/relay-spans.json, relay-logs.json
 */

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT_DIR = join(PACKAGE_ROOT, "test", "fixtures", "local", "otlp");

/** The Relay test modules to extract, and the fixture each one becomes. */
const SOURCES = [
  {
    path: "relay-spans/src/otel_to_sentry_v2.rs",
    out: "relay-spans.json",
    call: "otel_to_sentry_span(",
  },
  {
    path: "relay-otel/src/logs.rs",
    out: "relay-logs.json",
    call: "otel_to_sentry_log(",
  },
] as const;

const TEST_RE = /#\[test\]\s*fn (\w+)\(\) \{/g;
const INPUT_RE = /let json = r#"([\s\S]*?)"#;/;
const SNAPSHOT_RE =
  /assert_json_snapshot!\([^,]+,\s*(?:\{([\s\S]*?)\},\s*)?@r#"([\s\S]*?)"#\);/;
const REDACTION_RE = /"([^"]+)"\s*=>/g;
const RESOURCE_RE = /serde_json::json!\((\{[\s\S]*?\})\)\)/;
const SCOPE_RE =
  /InstrumentationScope \{\s*name: "([^"]*)"[^,]*,\s*version: "([^"]*)"/;
const TRAILING_COMMA_RE = /,(\s*[}\]])/g;

/** One Relay test: an OTLP input, its context, and Relay's output. */
type Case = {
  name: string;
  input: unknown;
  resource?: unknown;
  scope?: { name: string; version: string };
  /** Fields Relay's snapshot redacts because they are random, such as `.trace_id`. */
  redacted?: string[];
  expected: unknown;
};

/** The tests of `source` that convert a JSON input and snapshot the result. */
function extract(source: string, call: string): Case[] {
  const starts = [...source.matchAll(TEST_RE)];
  return starts.flatMap((match, index) => {
    const body = source.slice(
      match.index,
      starts[index + 1]?.index ?? source.length,
    );
    const input = INPUT_RE.exec(body)?.[1];
    const snapshot = SNAPSHOT_RE.exec(body);
    if (!(input && snapshot?.[2] && body.includes(call))) {
      return [];
    }
    const testCase: Case = {
      name: match[1] ?? "",
      input: JSON.parse(input),
      expected: JSON.parse(snapshot[2]),
    };
    const resource = RESOURCE_RE.exec(body)?.[1];
    if (resource && body.includes("Some(&resource)")) {
      testCase.resource = JSON.parse(resource.replace(TRAILING_COMMA_RE, "$1"));
    }
    const scope = SCOPE_RE.exec(body);
    if (scope && body.includes("Some(&scope)")) {
      testCase.scope = { name: scope[1] ?? "", version: scope[2] ?? "" };
    }
    const redacted = [...(snapshot[1] ?? "").matchAll(REDACTION_RE)].map(
      ([, path]) => path ?? "",
    );
    if (redacted.length > 0) {
      testCase.redacted = redacted;
    }
    return [testCase];
  });
}

const relay = process.argv[2];
if (!relay) {
  throw new Error("Usage: extract-relay-otlp-fixtures.ts <relay checkout>");
}
const commit = execFileSync("git", ["-C", relay, "rev-parse", "HEAD"], {
  encoding: "utf8",
}).trim();
mkdirSync(OUT_DIR, { recursive: true });
for (const { path, out, call } of SOURCES) {
  const cases = extract(readFileSync(join(relay, path), "utf8"), call);
  writeFileSync(
    join(OUT_DIR, out),
    `${JSON.stringify({ source: `getsentry/relay@${commit}:${path}`, cases }, null, 2)}\n`,
  );
  process.stdout.write(`${out}: ${cases.length} cases\n`);
}
