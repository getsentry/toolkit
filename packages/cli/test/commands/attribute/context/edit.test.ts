/**
 * Attribute Context Edit Command Tests
 *
 * Tests for `sentry attribute context edit` in
 * src/commands/attribute/context/edit.ts, against the real API layer with a
 * mocked fetch: which fields the PUT sends, input rejected before any
 * request, finding the datasets, project vs. organization-wide context,
 * and how Sentry's errors are explained.
 */

import { safeParse } from "valibot";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { editCommand } from "../../../../src/commands/attribute/context/edit.js";
import { DEFAULT_SENTRY_URL } from "../../../../src/lib/constants.js";
import { setAuthToken } from "../../../../src/lib/db/auth.js";
import { setOrgRegion } from "../../../../src/lib/db/regions.js";
import {
  ApiError,
  ResolutionError,
  ValidationError,
} from "../../../../src/lib/errors.js";
import { resetAuthenticatedFetch } from "../../../../src/lib/sentry-client.js";
import { AttributeContextEditOutputSchema } from "../../../../src/output-schemas/attribute.js";
import { loadCommand, mockFetch, useTestConfigDir } from "../../../helpers.js";

vi.mock("../../../../src/lib/resolve-target.js", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../../../src/lib/resolve-target.js")
    >();
  const { mockFunctionExports } = await import("../../../mock-exports.js");
  return mockFunctionExports(actual);
});
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for vi.mocked access
import * as resolveTarget from "../../../../src/lib/resolve-target.js";

vi.mock(
  "../../../../src/commands/attribute/context/shared.js",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../../../src/commands/attribute/context/shared.js")
      >();
    const { mockFunctionExports } = await import("../../../mock-exports.js");
    return mockFunctionExports(actual);
  },
);
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for vi.mocked access
import * as shared from "../../../../src/commands/attribute/context/shared.js";

useTestConfigDir("attribute-context-edit-");

const projectSpy = vi.mocked(resolveTarget.resolveProjectBoundTarget);
const orgSpy = vi.mocked(resolveTarget.resolveOrgOptionalTarget);
const findSpy = vi.mocked(shared.findAttributeDatasets);

/** One dataset's context as Sentry returns it. */
function savedContext(
  dataset: string,
  overrides: Record<string, unknown> = {},
) {
  return {
    id: dataset === "spans" ? "1" : "2",
    attributeKey: "cart.total",
    dataset,
    attributeType: "number",
    project: "42",
    brief: "Cart total in USD",
    additionalContext: null,
    examples: [],
    dateCreated: "2026-12-14T12:00:00Z",
    dateUpdated: "2026-12-14T12:00:00Z",
    ...overrides,
  };
}

let originalFetch: typeof globalThis.fetch;
let requests: Request[];

/** Answer every request with `status` and `body`, recording each one. */
function respond(status: number, body?: unknown) {
  globalThis.fetch = mockFetch(async (input, init) => {
    requests.push(new Request(input, init));
    return body === undefined
      ? new Response(null, { status })
      : Response.json(body, { status });
  });
}

/** Answer a PUT with the saved context in each of `datasets`. */
function respondSaved(datasets: string[], overrides = {}) {
  respond(200, {
    contexts: datasets.map((d) => savedContext(d, overrides)),
  });
}

/** The one PUT the command sent. */
function sentPut(): { url: URL; body: Promise<unknown> } {
  expect(requests).toHaveLength(1);
  const [request] = requests as [Request];
  expect(request.method).toBe("PUT");
  return { url: new URL(request.url), body: request.json() };
}

/** Flags as Stricli would hand them to func (defaults applied). */
type Flags = Record<string, unknown>;

async function run(
  flags: Flags,
  ...args: string[]
): Promise<{ stdout: string; stderr: string }> {
  const stdoutWrite = vi.fn((_chunk: string) => true);
  const stderrWrite = vi.fn((_chunk: string) => true);
  const context = {
    stdout: { write: stdoutWrite, isTTY: false },
    stderr: { write: stderrWrite },
    cwd: "/tmp",
    commandPrefix: ["sentry", "attribute", "context", "edit"],
  };
  const func = await loadCommand(editCommand);
  await func.call(context, { json: false, ...flags }, ...args);
  const join = (spy: typeof stdoutWrite) =>
    spy.mock.calls.map((c) => c[0]).join("");
  return { stdout: join(stdoutWrite), stderr: join(stderrWrite) };
}

/** Run with `--json` and return the parsed output. */
async function runJson(flags: Flags, ...args: string[]): Promise<unknown> {
  const { stdout } = await run({ ...flags, json: true }, ...args);
  return JSON.parse(stdout);
}

beforeEach(() => {
  originalFetch = globalThis.fetch;
  requests = [];
  resetAuthenticatedFetch();
  setAuthToken("test-token");
  setOrgRegion("test-org", DEFAULT_SENTRY_URL);
  projectSpy.mockResolvedValue({ org: "test-org", project: "web" });
  orgSpy.mockResolvedValue({ org: "test-org" });
  findSpy.mockResolvedValue(["spans"]);
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  resetAuthenticatedFetch();
  projectSpy.mockReset();
  orgSpy.mockReset();
  findSpy.mockReset();
});

