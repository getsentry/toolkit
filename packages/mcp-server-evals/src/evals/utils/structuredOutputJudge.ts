import { createJudge, type Judge, type JudgeContext } from "vitest-evals";
import type { EvalCase } from "./harness";

type MatchFn = (expected: unknown, actual: unknown, key: string) => boolean;

/** A custom validator an expected value can be, under fuzzy matching. */
type Validator = (actual: unknown) => unknown;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isValidator(value: unknown): value is Validator {
  return typeof value === "function";
}

interface StructuredOutputJudgeConfig {
  /**
   * How to match field values
   * - "strict": Exact equality required (default)
   * - "fuzzy": More flexible matching (regex patterns, type coercion)
   * - Custom function: Your own comparison logic
   * @default "strict"
   */
  match?: "strict" | "fuzzy" | MatchFn;

  /**
   * Whether all expected fields must be present for a passing score
   * When false: gives partial credit based on fields matched
   * @default true
   */
  requireAll?: boolean;

  /**
   * Whether to allow additional fields beyond those expected
   * @default true
   */
  allowExtras?: boolean;

  /**
   * Enable debug logging
   * @default false
   */
  debug?: boolean;
}

/**
 * A configurable judge for evaluating structured outputs (e.g., JSON) from LLM responses.
 *
 * Reads the expected fields from the eval case (`input.expected`). This stays
 * local instead of using the built-in vitest-evals `StructuredOutputJudge`,
 * whose fuzzy matching (substring, case-insensitive) would change scores.
 *
 * @param config - Configuration options for the judge
 * @param config.match - How to match field values: "strict", "fuzzy", or custom function
 * @param config.requireAll - Require all expected fields (vs partial credit)
 * @param config.allowExtras - Allow additional fields in output
 * @param config.debug - Enable debug logging
 *
 * @example
 * describeEval(
 *   "query generation",
 *   { harness, judges: [StructuredOutputJudge({ match: "fuzzy" })] },
 *   (it) => {
 *     defineEvalCases(it, [
 *       {
 *         input: "Find slow API calls",
 *         expected: {
 *           dataset: "spans",
 *           query: /span\.duration:>1000|span\.duration:>1s/,
 *           sort: "-span.duration",
 *         },
 *       },
 *     ]);
 *   },
 * );
 */
export function StructuredOutputJudge(
  config: StructuredOutputJudgeConfig = {},
): Judge<JudgeContext<EvalCase, string>> {
  const {
    match = "strict",
    requireAll = true,
    allowExtras = true,
    debug = false,
  } = config;

  return createJudge<JudgeContext<EvalCase, string>>(
    "StructuredOutputJudge",
    ({ input: { expected }, output }) => {
      // If no expected output provided, just check if we got valid JSON
      if (!expected) {
        try {
          JSON.parse(output);
          return { score: 1, metadata: { rationale: "Valid JSON output" } };
        } catch {
          return { score: 0, metadata: { rationale: "Invalid JSON output" } };
        }
      }

      let parsed: Record<string, unknown>;
      try {
        const value: unknown = JSON.parse(output);
        parsed = isRecord(value) ? value : {};
      } catch (error) {
        return {
          score: 0,
          metadata: {
            rationale: `Failed to parse output as JSON: ${String(error)}`,
          },
        };
      }

      // Check for error field in output
      const outputError = parsed["error"];
      if (outputError) {
        return {
          score: 0,
          metadata: {
            rationale: `Output contains error: ${typeof outputError === "string" ? outputError : formatValue(outputError)}`,
          },
        };
      }

      const matchFn = getMatchFunction(match);
      const { matches, mismatches, extras } = compareObjects(
        expected,
        parsed,
        matchFn,
      );

      if (debug) {
        console.log("StructuredOutputJudge debug:");
        console.log("Expected:", expected);
        console.log("Actual:", parsed);
        console.log("Matches:", matches);
        console.log("Mismatches:", mismatches);
        console.log("Extras:", extras);
      }

      // Calculate score
      const totalExpected = Object.keys(expected).length;
      const totalMatched = matches.length;
      const hasExtras = extras.length > 0;

      let score: number;
      let rationale: string;

      if (requireAll && mismatches.length > 0) {
        score = 0;
        rationale = `Missing required fields: ${mismatches.map((m) => m.key).join(", ")}`;
      } else if (!allowExtras && hasExtras) {
        score = 0;
        rationale = `Unexpected extra fields: ${extras.join(", ")}`;
      } else if (totalExpected === 0) {
        score = 1;
        rationale = "No expected fields to match";
      } else {
        score = totalMatched / totalExpected;
        if (score === 1) {
          rationale = "All expected fields match";
        } else {
          rationale = `Matched ${totalMatched}/${totalExpected} fields`;
        }
      }

      // Add mismatch details to rationale
      if (mismatches.length > 0 && score < 1) {
        const details = mismatches
          .map(
            (m) =>
              `${m.key}: expected ${formatValue(m.expected)}, got ${formatValue(m.actual)}`,
          )
          .join("; ");
        rationale += ` - ${details}`;
      }

      return {
        score,
        metadata: {
          rationale,
          output,
        },
      };
    },
  );
}

