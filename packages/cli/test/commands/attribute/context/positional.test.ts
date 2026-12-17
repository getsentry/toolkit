/**
 * Attribute Context Positional Tests
 *
 * Tests for the arguments of the `sentry attribute context` commands in
 * src/commands/attribute/context/positional.ts: telling the target from the
 * attribute, reading the brief, details, or examples after it, rejecting
 * bad input, and
 * resolving the target. Organization-wide context and the `delete`
 * command's refusal of an auto-detected target are covered by the
 * command tests.
 */

import { vOrganizationTraceItemAttributeContextPut } from "@sentry/api/valibot";
import { safeParse } from "valibot";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  contextProjectParam,
  MAX_BRIEF_LENGTH,
  parseContextDeleteArguments,
  parseContextBriefArguments,
  parseContextDetailsArguments,
  parseContextExamplesArguments,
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

describe("parseContextBriefArguments", () => {
  test("without a target, the first argument is the attribute and the words after it the value", () => {
    expect(parseContextBriefArguments(["cart.total", "Cart"])).toEqual({
      target: { type: "auto-detect" },
      baseUrl: undefined,
      attribute: "cart.total",
      value: "Cart",
    });
    expect(
      parseContextBriefArguments(["cart.total", "Cart", "total in", "USD"]),
    ).toMatchObject({ attribute: "cart.total", value: "Cart total in USD" });
  });

  test("a first argument with a slash is the project", () => {
    const input = parseContextBriefArguments([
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
    expect(input.value).toBe("Cart total in USD");
  });

  test("<org>/ is the whole organization", () => {
    const input = parseContextBriefArguments(["my-org/", "cart.total", "Cart"]);
    expect(input.target).toMatchObject({ type: "org-all", org: "my-org" });
    expect(input.attribute).toBe("cart.total");
  });

  test("a project settings URL is the project, and its server is returned", () => {
    const input = parseContextBriefArguments([
      "https://sentry.io/settings/my-org/projects/web/",
      "cart.total",
      "Cart",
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
      parseContextBriefArguments([
        "https://sentry.io/organizations/my-org/projects/web/",
        "cart.total",
      ]),
    ).toThrow(ValidationError);
  });

  test("a typed key is the attribute, even with a slash in its name", () => {
    const input = parseContextBriefArguments([
      "tags[checkout/step,string]",
      "Checkout step",
    ]);
    expect(input.target.type).toBe("auto-detect");
    expect(input.attribute).toBe("tags[checkout/step,string]");
    expect(input.value).toBe("Checkout step");
  });

  test("requires a brief that isn't blank", () => {
    expect(() => parseContextBriefArguments(["cart.total"])).toThrow(
      ContextError,
    );
    expect(() =>
      parseContextBriefArguments(["test-org/web", "cart.total", "  "]),
    ).toThrow(/Brief/);
  });

  test("accepts a brief of exactly the maximum length", () => {
    const brief = "a".repeat(MAX_BRIEF_LENGTH);
    expect(parseContextBriefArguments(["cart.total", brief]).value).toBe(brief);
  });

  test("the maximum length is the SDK request schema's", () => {
    const { brief } = vOrganizationTraceItemAttributeContextPut.entries;
    expect(safeParse(brief, "a".repeat(MAX_BRIEF_LENGTH)).success).toBe(true);
    expect(safeParse(brief, "a".repeat(MAX_BRIEF_LENGTH + 1)).success).toBe(
      false,
    );
  });

  test("rejects a brief longer than Sentry allows", () => {
    expect(() =>
      parseContextBriefArguments([
        "cart.total",
        "a".repeat(MAX_BRIEF_LENGTH + 1),
      ]),
    ).toThrow(ValidationError);
  });

  test("requires an attribute", () => {
    expect(() => parseContextBriefArguments([])).toThrow(ContextError);
    expect(() => parseContextBriefArguments(["my-org/web"])).toThrow(
      ContextError,
    );
  });
});

// The target is parsed as for `edit` above; these cover what differs.

describe("parseContextDetailsArguments", () => {
  test("the words after the attribute are the details", () => {
    expect(
      parseContextDetailsArguments([
        "my-org/web",
        "cart.total",
        "Includes tax",
        "and shipping.",
      ]),
    ).toMatchObject({
      target: { type: "explicit", org: "my-org", project: "web" },
      attribute: "cart.total",
      value: "Includes tax and shipping.",
    });
  });

  test("requires details that aren't blank, and an attribute", () => {
    expect(() => parseContextDetailsArguments(["cart.total"])).toThrow(
      /Details/,
    );
    expect(() => parseContextDetailsArguments(["cart.total", " "])).toThrow(
      ContextError,
    );
    expect(() => parseContextDetailsArguments(["my-org/web"])).toThrow(
      /Attribute name/,
    );
  });
});

describe("parseContextExamplesArguments", () => {
  test("each argument after the attribute is one example, trimmed", () => {
    expect(
      parseContextExamplesArguments([
        "my-org/",
        "color",
        "red, green",
        " light blue ",
      ]),
    ).toMatchObject({
      target: { type: "org-all", org: "my-org" },
      attribute: "color",
      value: ["red, green", "light blue"],
    });
  });

  test("requires at least one example, none of them blank", () => {
    expect(() => parseContextExamplesArguments(["cart.total"])).toThrow(
      ContextError,
    );
    expect(() =>
      parseContextExamplesArguments(["cart.total", "10", "  "]),
    ).toThrow(ValidationError);
  });
});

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
    commandName: "attribute context brief",
    usageHint: "sentry attribute context brief <attribute>",
  };

  afterEach(() => {
    projectSpy.mockReset();
    orgSpy.mockReset();
    applyUrlSpy.mockReset();
  });

  test("resolves an auto-detected target to a project, never the whole organization", async () => {
    projectSpy.mockResolvedValue({ org: "my-org", project: "web" });

    const target = await resolveContextTarget(
      parseContextBriefArguments(["cart.total", "Cart"]),
      "/tmp",
      options,
    );

    expect(target).toEqual({ org: "my-org", project: "web" });
    expect(contextProjectParam(target)).toBe("web");
    expect(projectSpy).toHaveBeenCalledWith(
      { type: "auto-detect" },
      "/tmp",
      "attribute context brief",
      { usageHint: options.usageHint },
    );
    expect(orgSpy).not.toHaveBeenCalled();
  });

  test("applies a pasted URL's server before resolving", async () => {
    projectSpy.mockResolvedValue({ org: "my-org", project: "web" });
    applyUrlSpy.mockImplementation(() => undefined);

    await resolveContextTarget(
      parseContextBriefArguments([
        "https://sentry.example.com/settings/my-org/projects/web/",
        "cart.total",
        "Cart",
      ]),
      "/tmp",
      options,
    );

    expect(applyUrlSpy).toHaveBeenCalledWith("https://sentry.example.com");
  });
});
