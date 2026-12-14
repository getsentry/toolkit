/**
 * Attribute Context Shared Helper Tests
 *
 * Tests for findAttributeDatasets in src/commands/attribute/context/shared.ts:
 * the default datasets of `attribute context edit` and `delete`, found from
 * the attribute's view.
 */

import { afterEach, describe, expect, test, vi } from "vitest";
import {
  type ContextAttribute,
  findAttributeDatasets,
} from "../../../../src/commands/attribute/context/shared.js";
import { ApiError } from "../../../../src/lib/errors.js";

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

    await findAttributeDatasets("my-org", CART_TOTAL, "web");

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

    await expect(
      findAttributeDatasets("my-org", CART_TOTAL, "-1"),
    ).resolves.toEqual(["spans", "logs", "tracemetrics"]);
  });

  test("leaves out datasets the context endpoint doesn't take", async () => {
    viewSpy.mockResolvedValue(viewIn(["logs", "preprod"]));

    await expect(
      findAttributeDatasets("my-org", CART_TOTAL, "web"),
    ).resolves.toEqual(["logs"]);
  });

  test("an attribute in no dataset gives undefined", async () => {
    viewSpy.mockResolvedValueOnce(undefined);
    viewSpy.mockResolvedValueOnce(viewIn(["preprod"]));

    await expect(
      findAttributeDatasets("my-org", CART_TOTAL, "web"),
    ).resolves.toBeUndefined();
    await expect(
      findAttributeDatasets("my-org", CART_TOTAL, "web"),
    ).resolves.toBeUndefined();
  });

  test("a 404 from the lookup gives undefined; other errors are thrown", async () => {
    viewSpy.mockRejectedValueOnce(new ApiError("Not found", 404));
    viewSpy.mockRejectedValueOnce(new ApiError("Forbidden", 403));

    await expect(
      findAttributeDatasets("my-org", CART_TOTAL, "web"),
    ).resolves.toBeUndefined();
    await expect(
      findAttributeDatasets("my-org", CART_TOTAL, "web"),
    ).rejects.toThrow("Forbidden");
  });
});