function getMatchFunction(
  match: StructuredOutputJudgeConfig["match"],
): MatchFn {
  if (typeof match === "function") {
    return match;
  }

  if (match === "fuzzy") {
    return fuzzyMatch;
  }

  return strictMatch;
}

function strictMatch(expected: unknown, actual: unknown): boolean {
  return JSON.stringify(expected) === JSON.stringify(actual);
}

function fuzzyMatch(expected: unknown, actual: unknown): boolean {
  // Handle regex patterns
  if (expected instanceof RegExp) {
    return typeof actual === "string" && expected.test(actual);
  }

  // Handle functions (custom validators)
  if (isValidator(expected)) {
    return Boolean(expected(actual));
  }

  // Handle null/undefined (intentionally using == for null/undefined check)
  if (
    expected === null ||
    expected === undefined ||
    actual === null ||
    actual === undefined
  ) {
    return expected === actual;
  }

  // Handle arrays
  if (Array.isArray(expected) && Array.isArray(actual)) {
    const expectedItems: unknown[] = expected;
    const actualItems: unknown[] = actual;
    if (expectedItems.length !== actualItems.length) return false;
    return expectedItems.every((exp, i) => fuzzyMatch(exp, actualItems[i]));
  }

  // Handle objects
  if (isRecord(expected) && isRecord(actual)) {
    return Object.keys(expected).every((key) =>
      fuzzyMatch(expected[key], actual[key]),
    );
  }

  // Handle primitives - fuzzy match allows type coercion (e.g., "1" matches 1)
  // Intentional for fuzzy matching with type coercion
  return expected == actual;
}

interface ComparisonResult {
  matches: Array<{ key: string; expected: unknown; actual: unknown }>;
  mismatches: Array<{ key: string; expected: unknown; actual: unknown }>;
  extras: string[];
}

function compareObjects(
  expected: Record<string, unknown>,
  actual: Record<string, unknown>,
  matchFn: MatchFn,
): ComparisonResult {
  const matches: ComparisonResult["matches"] = [];
  const mismatches: ComparisonResult["mismatches"] = [];

  // Check expected fields
  for (const [key, expectedValue] of Object.entries(expected)) {
    const actualValue = actual[key];

    if (matchFn(expectedValue, actualValue, key)) {
      matches.push({ key, expected: expectedValue, actual: actualValue });
    } else {
      mismatches.push({ key, expected: expectedValue, actual: actualValue });
    }
  }

  // Find extra fields
  const expectedKeys = new Set(Object.keys(expected));
  const extras = Object.keys(actual).filter((key) => !expectedKeys.has(key));

  return { matches, mismatches, extras };
}

function formatValue(value: unknown): string {
  if (value === undefined) return "undefined";
  if (value === null) return "null";
  if (value instanceof RegExp) return value.toString();
  if (typeof value === "string") return `"${value}"`;
  if (typeof value === "object") return JSON.stringify(value);
  if (
    typeof value === "number" ||
    typeof value === "boolean" ||
    typeof value === "bigint"
  ) {
    return String(value);
  }
  if (typeof value === "function" || typeof value === "symbol") {
    return value.toString();
  }
  return "";
}
