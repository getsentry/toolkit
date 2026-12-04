/**
 * Attribute View Command Tests
 *
 * Tests for `sentry attribute view` in src/commands/attribute/view.ts:
 * argument parsing, type resolution, full details, the list fallback,
 * and not-found errors.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  parseAttributeViewArguments,
  resolveAttributeNameAndType,
  viewCommand,
} from "../../../src/commands/attribute/view.js";

vi.mock("../../../src/lib/api-client.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../src/lib/api-client.js")>();
  const { mockFunctionExports } = await import("../../mock-exports.js");
  return mockFunctionExports(actual);
});
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for vi.mocked access
import * as apiClient from "../../../src/lib/api-client.js";

vi.mock("../../../src/lib/resolve-target.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../src/lib/resolve-target.js")>();
  const { mockFunctionExports } = await import("../../mock-exports.js");
  return mockFunctionExports(actual);
});
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for vi.mocked access
import * as resolveTarget from "../../../src/lib/resolve-target.js";

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for vi.spyOn access
import * as browser from "../../../src/lib/browser.js";
import {
  ApiError,
  ContextError,
  ResolutionError,
  ValidationError,
} from "../../../src/lib/errors.js";
import { parsePeriod } from "../../../src/lib/time-range.js";
import { useTestConfigDir } from "../../helpers.js";

useTestConfigDir("attribute-view-");

const detailsSpy = vi.mocked(apiClient.getTraceItemAttributeDetails);
const listSpy = vi.mocked(apiClient.listTraceItemAttributes);
const resolveSpy = vi.mocked(resolveTarget.resolveProjectBoundTarget);

const DETAILS = {
  name: "http.request.method",
  attributeType: "string" as const,
  attributeSource: { source_type: "sentry" as const },
  datasets: ["spans"],
  context: { brief: "HTTP request method" },
  stats: { spans: { lastSeen: null, cardinality: 7 } },
  lastSeen: null,
};

function createMockContext() {
  const stdoutWrite = vi.fn((_chunk: string) => true);
  return {
    context: {
      stdout: { write: stdoutWrite, isTTY: false },
      stderr: { write: vi.fn((_chunk: string) => true) },
      cwd: "/tmp",
      commandPrefix: ["sentry", "attribute", "view"],
    },
    stdoutWrite,
  };
}

/** Flags as Stricli would hand them to func (defaults applied). */
function flags(overrides: Record<string, unknown> = {}) {
  return {
    period: parsePeriod("7d"),
    web: false,
    fresh: false,
    json: true,
    ...overrides,
  };
}

type ViewFunc = (
  this: unknown,
  flags: Record<string, unknown>,
  ...args: string[]
) => Promise<void>;

async function run(
  flagOverrides: Record<string, unknown>,
  ...args: string[]
): Promise<string> {
  const { context, stdoutWrite } = createMockContext();
  const func = (await viewCommand.loader()) as unknown as ViewFunc;
  await func.call(context, flags(flagOverrides), ...args);
  return stdoutWrite.mock.calls.map((c) => c[0]).join("");
}

let openSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  resolveSpy.mockResolvedValue({ org: "my-org", project: "web" });
  openSpy = vi.spyOn(browser, "openInBrowser").mockResolvedValue(undefined);
});

afterEach(() => {
  openSpy.mockRestore();
  detailsSpy.mockReset();
  listSpy.mockReset();
  resolveSpy.mockReset();
});

describe("parseAttributeViewArguments", () => {
  test("one argument is the attribute, with the project auto-detected", () => {
    const input = parseAttributeViewArguments(["http.request.method"]);
    expect(input.attribute).toBe("http.request.method");
    expect(input.target.type).toBe("auto-detect");
  });

  test("two arguments are the project target and the attribute", () => {
    const input = parseAttributeViewArguments(["my-org/web", "cart.total"]);
    expect(input.attribute).toBe("cart.total");
    expect(input.target).toMatchObject({
      type: "explicit",
      org: "my-org",
      project: "web",
    });
  });

  test("requires an attribute", () => {
    expect(() => parseAttributeViewArguments([])).toThrow(ContextError);
  });

  test("rejects more than two arguments", () => {
    expect(() => parseAttributeViewArguments(["a/b", "c", "d"])).toThrow(
      ValidationError,
    );
  });
});

