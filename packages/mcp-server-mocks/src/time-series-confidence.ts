/**
 * Fixed responses for the `time-series-confidence` evals. Each eval case asks
 * about one transaction, and a spans query that names it gets that case's
 * data: seven daily p95 buckets with a spike on day 5, about 2.5x the others.
 * The cases differ only in each bucket's sampling confidence.
 */
import { HttpResponse } from "msw";

const DAY = 24 * 60 * 60 * 1000;
const START = Date.UTC(2025, 8, 4);

interface Bucket {
  value: number;
  confidence: "low" | "high";
  sampleRate: number;
  sampleCount: number;
}

interface Scenario {
  transaction: string;
  buckets: Bucket[];
  /** Confidence of the whole range, for table queries. */
  confidence: "low" | "high";
}

// Only the spike is low confidence: a few spans with a low sample rate.
const CART_CHECKOUT: Scenario = {
  transaction: "/cart/checkout",
  confidence: "high",
  buckets: [
    { value: 180, confidence: "high", sampleRate: 0.5, sampleCount: 200 },
    { value: 186, confidence: "high", sampleRate: 0.5, sampleCount: 200 },
    { value: 177, confidence: "high", sampleRate: 0.5, sampleCount: 200 },
    { value: 183, confidence: "high", sampleRate: 0.5, sampleCount: 200 },
    { value: 450, confidence: "low", sampleRate: 0.01, sampleCount: 2 },
    { value: 181, confidence: "high", sampleRate: 0.5, sampleCount: 200 },
    { value: 179, confidence: "high", sampleRate: 0.5, sampleCount: 200 },
  ],
};

// Every bucket is low confidence: a few spans with a low sample rate.
const REPORTS_EXPORT: Scenario = {
  transaction: "/reports/export",
  confidence: "low",
  buckets: [
    { value: 180, confidence: "low", sampleRate: 0.01, sampleCount: 2 },
    { value: 186, confidence: "low", sampleRate: 0.01, sampleCount: 2 },
    { value: 177, confidence: "low", sampleRate: 0.01, sampleCount: 2 },
    { value: 183, confidence: "low", sampleRate: 0.01, sampleCount: 2 },
    { value: 450, confidence: "low", sampleRate: 0.01, sampleCount: 2 },
    { value: 181, confidence: "low", sampleRate: 0.01, sampleCount: 2 },
    { value: 179, confidence: "low", sampleRate: 0.01, sampleCount: 2 },
  ],
};

// Every bucket is high confidence: every span is stored.
const CATALOG_SEARCH: Scenario = {
  transaction: "/catalog/search",
  confidence: "high",
  buckets: [
    { value: 180, confidence: "high", sampleRate: 1, sampleCount: 400 },
    { value: 186, confidence: "high", sampleRate: 1, sampleCount: 400 },
    { value: 177, confidence: "high", sampleRate: 1, sampleCount: 400 },
    { value: 183, confidence: "high", sampleRate: 1, sampleCount: 400 },
    { value: 450, confidence: "high", sampleRate: 1, sampleCount: 400 },
    { value: 181, confidence: "high", sampleRate: 1, sampleCount: 400 },
    { value: 179, confidence: "high", sampleRate: 1, sampleCount: 400 },
  ],
};

const SCENARIOS = [CART_CHECKOUT, REPORTS_EXPORT, CATALOG_SEARCH];

function findScenario(url: URL): Scenario | undefined {
  if (url.searchParams.get("dataset") !== "spans") return undefined;
  const query = url.searchParams.get("query") ?? "";
  return SCENARIOS.find((scenario) => query.includes(scenario.transaction));
}

/** The scenario's series for an `events-timeseries` request, if it has one. */
export function confidenceTimeSeriesResponse(url: URL): Response | undefined {
  const scenario = findScenario(url);
  if (!scenario) return undefined;
  const timeSeries = url.searchParams.getAll("yAxis").map((yAxis) => ({
    yAxis,
    values: scenario.buckets.map((bucket, index) => ({
      timestamp: START + index * DAY,
      incomplete: false,
      ...bucket,
    })),
    meta: {
      interval: DAY,
      valueType: "duration",
      valueUnit: "millisecond",
      dataScanned: "full",
    },
  }));
  return HttpResponse.json({
    timeSeries,
    meta: { start: START, end: START + scenario.buckets.length * DAY },
  });
}

/**
 * A one-row table for an aggregate `events` request, if it names a scenario,
 * so a table query agrees with the series instead of finding no spans.
 */
export function confidenceEventsResponse(url: URL): Response | undefined {
  const scenario = findScenario(url);
  const fields = url.searchParams.getAll("field");
  const aggregates = fields.filter((field) => field.includes("("));
  if (!scenario || aggregates.length === 0) return undefined;
  const isCount = (field: string) => field.startsWith("count(");
  const value = (field: string) =>
    !field.includes("(")
      ? scenario.transaction
      : isCount(field)
        ? scenario.confidence === "low"
          ? 20
          : 12_000
        : 260;
  const type = (field: string) =>
    !field.includes("(") ? "string" : isCount(field) ? "integer" : "duration";
  return HttpResponse.json({
    data: [Object.fromEntries(fields.map((field) => [field, value(field)]))],
    meta: {
      fields: Object.fromEntries(fields.map((field) => [field, type(field)])),
      units: Object.fromEntries(
        fields.map((field) => [
          field,
          type(field) === "duration" ? "millisecond" : null,
        ]),
      ),
      dataset: "spans",
      dataScanned: "full",
      accuracy: {
        confidence: [
          Object.fromEntries(
            aggregates.map((field) => [field, scenario.confidence]),
          ),
        ],
      },
    },
  });
}