describe("fields sent", () => {
  test.each([
    {
      given: "a brief",
      flags: {},
      words: ["Cart", "total", "in", "USD"],
      sent: { brief: "Cart total in USD" },
    },
    {
      given: "--details",
      flags: { details: "Includes tax." },
      words: [],
      sent: { additionalContext: "Includes tax." },
    },
    {
      given: "--example",
      flags: { example: ["19.99", "250", "0"] },
      words: [],
      sent: { examples: ["19.99", "250", "0"] },
    },
  ])(
    "$given alone sends only that field, with the type and datasets",
    async ({ flags, words, sent }) => {
      respondSaved(["spans"]);

      await run(flags, "test-org/web", "cart.total", ...words);

      const { url, body } = sentPut();
      expect(url.pathname).toBe(
        "/api/0/organizations/test-org/trace-items/attributes/cart.total/context/",
      );
      expect([...url.searchParams]).toEqual([["project", "web"]]);
      expect(await body).toEqual({
        attributeType: "string",
        datasets: ["spans"],
        ...sent,
      });
    },
  );

  test("an --example with a comma is one example, not a list", async () => {
    respondSaved(["spans"]);

    await run({ example: ["red, green"] }, "test-org/web", "color");

    expect(await sentPut().body).toMatchObject({ examples: ["red, green"] });
  });

  test("a typed key sends the name and the key's type", async () => {
    respondSaved(["spans"]);

    await run({}, "test-org/web", "tags[cart.total,number]", "Cart total");

    const { url, body } = sentPut();
    expect(url.pathname).toContain("/attributes/cart.total/context/");
    expect(await body).toMatchObject({ attributeType: "number" });
    expect(findSpy).toHaveBeenCalledWith(
      "test-org",
      expect.objectContaining({
        name: "cart.total",
        type: "number",
        key: "tags[cart.total,number]",
      }),
      "web",
    );
  });

  test("--type sets the type of a plain name", async () => {
    respondSaved(["spans"]);

    await run({ type: "boolean" }, "test-org/web", "is_vip", "VIP customer");

    expect(await sentPut().body).toMatchObject({ attributeType: "boolean" });
  });
});

describe("rejected before any request", () => {
  test("nothing to change", async () => {
    respond(500);

    await expect(run({}, "test-org/web", "cart.total")).rejects.toThrow(
      new ValidationError(
        "Nothing to change: pass a brief, --details, or --example.",
        "brief",
      ),
    );
    await expect(
      run({ example: [] }, "test-org/web", "cart.total"),
    ).rejects.toThrow(/Nothing to change/);
    expect(requests).toEqual([]);
    expect(findSpy).not.toHaveBeenCalled();
  });

  test("an empty --details is rejected by its parser; a value is trimmed", () => {
    const { parse } = editCommand.parameters.flags!["details"] as {
      parse: (value: string) => string;
    };
    expect(() => parse("   ")).toThrow(ValidationError);
    expect(() => parse("")).toThrow(/--details can't be empty/);
    expect(parse("  Includes tax. ")).toBe("Includes tax.");
  });

  test("an array attribute", async () => {
    respond(500);

    await expect(
      run({}, "test-org/web", "tags[ids,array]", "IDs"),
    ).rejects.toThrow(/is an array attribute/);
    expect(requests).toEqual([]);
  });
});

describe("datasets", () => {
  test("defaults to the datasets the attribute is in", async () => {
    findSpy.mockResolvedValue(["spans", "logs"]);
    respondSaved(["spans", "logs"]);

    await run({}, "test-org/web", "cart.total", "Cart total");

    expect(findSpy).toHaveBeenCalledWith(
      "test-org",
      expect.objectContaining({
        name: "cart.total",
        type: "string",
        key: undefined,
      }),
      "web",
    );
    expect(await sentPut().body).toMatchObject({
      datasets: ["spans", "logs"],
    });
  });

  test("an attribute in no dataset is an error that suggests --type only when it was left out", async () => {
    findSpy.mockResolvedValue(undefined);
    respond(500);

    const error = await run({}, "test-org/web", "cart.total", "Cart").catch(
      (e: unknown) => e,
    );
    const typed = await run(
      { type: "number" },
      "test-org/web",
      "cart.total",
      "Cart",
    ).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ResolutionError);
    expect((error as Error).message).toMatch(
      /cart\.total.*wasn't found in test-org\/web/,
    );
    expect((error as Error).message).toContain("attribute list");
    expect((error as Error).message).toContain(
      "It may not be a string attribute",
    );
    expect(typed).toBeInstanceOf(ResolutionError);
    expect((typed as Error).message).not.toContain("may not be a string");
    expect(requests).toEqual([]);
  });

  test("--dataset skips the lookup; repeated and comma-separated values are merged", async () => {
    respondSaved(["logs", "tracemetrics"]);

    await run(
      { dataset: ["logs,metrics", "logs"] },
      "test-org/web",
      "cart.total",
      "Cart total",
    );

    expect(findSpy).not.toHaveBeenCalled();
    expect(await sentPut().body).toMatchObject({
      datasets: ["logs", "tracemetrics"],
    });
  });

  test("an unknown --dataset is rejected before any request", async () => {
    respond(500);

    await expect(
      run({ dataset: ["traces"] }, "test-org/web", "cart.total", "Cart"),
    ).rejects.toThrow(/Invalid dataset "traces"/);
    expect(requests).toEqual([]);
  });
});

