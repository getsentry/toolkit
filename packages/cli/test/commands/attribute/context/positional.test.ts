/**
 * Attribute Context Positional Tests
 *
 * Tests for the arguments shared by `sentry attribute context edit` and
 * `delete` in src/commands/attribute/context/positional.ts: telling the
 * target from the attribute, joining the brief, rejecting bad input, and
 * resolving the target. Organization-wide context and the `delete`
 * command's refusal of an auto-detected target are covered by the
 * command tests.
 */

import { afterEach, describe, expect, test, vi } from "vitest";
import {
  contextProjectParam,
  MAX_BRIEF_LENGTH,
  parseContextDeleteArguments,
  parseContextEditArguments,
  resolveContextTarget,
} from "../../../../src/commands/attribute/context/positional.js";
import { ContextError, ValidationError } from "../../../../src/lib/errors.js";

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

vi.mock("../../../../src/lib/sentry-url-parser.js", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../../../src/lib/sentry-url-parser.js")
    >();
  const { mockFunctionExports } = await import("../../../mock-exports.js");
  return mockFunctionExports(actual);
});
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for vi.mocked access
import * as sentryUrlParser from "../../../../src/lib/sentry-url-parser.js";

const projectSpy = vi.mocked(resolveTarget.resolveProjectBoundTarget);
const orgSpy = vi.mocked(resolveTarget.resolveOrgOptionalTarget);
const applyUrlSpy = vi.mocked(sentryUrlParser.applySentryUrlContext);

describe("parseContextEditArguments", () => {
  test("without a target, the first argument is the attribute and the words after it the brief", () => {
    expect(parseContextEditArguments(["cart.total"])).toEqual({
      target: { type: "auto-detect" },
      baseUrl: undefined,
      attribute: "cart.total",
      brief: undefined,
    });
    expect(
      parseContextEditArguments(["cart.total", "Cart", "total in", "USD"]),
    ).toMatchObject({ attribute: "cart.total", brief: "Cart total in USD" });
  });

  test("a first argument with a slash is the project", () => {
    const input = parseContextEditArguments([
      "my-org/web",
      "cart.total",
      "Cart total in USD",
    ]);
    expect(input.target).toMatchObject({
      type: "explicit",
      org: "my-org",
      project: "web",
    });
    expect(input.attribute).toBe("cart.total");
    expect(input.brief).toBe("Cart total in USD");
  });

  test("<org>/ is the whole organization", () => {
    const input = parseContextEditArguments(["my-org/", "cart.total"]);
    expect(input.target).toMatchObject({ type: "org-all", org: "my-org" });
    expect(input.attribute).toBe("cart.total");
  });

  test("a project settings URL is the project, and its server is returned", () => {
    const input = parseContextEditArguments([
      "https://sentry.io/settings/my-org/projects/web/",
      "cart.total",
    ]);
    expect(input.target).toMatchObject({
      type: "explicit",
      org: "my-org",
      project: "web",
    });
    expect(input.baseUrl).toBe("https://sentry.io");
    expect(input.attribute).toBe("cart.total");
  });

  test("rejects a URL that only names the organization, rather than saving org-wide", () => {
    expect(() =>
      parseContextEditArguments([
        "https://sentry.io/organizations/my-org/projects/web/",
        "cart.total",
      ]),
    ).toThrow(ValidationError);
  });

  test("a typed key is the attribute, even with a slash in its name", () => {
    const input = parseContextEditArguments([
      "tags[checkout/step,string]",
      "Checkout step",
    ]);
    expect(input.target.type).toBe("auto-detect");
    expect(input.attribute).toBe("tags[checkout/step,string]");
    expect(input.brief).toBe("Checkout step");
  });

  test("blank brief words mean no brief", () => {
    expect(parseContextEditArguments(["cart.total", "  "]).brief).toBe(
      undefined,
    );
  });

  test("accepts a brief of exactly the maximum length", () => {
    const brief = "a".repeat(MAX_BRIEF_LENGTH);
    expect(parseContextEditArguments(["cart.total", brief]).brief).toBe(brief);
  });

  test("rejects a brief longer than Sentry allows", () => {
    expect(() =>
      parseContextEditArguments([
        "cart.total",
        "a".repeat(MAX_BRIEF_LENGTH + 1),
      ]),
    ).toThrow(ValidationError);
  });

  test("requires an attribute", () => {
    expect(() => parseContextEditArguments([])).toThrow(ContextError);
    expect(() => parseContextEditArguments(["my-org/web"])).toThrow(
      ContextError,
    );
  });
});

// The target is parsed as for `edit` above; these cover what differs.
describe("parseContextDeleteArguments", () => {
  test("takes the project and the attribute", () => {
    const input = parseContextDeleteArguments(["my-org/web", "cart.total"]);
    expect(input.target).toMatchObject({
      type: "explicit",
      org: "my-org",
      project: "web",
    });
    expect(input.attribute).toBe("cart.total");
  });

  test("leaves a missing target auto-detected for the command to refuse", () => {
    expect(parseContextDeleteArguments(["cart.total"]).target).toEqual({
      type: "auto-detect",
    });
  });

  test("rejects arguments after the attribute", () => {
    expect(() =>
      parseContextDeleteArguments(["my-org/web", "cart.total", "extra"]),
    ).toThrow(ValidationError);
  });

  test("requires an attribute", () => {
    expect(() => parseContextDeleteArguments([])).toThrow(ContextError);
    expect(() => parseContextDeleteArguments(["my-org/web"])).toThrow(
      ContextError,
    );
  });
});

describe("resolveContextTarget", () => {
  const options = {
    commandName: "attribute context edit",
    usageHint: "sentry attribute context edit <attribute>",
  };

  afterEach(() => {
    projectSpy.mockReset();
    orgSpy.mockReset();
    applyUrlSpy.mockReset();
  });

  test("resolves an auto-detected target to a project, never the whole organization", async () => {
    projectSpy.mockResolvedValue({ org: "my-org", project: "web" });

    const target = await resolveContextTarget(
      parseContextEditArguments(["cart.total"]),
      "/tmp",
      options,
    );

    expect(target).toEqual({ org: "my-org", project: "web" });
    expect(contextProjectParam(target)).toBe("web");
    expect(projectSpy).toHaveBeenCalledWith(
      { type: "auto-detect" },
      "/tmp",
      "attribute context edit",
      { usageHint: options.usageHint },
    );
    expect(orgSpy).not.toHaveBeenCalled();
  });

  test("applies a pasted URL's server before resolving", async () => {
    projectSpy.mockResolvedValue({ org: "my-org", project: "web" });
    applyUrlSpy.mockImplementation(() => undefined);

    await resolveContextTarget(
      parseContextEditArguments([
        "https://sentry.example.com/settings/my-org/projects/web/",
        "cart.total",
      ]),
      "/tmp",
      options,
    );

    expect(applyUrlSpy).toHaveBeenCalledWith("https://sentry.example.com");
  });
});
