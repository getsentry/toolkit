/**
 * Attribute Context Delete Command Tests
 *
 * Tests for `sentry attribute context delete` in
 * src/commands/attribute/context/delete.ts, with its real destructive-command
 * guard and the real API layer behind a mocked fetch: which datasets it
 * deletes from, the explicit-target, non-interactive and confirmation
 * gates, dry runs, Sentry's errors, and the organization-wide hint.
 */

import { safeParse } from "valibot";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { deleteCommand } from "../../../../src/commands/attribute/context/delete.js";
import { DEFAULT_SENTRY_URL } from "../../../../src/lib/constants.js";
import { setAuthToken } from "../../../../src/lib/db/auth.js";
import { setOrgRegion } from "../../../../src/lib/db/regions.js";
import { ApiError, ContextError } from "../../../../src/lib/errors.js";
import { resetAuthenticatedFetch } from "../../../../src/lib/sentry-client.js";
import { AttributeContextDeleteOutputSchema } from "../../../../src/output-schemas/attribute.js";
import { loadCommand, mockFetch, useTestConfigDir } from "../../../helpers.js";

const { mockIsatty } = vi.hoisted(() => ({ mockIsatty: vi.fn(() => false) }));

vi.mock("node:tty", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:tty")>();
  return {
    ...actual,
    isatty: mockIsatty,
    default: { ...actual, isatty: mockIsatty },
  };
});

vi.mock("../../../../src/lib/mutate-command.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../../src/lib/mutate-command.js")
  >()),
  confirmByTyping: vi.fn(),
}));
import { confirmByTyping } from "../../../../src/lib/mutate-command.js";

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

useTestConfigDir("attribute-context-delete-");

const projectSpy = vi.mocked(resolveTarget.resolveProjectBoundTarget);
const orgSpy = vi.mocked(resolveTarget.resolveOrgOptionalTarget);
const contextsSpy = vi.mocked(shared.findOwnContexts);

/** The context the target has of its own in `dataset`. */
function own(dataset: "spans" | "logs" | "tracemetrics"): shared.OwnContext {
  return {
    dataset,
    brief: "Cart total in USD",
    additionalContext: null,
    examples: ["10"],
  };
}
const confirmSpy = vi.mocked(confirmByTyping);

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

/** The one DELETE the command sent. */
function sentDelete(): URL {
  expect(requests).toHaveLength(1);
  const [request] = requests as [Request];
  expect(request.method).toBe("DELETE");
  return new URL(request.url);
}

const defaultFlags = {
  yes: false,
  force: false,
  "dry-run": false,
  json: false,
};

async function run(
  flags: Record<string, unknown>,
  ...args: string[]
): Promise<{ stdout: string; stderr: string }> {
  const stdoutWrite = vi.fn((_chunk: string) => true);
  const stderrWrite = vi.fn((_chunk: string) => true);
  const context = {
    stdout: { write: stdoutWrite, isTTY: false },
    stderr: { write: stderrWrite },
    cwd: "/tmp",
    commandPrefix: ["sentry", "attribute", "context", "delete"],
  };
  const func = await loadCommand(deleteCommand);
  await func.call(context, { ...defaultFlags, ...flags }, ...args);
  const join = (spy: typeof stdoutWrite) =>
    spy.mock.calls.map((c) => c[0]).join("");
  return { stdout: join(stdoutWrite), stderr: join(stderrWrite) };
}

beforeEach(() => {
  originalFetch = globalThis.fetch;
  requests = [];
  resetAuthenticatedFetch();
  setAuthToken("test-token");
  setOrgRegion("test-org", DEFAULT_SENTRY_URL);
  mockIsatty.mockReset().mockReturnValue(false);
  confirmSpy.mockReset().mockResolvedValue(true);
  projectSpy.mockResolvedValue({ org: "test-org", project: "web" });
  orgSpy.mockResolvedValue({ org: "test-org" });
  contextsSpy.mockResolvedValue([own("spans")]);
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  resetAuthenticatedFetch();
  projectSpy.mockReset();
  orgSpy.mockReset();
  contextsSpy.mockReset();
});

describe("datasets", () => {
  test("--yes deletes from the datasets with context of their own, with its type", async () => {
    contextsSpy.mockResolvedValue([own("spans"), own("logs")]);
    respond(204);

    await run({ yes: true }, "test-org/web", "cart.total");

    const url = sentDelete();
    expect(url.pathname).toBe(
      "/api/0/organizations/test-org/trace-items/attributes/cart.total/context/",
    );
    expect(url.searchParams.getAll("dataset")).toEqual(["spans", "logs"]);
    expect(url.searchParams.get("attributeType")).toBe("string");
    expect(url.searchParams.get("project")).toBe("web");
    expect(contextsSpy).toHaveBeenCalledWith(
      "test-org",
      expect.objectContaining({
        name: "cart.total",
        type: "string",
        key: undefined,
      }),
      { org: "test-org", project: "web" },
      ["spans", "logs", "tracemetrics"],
    );
  });

  test("an attribute that wasn't stored lately is deleted from all three, unseen", async () => {
    contextsSpy.mockResolvedValue(undefined);
    respond(204);

    await run({ yes: true }, "test-org/web", "cart.total");

    expect(sentDelete().searchParams.getAll("dataset")).toEqual([
      "spans",
      "logs",
      "tracemetrics",
    ]);
  });

  test("--dataset only looks in those datasets", async () => {
    contextsSpy.mockResolvedValue([own("tracemetrics")]);
    respond(204);

    await run(
      { yes: true, dataset: ["metrics"] },
      "test-org/web",
      "tags[cart.total,number]",
    );

    const url = sentDelete();
    expect(contextsSpy.mock.calls[0]?.[3]).toEqual(["tracemetrics"]);
    expect(url.searchParams.getAll("dataset")).toEqual(["tracemetrics"]);
    expect(url.searchParams.get("attributeType")).toBe("number");
  });

  test("with no context of the target's own, deletes nothing and says so", async () => {
    contextsSpy.mockResolvedValue([]);
    respond(500);

    const human = await run({ yes: true }, "test-org/web", "cart.total");
    const json = await run(
      { yes: true, json: true },
      "test-org/web",
      "cart.total",
    );

    expect(human.stdout).toContain("has no context of its own to delete");
    expect(JSON.parse(json.stdout)).toMatchObject({
      datasets: [],
      deleted: false,
    });
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(requests).toEqual([]);
  });
});

