import { afterEach, describe, expect, test, vi } from "vitest";
import { logger } from "../../../src/lib/logger.js";
import type { McpMergedArgs } from "../../../src/lib/mcp/args.js";
import { finalizeMcpConfig } from "../../../src/lib/mcp/config.js";
import { warnIneffectiveDisabledAccess } from "../../../src/lib/mcp/server.js";

function warningsFor(input: Partial<McpMergedArgs>): string[] {
  const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
  const log = vi.spyOn(console, "log");
  warnIneffectiveDisabledAccess(
    finalizeMcpConfig({
      agentProviderFromFlag: false,
      insecureHttp: false,
      allAccess: false,
      experimental: false,
      ...input,
    }),
  );
  // stdout carries the MCP transport, so nothing may be logged there.
  expect(log).not.toHaveBeenCalled();
  return warn.mock.calls.map((args) => String(args[0]));
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("warnIneffectiveDisabledAccess", () => {
  test("warns when disabling docs leaves its tools enabled through inspect", () => {
    expect(warningsFor({ disableAccess: "docs" })).toEqual([
      'Disabling the "docs" access removed no tools. get_doc, search_docs stay enabled through inspect.',
    ]);
  });

  test("stays silent when the disabled access removes tools", () => {
    expect(warningsFor({ disableAccess: "seer" })).toEqual([]);
  });

  test("stays silent when inspect is disabled along with docs", () => {
    expect(warningsFor({ disableAccess: "docs,inspect" })).toEqual([]);
  });

  test("stays silent without --disable-access", () => {
    expect(warningsFor({})).toEqual([]);
  });
});
