/**
 * Attribute Context Shared Helper Tests
 *
 * Tests for the lookups in src/commands/attribute/context/shared.ts:
 * findAttributeDatasets, the default datasets of `attribute context brief`,
 * `details`, and `examples`,
 * and findOwnContexts, the context `delete` shows and deletes.
 */

import { afterEach, describe, expect, test, vi } from "vitest";
import {
  type ContextAttribute,
  findAttributeDatasets,
  findOwnContexts,
} from "../../../../src/commands/attribute/context/shared.js";

vi.mock("../../../../src/lib/attribute-details.js", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../../../src/lib/attribute-details.js")
    >();
  const { mockFunctionExports } = await import("../../../mock-exports.js");
  return mockFunctionExports(actual);
});
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for vi.mocked access
import * as attributeDetails from "../../../../src/lib/attribute-details.js";

const viewSpy = vi.mocked(attributeDetails.fetchAttributeView);

const WEB = { org: "my-org", project: "web" };
const ORG_WIDE = { org: "my-org", project: undefined };

const CART_TOTAL: ContextAttribute = {
  name: "cart.total",
  type: "number",
  key: "tags[cart.total,number]",
  defaulted: false,
};

/** A basic view of the attribute, found in `datasets`. */
function viewIn(datasets: string[]): attributeDetails.AttributeView {
  return {
    details: "basic",
    attribute: {
      key: "tags[cart.total,number]",
      name: "cart.total",
      attributeType: "number",
      attributeSource: { source_type: "user" },
      datasets,
    },
  } as attributeDetails.AttributeView;
}

afterEach(() => {
  viewSpy.mockReset();
});

describe("findAttributeDatasets", () => {
  test("looks the attribute up by name, type, and key over 90 days", async () => {
    viewSpy.mockResolvedValue(viewIn(["spans"]));

    await findAttributeDatasets(WEB, CART_TOTAL);

    expect(viewSpy).toHaveBeenCalledExactlyOnceWith("my-org", {
      attributeName: "cart.total",
      attributeType: "number",
      key: "tags[cart.total,number]",
      project: "web",
      statsPeriod: "90d",
    });
  });

  test("returns the datasets in spans, logs, metrics order", async () => {
    viewSpy.mockResolvedValue(viewIn(["tracemetrics", "spans", "logs"]));

    await expect(findAttributeDatasets(ORG_WIDE, CART_TOTAL)).resolves.toEqual([
      "spans",
      "logs",
      "tracemetrics",
    ]);
  });

  test("leaves out datasets the context endpoint doesn't take", async () => {
    viewSpy.mockResolvedValue(viewIn(["logs", "preprod"]));

    await expect(findAttributeDatasets(WEB, CART_TOTAL)).resolves.toEqual([
      "logs",
    ]);
  });

  test("an attribute in no dataset gives undefined", async () => {
    viewSpy.mockResolvedValueOnce(undefined);
    viewSpy.mockResolvedValueOnce(viewIn(["preprod"]));

    await expect(
      findAttributeDatasets(WEB, CART_TOTAL),
    ).resolves.toBeUndefined();
    await expect(
      findAttributeDatasets(WEB, CART_TOTAL),
    ).resolves.toBeUndefined();
  });
});

describe("findOwnContexts", () => {
  const listSpy = vi.mocked(attributeDetails.findAttributeInEachDataset);

  /** A listed match whose context has these flags. */
  function listed(
    dataset: "spans" | "logs",
    context: { isCustom?: boolean; isProjectScoped?: boolean } | undefined,
  ) {
    return {
      dataset,
      match: {
        key: "cart.total",
        name: "cart.total",
        attributeType: "number",
        attributeSource: { source_type: "user" },
        context: context && {
          ...context,
          brief: `${dataset} brief`,
          details: ["Includes tax."],
          examples: [10, "25"],
        },
      },
    } as Awaited<
      ReturnType<typeof attributeDetails.findAttributeInEachDataset>
    >[number];
  }

  afterEach(() => {
    listSpy.mockReset();
  });

  test("for a project, keeps only the project's own context", async () => {
    listSpy.mockResolvedValue([
      listed("spans", { isCustom: true, isProjectScoped: true }),
      listed("logs", { isCustom: true }),
    ]);

    await expect(
      findOwnContexts(WEB, CART_TOTAL, ["spans", "logs"]),
    ).resolves.toEqual([
      {
        dataset: "spans",
        brief: "spans brief",
        additionalContext: "Includes tax.",
        examples: ["10", "25"],
      },
    ]);
    expect(listSpy).toHaveBeenCalledExactlyOnceWith("my-org", {
      attributeName: "cart.total",
      attributeType: "number",
      key: "tags[cart.total,number]",
      project: "web",
      datasets: ["spans", "logs"],
      statsPeriod: "90d",
    });
  });

  test("for the organization, keeps only organization-wide custom context", async () => {
    listSpy.mockResolvedValue([
      listed("spans", { isCustom: true }),
      listed("logs", undefined),
    ]);

    const contexts = await findOwnContexts(ORG_WIDE, CART_TOTAL, [
      "spans",
      "logs",
    ]);

    expect(contexts?.map((c) => c.dataset)).toEqual(["spans"]);
    expect(listSpy.mock.calls[0]?.[1].project).toBe("-1");
  });

  test("an attribute in no dataset gives undefined", async () => {
    listSpy.mockResolvedValue([]);

    await expect(
      findOwnContexts(WEB, CART_TOTAL, ["spans"]),
    ).resolves.toBeUndefined();
  });
});