describe("gates", () => {
  test("an auto-detected target is refused before any lookup", async () => {
    respond(500);

    const error = await run({ yes: true }, "cart.total").catch(
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(ContextError);
    expect((error as Error).message).toContain(
      "Auto-detection is disabled for destructive operations",
    );
    expect(projectSpy).not.toHaveBeenCalled();
    expect(contextsSpy).not.toHaveBeenCalled();
    expect(requests).toEqual([]);
  });

  test("without --yes, a non-interactive run is refused", async () => {
    respond(500);

    await expect(run({}, "test-org/web", "cart.total")).rejects.toThrow(
      /Destructive operation refused in non-interactive mode/,
    );
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(requests).toEqual([]);
  });

  test("an interactive run asks for the attribute name and deletes when confirmed", async () => {
    mockIsatty.mockReturnValue(true);
    contextsSpy.mockResolvedValue([own("spans"), own("tracemetrics")]);
    respond(204);

    await run({}, "test-org/web", "cart.total");

    expect(confirmSpy).toHaveBeenCalledExactlyOnceWith(
      "cart.total",
      "spans: Cart total in USD\nmetrics: Cart total in USD\nType 'cart.total' to delete its context from spans, metrics in test-org/web:",
    );
    sentDelete();
  });

  test("a declined confirmation deletes nothing and says so", async () => {
    mockIsatty.mockReturnValue(true);
    confirmSpy.mockResolvedValue(false);
    respond(500);

    const human = await run({}, "test-org/web", "cart.total");
    const json = await run({ json: true }, "test-org/web", "cart.total");

    expect(human.stdout.trim()).toBe("Cancelled.");
    expect(JSON.parse(json.stdout)).toMatchObject({ deleted: false });
    expect(requests).toEqual([]);
  });
});

describe("dry run", () => {
  test("--dry-run sends no DELETE and says what it would delete", async () => {
    respond(500);

    const { stdout } = await run(
      { "dry-run": true },
      "test-org/web",
      "cart.total",
    );

    expect(stdout).toContain("Would delete the following context for");
    expect(stdout).toContain("test-org/web");
    expect(stdout).toContain("Cart total in USD");
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(requests).toEqual([]);
  });

  test("--dry-run --json matches the documented schema", async () => {
    contextsSpy.mockResolvedValue([own("spans"), own("logs")]);

    const { stdout } = await run(
      { "dry-run": true, json: true },
      "test-org/",
      "cart.total",
    );

    const output: unknown = JSON.parse(stdout);
    expect(
      safeParse(AttributeContextDeleteOutputSchema, output).issues,
    ).toBeUndefined();
    expect(output).toEqual({
      org: "test-org",
      project: null,
      attribute: "cart.total",
      type: "string",
      datasets: ["spans", "logs"],
      contexts: [own("spans"), own("logs")],
      deleted: false,
      dryRun: true,
    });
    expect(requests).toEqual([]);
  });
});

// Each of Sentry's errors is explained in the `edit` tests; this checks
// that `delete` explains them too.
describe("Sentry's errors", () => {
  test("404 means the feature isn't enabled", async () => {
    respond(404);

    const error = await run({ yes: true }, "test-org/web", "cart.total").catch(
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(ApiError);
    expect((error as Error).message).toContain(
      "needs the data-browsing-attribute-context feature",
    );
  });
});

describe("output", () => {
  test("deleting a project's context notes the organization-wide fallback", async () => {
    respond(204);

    const { stdout, stderr } = await run(
      { yes: true },
      "test-org/web",
      "cart.total",
    );

    expect(stdout).toContain("Deleted the context for");
    expect(stdout).not.toContain("Cart total in USD");
    expect(stdout + stderr).toContain(
      "web now shows test-org's organization-wide context for cart.total, if it has one.",
    );
  });

  test("deleting organization-wide context has no fallback hint and sends project -1", async () => {
    respond(204);

    const { stdout, stderr } = await run(
      { yes: true },
      "test-org/",
      "cart.total",
    );

    expect(sentDelete().searchParams.get("project")).toBe("-1");
    expect(stdout).toContain("(all projects)");
    expect(stdout + stderr).not.toContain("organization-wide context");
  });

  test("--json reports the deletion and matches the documented schema", async () => {
    respond(204);

    const { stdout } = await run(
      { yes: true, json: true },
      "test-org/web",
      "cart.total",
    );

    const output: unknown = JSON.parse(stdout);
    expect(
      safeParse(AttributeContextDeleteOutputSchema, output).issues,
    ).toBeUndefined();
    expect(output).toEqual({
      org: "test-org",
      project: "web",
      attribute: "cart.total",
      type: "string",
      datasets: ["spans"],
      contexts: [own("spans")],
      deleted: true,
    });
  });
});
