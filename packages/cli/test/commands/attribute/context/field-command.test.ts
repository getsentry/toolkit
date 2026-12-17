/**
 * Attribute Context Field Command Tests
 *
 * Tests for `sentry attribute context brief`, `details`, and `examples`,
 * built by src/commands/attribute/context/field-command.ts, against the real
 * API layer with a mocked fetch: which field each PUT sends, input rejected
 * before any request, finding the datasets, project vs. organization-wide
 * context, and how Sentry's errors are explained. What they share is tested
 * through `brief`.
 */

import { safeParse } from "valibot";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { briefCommand } from "../../../../src/commands/attribute/context/brief.js";
import { detailsCommand } from "../../../../src/commands/attribute/context/details.js";
import { examplesCommand } from "../../../../src/commands/attribute/context/examples.js";
import { DEFAULT_SENTRY_URL } from "../../../../src/lib/constants.js";
import { setAuthToken } from "../../../../src/lib/db/auth.js";
import { setOrgRegion } from "../../../../src/lib/db/regions.js";
import {
  ApiError,
  ResolutionError,
  ValidationError,
} from "../../../../src/lib/errors.js";
import { resetAuthenticatedFetch } from "../../../../src/lib/sentry-client.js";
import { AttributeContextSaveOutputSchema } from "../../../../src/output-schemas/attribute.js";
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

useTestConfigDir("attribute-context-field-");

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

/** The commands, by subcommand name. */
const COMMANDS = {
  brief: briefCommand,
  details: detailsCommand,
  examples: examplesCommand,
};

/** Run `attribute context brief`. */
function run(
  flags: Flags,
  ...args: string[]
): Promise<{ stdout: string; stderr: string }> {
  return runCommand("brief", flags, ...args);
}

async function runCommand(
  name: keyof typeof COMMANDS,
  flags: Flags,
  ...args: string[]
): Promise<{ stdout: string; stderr: string }> {
  const stdoutWrite = vi.fn((_chunk: string) => true);
  const stderrWrite = vi.fn((_chunk: string) => true);
  const context = {
    stdout: { write: stdoutWrite, isTTY: false },
    stderr: { write: stderrWrite },
    cwd: "/tmp",
    commandPrefix: ["sentry", "attribute", "context", name],
  };
  const func = await loadCommand(COMMANDS[name]);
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
      name: "brief",
      words: ["Cart", "total", "in", "USD"],
      sent: { brief: "Cart total in USD" },
    },
    {
      name: "details",
      words: ["Includes", "tax."],
      sent: { additionalContext: "Includes tax." },
    },
    {
      name: "examples",
      words: ["19.99", "250", "0"],
      sent: { examples: ["19.99", "250", "0"] },
    },
  ] as const)(
    "$name sends only its own field, with the type and datasets",
    async ({ name, words, sent }) => {
      respondSaved(["spans"]);

      await runCommand(name, {}, "test-org/web", "cart.total", ...words);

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

  test("an example with a comma or a space is one example", async () => {
    respondSaved(["spans"]);

    await runCommand(
      "examples",
      {},
      "test-org/web",
      "color",
      "red, green",
      "light blue",
    );

    expect(await sentPut().body).toMatchObject({
      examples: ["red, green", "light blue"],
    });
  });

  test("a typed key sends the name and the key's type", async () => {
    respondSaved(["spans"]);

    await run({}, "test-org/web", "tags[cart.total,number]", "Cart total");

    const { url, body } = sentPut();
    expect(url.pathname).toContain("/attributes/cart.total/context/");
    expect(await body).toMatchObject({ attributeType: "number" });
    expect(findSpy).toHaveBeenCalledWith(
      { org: "test-org", project: "web" },
      expect.objectContaining({
        name: "cart.total",
        type: "number",
        key: "tags[cart.total,number]",
      }),
    );
  });

  test("--type sets the type of a plain name", async () => {
    respondSaved(["spans"]);

    await run({ type: "boolean" }, "test-org/web", "is_vip", "VIP customer");

    expect(await sentPut().body).toMatchObject({ attributeType: "boolean" });
  });
});

describe("rejected before any request", () => {
  test.each([
    { name: "brief", missing: /Brief/ },
    { name: "details", missing: /Details/ },
    { name: "examples", missing: /Example value/ },
  ] as const)("$name without its value", async ({ name, missing }) => {
    respond(500);

    const error = await runCommand(
      name,
      {},
      "test-org/web",
      "cart.total",
    ).catch((e: unknown) => e);

    // Stricli wraps the positional's ContextError as a parse error
    expect((error as Error).message).toMatch(missing);
    expect(requests).toEqual([]);
    expect(findSpy).not.toHaveBeenCalled();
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
      { org: "test-org", project: "web" },
      expect.objectContaining({
        name: "cart.total",
        type: "string",
        key: undefined,
      }),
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
    expect(findSpy).toHaveBeenCalledWith(
      { org: "test-org", project: undefined },
      expect.anything(),
    );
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
      "Only custom attributes have context.",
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

  test.each([
    { name: "details", words: ["More"] },
    { name: "examples", words: ["10"] },
  ] as const)(
    "$name where there is no context points to attribute context brief",
    async ({ name, words }) => {
      findSpy.mockResolvedValue(["spans", "logs"]);
      // Sentry raises this field error after the PUT finds no context to update
      respond(400, {
        brief: ["A brief is required to create context for logs."],
      });

      const error = await runCommand(
        name,
        {},
        "test-org/web",
        "cart.total",
        ...words,
      ).catch((e: unknown) => e);
      const typed = await runCommand(
        name,
        { type: "number" },
        "test-org/",
        "cart.total",
        ...words,
      ).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ValidationError);
      expect((error as Error).message).toMatch(
        /^cart\.total has no context in logs in test-org\/web yet, so nothing was saved\. Give it a brief first: .*attribute context brief test-org\/web '?cart\.total'? <brief>\. Or use --dataset to save only where it has context\.$/,
      );
      expect((typed as Error).message).toMatch(
        /attribute context brief test-org\/ '?cart\.total'? <brief> --type number\./,
      );
    },
  );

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

    const parsed = safeParse(AttributeContextSaveOutputSchema, output);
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
