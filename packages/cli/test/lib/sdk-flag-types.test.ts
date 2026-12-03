/**
 * Unit Tests for Generated SDK Flag Types
 *
 * Stricli passes variadic flags to a command as arrays, and the SDK forwards flags to the
 * handler after wrapping a single value in an array. Before that wrapping, the generator
 * declared them with their element type, so `sdk.auth.login({ scope: "org:read" })`
 * type-checked and then failed inside the handler (`flags.scope.flatMap is not a function`).
 * Variadic flags accept either form, so library callers that pass one string, such as
 * bundler plugins calling `sdk.sourcemap.upload({ ext: ".js" })`, keep type-checking.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import type { SentrySDK } from "../../src/index.js";

// `tsc -p test` checks these: a single string must stay valid for flags that v3
// compatibility made repeatable, as bundler plugins pass one.
const singleValueCalls: [
  NonNullable<Parameters<SentrySDK["sourcemap"]["upload"]>[0]>,
  NonNullable<Parameters<SentrySDK["sourcemap"]["inject"]>[0]>,
  NonNullable<Parameters<SentrySDK["release"]["create"]>[0]>,
] = [
  { ext: ".js", ignore: "node_modules" },
  { ext: [".js", ".mjs"], ignore: ["a", "b"] },
  { project: "web" },
];

const declarations = readFileSync(
  fileURLToPath(new URL("../../src/sdk.generated.d.cts", import.meta.url)),
  "utf-8",
);

function paramsType(name: string): string {
  const start = declarations.indexOf(`export type ${name} = {`);
  if (start === -1) {
    throw new Error(`${name} is missing from the generated SDK declarations`);
  }
  return declarations.slice(start, declarations.indexOf("\n};", start));
}

describe("generated SDK flag types", () => {
  test("keeps optional Explore limits numeric alongside temporal flags", () => {
    const explore = paramsType("ExploreParams");
    expect(explore).toContain("limit?: number;");
    expect(explore).toContain("timeSeries?: string;");
    expect(explore).toContain("transform?: Array<string>;");
    expect(explore).not.toContain("interval?:");
  });

  test("declares variadic flags as a value or an array and keeps scalar flags scalar", () => {
    const login = paramsType("AuthLoginParams");
    expect(login).toContain("scope?: string | Array<string>;");
    expect(login).toContain("token?: string;");
  });

  test("accepts one string for flags that v3 compatibility made variadic", () => {
    for (const name of ["SourcemapUploadParams", "SourcemapInjectParams"]) {
      const params = paramsType(name);
      expect(params).toContain("ext?: string | Array<string>;");
      expect(params).toContain("ignore?: string | Array<string>;");
    }
    expect(paramsType("ReleaseCreateParams")).toContain(
      "project?: string | Array<string>;",
    );
    expect(singleValueCalls).toHaveLength(3);
  });

  test("streaming overloads accept the target positional", () => {
    // Streaming calls still take their target as trailing positionals, e.g.
    // `sdk.dashboard.view({ refresh: "30" }, "org/123")` must type as an AsyncIterable.
    expect(declarations).toContain(
      "(params: DashboardViewParams & { refresh: string; }, ...positional: string[]): AsyncIterable<unknown>;",
    );
  });

  test("always-streaming commands return an AsyncIterable without a flag", () => {
    expect(declarations).toContain(
      "tail(params?: LogTailParams, ...positional: string[]): AsyncIterable<unknown>;",
    );
  });
});
