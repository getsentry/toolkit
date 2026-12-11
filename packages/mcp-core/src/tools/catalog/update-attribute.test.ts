import { describe, expect, it } from "vitest";
import { UserInputError } from "../../errors";
import { getServerContext } from "../../test-setup.js";
import { isToolVisibleInMode } from "../types.js";
import updateAttribute from "./update-attribute.js";

describe("update_attribute", () => {
  it("is listed only in experimental mode", () => {
    expect(isToolVisibleInMode(updateAttribute, false)).toBe(false);
    expect(isToolVisibleInMode(updateAttribute, true)).toBe(true);
  });

  it("is not implemented yet", async () => {
    const error = await updateAttribute
      .handler(
        {
          organizationSlug: "sentry-mcp-evals",
          regionUrl: null,
          projectSlug: "cloudflare-mcp",
          dataset: "spans",
          attributeKey: "checkout.payment_processor",
          attributeType: "string",
          attributeSource: "sentry",
          brief: "The payment processor that handled the checkout.",
        },
        getServerContext(),
      )
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(UserInputError);
    expect((error as Error).message).toMatchInlineSnapshot(
      `"update_attribute is not available yet."`,
    );
  });
});