describe("target", () => {
  test("<org>/ saves organization-wide context as project -1", async () => {
    respondSaved(["spans"], { project: null });

    const output = await runJson({}, "test-org/", "cart.total", "Cart");

    expect(sentPut().url.searchParams.get("project")).toBe("-1");
    expect(output).toMatchObject({ org: "test-org", project: null });
    expect(projectSpy).not.toHaveBeenCalled();
    expect(findSpy).toHaveBeenCalledWith("test-org", expect.anything(), "-1");
  });
});

describe("Sentry's errors", () => {
  test("404 means the feature isn't enabled", async () => {
    respond(404);

    const error = await run({}, "test-org/web", "cart.total", "Cart").catch(
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(404);
    expect((error as Error).message).toBe(
      "Attribute context isn't available for organization 'test-org': it needs the data-browsing-attribute-context feature.",
    );
  });

  test("a reserved Sentry attribute says context is for custom attributes", async () => {
    respond(400, {
      detail:
        "`http.url` is a reserved sentry attribute in spans, therefore its context cannot be changed.",
    });

    const error = await run({}, "test-org/web", "http.url", "URL").catch(
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(ValidationError);
    expect((error as Error).message).toContain(
      "is a reserved sentry attribute in spans",
    );
    expect((error as Error).message).toContain(
      "Context can only be saved for custom attributes.",
    );
  });

  test("an attribute Sentry can't find points to attribute list", async () => {
    respond(400, { detail: "Attribute `cart.total` was not found in logs." });

    const error = await run(
      { dataset: ["logs"] },
      "test-org/web",
      "cart.total",
      "Cart",
    ).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ResolutionError);
    expect((error as Error).message).toMatch(
      /wasn't found in logs data in test-org\/web/,
    );
    expect((error as Error).message).toContain("attribute list");
  });

  test("a missing brief in a new dataset asks for one", async () => {
    respond(400, {
      brief: ["A brief is required to create context for logs."],
    });

    const error = await run(
      { dataset: ["logs"], details: "More" },
      "test-org/web",
      "cart.total",
    ).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ValidationError);
    expect((error as Error).message).toBe(
      "'cart.total' has no context in logs yet: pass a brief to create it.",
    );
  });

  test("a missing brief in one of several datasets also suggests --dataset", async () => {
    findSpy.mockResolvedValue(["spans", "tracemetrics"]);
    respond(400, {
      brief: ["A brief is required to create context for tracemetrics."],
    });

    const error = await run(
      { example: ["10"] },
      "test-org/web",
      "cart.total",
    ).catch((e: unknown) => e);

    expect((error as Error).message).toBe(
      "'cart.total' has no context in metrics yet: pass a brief to create it. Or pass --dataset to edit only the datasets that already have context.",
    );
  });

  test("other errors are passed through", async () => {
    respond(403, { detail: "You do not have permission." });

    const error = await run({}, "test-org/web", "cart.total", "Cart").catch(
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(403);
  });
});

describe("output", () => {
  test("--json output matches the documented schema", async () => {
    findSpy.mockResolvedValue(["spans", "logs"]);
    respondSaved(["spans", "logs"], {
      additionalContext: "Includes tax.",
      examples: ["10", "25"],
    });

    const output = await runJson(
      { type: "number" },
      "test-org/web",
      "cart.total",
      "Cart total in USD",
    );

    const parsed = safeParse(AttributeContextEditOutputSchema, output);
    expect(parsed.issues).toBeUndefined();
    expect(output).toEqual({
      org: "test-org",
      project: "web",
      attribute: "cart.total",
      type: "number",
      contexts: [
        savedContext("spans", {
          additionalContext: "Includes tax.",
          examples: ["10", "25"],
        }),
        savedContext("logs", {
          additionalContext: "Includes tax.",
          examples: ["10", "25"],
        }),
      ],
    });
  });

  test("human output shows each dataset's context and points to attribute view", async () => {
    respondSaved(["spans"], { examples: ["10", "25"] });

    const { stdout, stderr } = await run(
      { type: "number" },
      "test-org/web",
      "cart.total",
      "Cart total in USD",
    );

    const all = stdout + stderr;
    expect(stdout).toContain("Saved context for");
    expect(stdout).toContain("Cart total in USD");
    expect(stdout).toContain("10, 25");
    expect(all).toMatch(/attribute view test-org\/web '?cart\.total'?/);
  });
});
