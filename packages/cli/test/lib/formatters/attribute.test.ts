/**
 * Tests for the `attribute view` converter and human formatter.
 */

import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { AttributeView } from "../../../src/lib/attribute-details.js";
import {
  formatAttributeDetails,
  toAttributeViewOutput,
} from "../../../src/lib/formatters/attribute.js";
import type { TraceItemAttributeDetails } from "../../../src/types/index.js";

const originalPlainOutput = process.env["SENTRY_PLAIN_OUTPUT"];

beforeAll(() => {
  process.env["SENTRY_PLAIN_OUTPUT"] = "1";
});

afterAll(() => {
  if (originalPlainOutput === undefined) {
    delete process.env["SENTRY_PLAIN_OUTPUT"];
  } else {
    process.env["SENTRY_PLAIN_OUTPUT"] = originalPlainOutput;
  }
});

const TARGET = {
  org: "acme",
  project: "web",
  url: "https://acme.sentry.io/settings/projects/web/attributes/string/http.request.method/?source=sentry",
};

const FULL_ATTRIBUTE = {
  name: "http.request.method",
  attributeType: "string",
  attributeSource: { source_type: "sentry" },
  datasets: ["spans", "logs"],
  context: {
    brief: "HTTP request method",
    examples: ["GET", "POST", "PUT", "DELETE"],
    isInOtel: true,
    details: ["Uppercase by convention."],
  },
  stats: {
    spans: { lastSeen: null, cardinality: 7, modifiedCount: 2 },
    logs: { lastSeen: null, cardinality: null },
  },
  lastSeen: null,
  changelog: [
    { version: "0.2.0", prs: [42, 43], description: "Renamed" },
    { version: "0.1.0" },
  ],
} satisfies TraceItemAttributeDetails;

const FULL: AttributeView = { details: "full", attribute: FULL_ATTRIBUTE };

const BASIC: AttributeView = {
  details: "basic",
  attribute: {
    key: "tags[cart.total,number]",
    name: "cart.total",
    attributeType: "number",
    attributeSource: { source_type: "user" },
    secondaryAliases: ["cart_total"],
    datasets: ["spans"],
    context: { isDeprecated: true, replacementAttribute: "cart.sum" },
  },
};

describe("toAttributeViewOutput", () => {
  test("flattens full details and keeps the url", () => {
    expect(toAttributeViewOutput(FULL, TARGET)).toEqual({
      name: "http.request.method",
      key: "http.request.method",
      type: "string",
      source: "sentry",
      datasets: ["spans", "logs"],
      context: FULL_ATTRIBUTE.context,
      stats: FULL_ATTRIBUTE.stats,
      lastSeen: null,
      changelog: FULL_ATTRIBUTE.changelog,
      details: "full",
      org: "acme",
      project: "web",
      url: TARGET.url,
    });
  });

  test("uses the typed key that was looked up for full details", () => {
    const output = toAttributeViewOutput(
      {
        ...FULL,
        attribute: {
          ...FULL.attribute,
          name: "message.parameter.0",
          attributeType: "number",
        },
        key: "tags[message.parameter.0,number]",
      },
      TARGET,
    );

    expect(output.key).toBe("tags[message.parameter.0,number]");
  });

  test("flattens basic details with the key and aliases, without a url", () => {
    expect(toAttributeViewOutput(BASIC, TARGET)).toEqual({
      name: "cart.total",
      key: "tags[cart.total,number]",
      type: "number",
      source: "user",
      aliases: ["cart_total"],
      datasets: ["spans"],
      context: BASIC.attribute.context,
      details: "basic",
      org: "acme",
      project: "web",
    });
  });
});

describe("formatAttributeDetails", () => {
  test("shows the summary, stats, notes, and changelog for full details", () => {
    const out = formatAttributeDetails(toAttributeViewOutput(FULL, TARGET));

    expect(out).toContain("http.request.method");
    expect(out).toContain("HTTP request method");
    expect(out).toContain("GET, POST, PUT");
    expect(out).not.toContain("DELETE");
    expect(out).toContain("OpenTelemetry");
    expect(out).toContain("Stats");
    expect(out).toContain("≈7");
    expect(out).toContain("Uppercase by convention.");
    expect(out).toContain("Changelog");
    expect(out).toContain("#42, #43");
  });

  test("shows the key and deprecation, and leaves out full-only sections, for basic details", () => {
    const out = formatAttributeDetails(toAttributeViewOutput(BASIC, TARGET));

    expect(out).toContain("tags[cart.total,number]");
    expect(out).toContain("cart_total");
    expect(out).toContain("Deprecated, use cart.sum.");
    expect(out).not.toContain("Last seen");
    expect(out).not.toContain("Stats");
    expect(out).not.toContain("Changelog");
  });
});