describe("resolveAttributeNameAndType", () => {
  test("takes the name and type from a typed key", () => {
    expect(
      resolveAttributeNameAndType("tags[cart.total,number]", undefined),
    ).toEqual({ name: "cart.total", type: "number", defaulted: false });
  });

  test("uses --type for a plain name", () => {
    expect(resolveAttributeNameAndType("cart.total", "boolean")).toEqual({
      name: "cart.total",
      type: "boolean",
      defaulted: false,
    });
  });

  test("rejects a --type that contradicts the typed key", () => {
    expect(() =>
      resolveAttributeNameAndType("tags[cart.total,number]", "string"),
    ).toThrow(ValidationError);
  });

  test("defaults to string", () => {
    expect(
      resolveAttributeNameAndType("http.request.method", undefined),
    ).toEqual({ name: "http.request.method", type: "string", defaulted: true });
  });
});

describe("viewCommand.func", () => {
  test("outputs full details with the attribute page url", async () => {
    detailsSpy.mockResolvedValue(DETAILS);

    const out = JSON.parse(
      await run({}, "my-org/web", "http.request.method"),
    ) as Record<string, unknown>;

    expect(out).toMatchObject({
      name: "http.request.method",
      type: "string",
      source: "sentry",
      details: "full",
      org: "my-org",
      project: "web",
      stats: DETAILS.stats,
    });
    expect(out["url"]).toContain(
      "/projects/web/attributes/string/http.request.method/?source=sentry",
    );
    expect(detailsSpy).toHaveBeenCalledWith(
      "my-org",
      expect.objectContaining({
        attributeName: "http.request.method",
        attributeType: "string",
        project: "web",
        statsPeriod: "7d",
      }),
    );
    expect(listSpy).not.toHaveBeenCalled();
  });

  test("falls back to the basic view without a url", async () => {
    detailsSpy.mockResolvedValue(undefined);
    listSpy.mockResolvedValue({
      data: [
        {
          key: "http.request.method",
          name: "http.request.method",
          attributeType: "string",
          attributeSource: { source_type: "sentry" },
        },
      ],
    });

    const out = JSON.parse(
      await run({ type: "string" }, "my-org/web", "http.request.method"),
    ) as Record<string, unknown>;

    expect(out).toMatchObject({
      details: "basic",
      key: "http.request.method",
      datasets: ["spans", "logs", "tracemetrics"],
    });
    expect(out).not.toHaveProperty("url");
    expect(out).not.toHaveProperty("stats");
  });

  test("suggests --type when a defaulted string attribute isn't found", async () => {
    detailsSpy.mockResolvedValue(undefined);
    listSpy.mockResolvedValue({ data: [] });

    const promise = run({}, "my-org/web", "cart.total");

    await expect(promise).rejects.toBeInstanceOf(ResolutionError);
    await expect(promise).rejects.toThrow(/attribute list my-org\/web/);
    await expect(promise).rejects.toThrow(/--type number, boolean, or array/);
    await expect(
      run({ type: "number" }, "my-org/web", "cart.total"),
    ).rejects.not.toThrow(/--type number, boolean/);
    await expect(
      run({ dataset: "logs" }, "my-org/web", "cart.total"),
    ).rejects.toThrow(/my-org\/web logs[\s\S]*'cart\.total' --dataset logs/);
  });

  test("shows the not-found hint for the details endpoint's 404", async () => {
    detailsSpy.mockRejectedValue(
      new ApiError("API request failed: 404", 404, "Attribute not found."),
    );

    const promise = run({}, "my-org/web", "cart.total");

    await expect(promise).rejects.toBeInstanceOf(ResolutionError);
    await expect(promise).rejects.toThrow(/--type number, boolean, or array/);
    expect(listSpy).not.toHaveBeenCalled();
  });

  test("--web opens the attribute page instead of printing details", async () => {
    detailsSpy.mockResolvedValue(DETAILS);

    const out = await run({ web: true }, "my-org/web", "http.request.method");

    expect(openSpy).toHaveBeenCalledWith(
      expect.stringContaining(
        "/projects/web/attributes/string/http.request.method/?source=sentry",
      ),
      "attribute",
    );
    expect(out).toBe("");
  });

  test("--web prints basic details when the page isn't available", async () => {
    detailsSpy.mockResolvedValue(undefined);
    listSpy.mockResolvedValue({
      data: [
        {
          key: "http.request.method",
          name: "http.request.method",
          attributeType: "string",
          attributeSource: { source_type: "sentry" },
        },
      ],
    });

    const out = await run(
      { web: true, type: "string" },
      "my-org/web",
      "http.request.method",
    );

    expect(openSpy).not.toHaveBeenCalled();
    expect(JSON.parse(out)).toMatchObject({ details: "basic" });
  });
});
