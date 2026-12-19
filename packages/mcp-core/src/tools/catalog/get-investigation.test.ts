import { describe, expect, it } from "vitest";
import { UserInputError } from "../../api-client";
import { getServerContext } from "../../test-setup";
import {
  assertStructuredOnlyResult,
  getStructuredContent,
} from "../../test-utils/structured-content.js";
import getInvestigation, {
  getInvestigationOutputSchema,
} from "./get-investigation.js";

const context = getServerContext();

describe("get_investigation", () => {
  it("returns the investigation's summary and blocks in order", async () => {
    const result = await getInvestigation.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        regionUrl: null,
        investigationId: "42",
      },
      context,
    );

    assertStructuredOnlyResult(result);
    const structuredContent = getStructuredContent(result);
    expect(getInvestigation.outputSchema).toBe(getInvestigationOutputSchema);
    expect(getInvestigationOutputSchema.parse(structuredContent)).toEqual(
      structuredContent,
    );
    expect(structuredContent).toMatchInlineSnapshot(`
      {
        "blocks": [
          {
            "finding": null,
            "id": "101",
            "kind": "text",
            "outputStatus": "available",
            "text": "Checkout latency rose after the 2.4.0 release.",
            "title": "Summary",
          },
          {
            "finding": null,
            "id": "102",
            "kind": "query",
            "outputStatus": "available",
            "text": "p95(span.duration) by release where transaction:/checkout",
            "title": "Checkout p95 by release",
          },
          {
            "finding": "db.query SELECT cart_item runs once per item, 48 times per checkout.",
            "id": "103",
            "kind": "embed",
            "outputStatus": "available",
            "text": "",
            "title": "Slowest span",
          },
        ],
        "dateCreated": "2025-04-15T08:55:00.000000Z",
        "dateUpdated": "2025-04-15T09:10:00.000000Z",
        "investigationId": "42",
        "organizationSlug": "sentry-mcp-evals",
        "status": "active",
        "summary": "A new N+1 query in the cart serializer slowed checkout.",
        "summaryDescription": "p95 checkout latency rose from 320ms to 1.4s within ten minutes of the 2.4.0 deploy. Spans show one SELECT per cart item from CartItemSerializer.",
        "title": "Checkout latency after the 2.4.0 release",
        "url": "https://sentry-mcp-evals.sentry.io/seer/investigations/42/",
        "workflowStatus": "completed",
      }
    `);
  });

  it("explains a 404, which also means the organization has no investigations", async () => {
    await expect(
      getInvestigation.handler(
        {
          organizationSlug: "sentry-mcp-evals",
          regionUrl: null,
          investigationId: "999",
        },
        context,
      ),
    ).rejects.toThrow(
      new UserInputError(
        "Investigation 999 was not found in organization 'sentry-mcp-evals'. Check the ID, and that the organization has Seer investigations.",
      ),
    );
  });
});
