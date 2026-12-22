import { mswServer } from "@sentry/mcp-server-mocks";
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it } from "vitest";
import { ZodError } from "zod";
import {
  ApiNotFoundError,
  ApiPermissionError,
  ApiServerError,
  ApiValidationError,
} from "../../api-client";
import { UserInputError } from "../../errors";
import { getServerContext } from "../../test-setup.js";
import {
  assertStructuredOnlyResult,
  getStructuredContent,
} from "../../test-utils/structured-content";
import { prepareToolParams } from "../catalog-runtime/availability";
import { isToolVisibleInMode } from "../types.js";
import deleteAttributeContext from "./delete-attribute-context.js";

const CONTEXT_URL =
  "https://sentry.io/api/0/organizations/sentry-mcp-evals/trace-items/attributes/custom.tier/context/";

type DeleteAttributeContextParams = Parameters<
  typeof deleteAttributeContext.handler
>[0];

const params: DeleteAttributeContextParams = {
  organizationSlug: "sentry-mcp-evals",
  regionUrl: null,
  projectSlug: "cloudflare-mcp",
  datasets: ["spans"],
  attributeKey: "custom.tier",
  attributeType: "string",
};

const requests: { url: URL }[] = [];

function mockDelete(status: number, body?: unknown, url = CONTEXT_URL) {
  mswServer.use(
    http.delete(url, ({ request }) => {
      requests.push({ url: new URL(request.url) });
      return body === undefined
        ? new HttpResponse(null, { status })
        : HttpResponse.json(body, { status });
    }),
  );
}

async function expectUserInputError(result: Promise<unknown>, message: string) {
  await expect(result).rejects.toBeInstanceOf(UserInputError);
  await expect(result).rejects.toMatchObject({
    message,
    name: "UserInputError",
  });
}

function remove(overrides: Partial<DeleteAttributeContextParams> = {}) {
  return deleteAttributeContext.handler(
    { ...params, ...overrides },
    getServerContext(),
  );
}

describe("delete_attribute_context", () => {
  afterEach(() => {
    mswServer.resetHandlers();
    requests.length = 0;
  });

  it("is listed only in experimental mode", () => {
    expect(isToolVisibleInMode(deleteAttributeContext, false)).toBe(false);
    expect(isToolVisibleInMode(deleteAttributeContext, true)).toBe(true);
  });

  describe("input validation", () => {
    it.each<[string, Record<string, unknown>, string]>([
      [
        "an array attribute",
        { attributeType: "array" },
        "Sentry can't store context for array attributes.",
      ],
      [
        "an empty datasets list",
        { datasets: [] },
        "Pass at least one dataset in `datasets`.",
      ],
    ])("explains why it rejects %s", (_case, overrides, message) => {
      expect(() =>
        prepareToolParams({
          tool: deleteAttributeContext,
          params: { ...params, ...overrides },
          context: getServerContext(),
        }),
      ).toThrow(message);
    });

    it.each<[string, Record<string, unknown>]>([
      ["a blank attribute key", { attributeKey: " " }],
      ["the errors dataset", { datasets: ["errors"] }],
      ["no datasets", { datasets: undefined }],
      ["an unknown attribute type", { attributeType: "date" }],
      ["no attribute type", { attributeType: undefined }],
      ["no project", { projectSlug: undefined }],
    ])("rejects %s", (_case, overrides) => {
      expect(() =>
        prepareToolParams({
          tool: deleteAttributeContext,
          params: { ...params, ...overrides },
          context: getServerContext(),
        }),
      ).toThrow(UserInputError);
    });

    it("trims the key and fills in the default region", () => {
      const { regionUrl: _regionUrl, ...withoutRegion } = params;

      expect(
        prepareToolParams({
          tool: deleteAttributeContext,
          params: { ...withoutRegion, attributeKey: " custom.tier " },
          context: getServerContext(),
        }),
      ).toEqual(params);
    });

    it("deletes from the constrained project when the session is limited to one", () => {
      expect(
        prepareToolParams({
          tool: deleteAttributeContext,
          params: { ...params, projectSlug: "all" },
          context: getServerContext({
            constraints: {
              organizationSlug: "sentry-mcp-evals",
              projectSlug: "cloudflare-mcp",
            },
          }),
        }),
      ).toMatchObject({ projectSlug: "cloudflare-mcp" });
    });
  });

  describe("deleting", () => {
    it("deletes the context from every dataset", async () => {
      mockDelete(204);

      const result = await remove({
        datasets: ["spans", "logs"],
      });

      expect(requests).toHaveLength(1);
      expect(requests[0]?.url.search).toBe(
        "?project=cloudflare-mcp&attributeType=string&dataset=spans&dataset=logs",
      );
      assertStructuredOnlyResult(result);
      expect(getStructuredContent(result)).toMatchInlineSnapshot(`
        {
          "attributeKey": "custom.tier",
          "attributeType": "string",
          "datasetsWithoutContext": undefined,
          "deletedDatasets": [
            "spans",
            "logs",
          ],
          "organizationSlug": "sentry-mcp-evals",
          "projectSlug": "cloudflare-mcp",
        }
      `);
    });

    it("lists the datasets that had no context, naming tracemetrics metrics", async () => {
      mockDelete(200, { missingDatasets: ["logs", "tracemetrics"] });

      const result = await remove({
        projectSlug: "all",
        datasets: ["spans", "logs", "metrics"],
      });

      expect(requests[0]?.url.search).toBe(
        "?project=-1&attributeType=string&dataset=spans&dataset=logs&dataset=tracemetrics",
      );
      expect(getStructuredContent(result)).toMatchInlineSnapshot(`
        {
          "attributeKey": "custom.tier",
          "attributeType": "string",
          "datasetsWithoutContext": [
            "logs",
            "metrics",
          ],
          "deletedDatasets": [
            "spans",
          ],
          "organizationSlug": "sentry-mcp-evals",
          "projectSlug": null,
        }
      `);
    });

    it("sends the request to the given region", async () => {
      mockDelete(
        204,
        undefined,
        CONTEXT_URL.replace("sentry.io", "us.sentry.io"),
      );

      await remove({ regionUrl: "https://us.sentry.io" });

      expect(requests[0]?.url.host).toBe("us.sentry.io");
    });

    it("fails when Sentry lists a dataset the tool can't name", async () => {
      mockDelete(200, { missingDatasets: ["errors"] });

      await expect(remove()).rejects.toBeInstanceOf(ZodError);
    });
  });

  describe("Sentry errors on delete", () => {
    it.each([
      [
        "one project",
        "cloudflare-mcp",
        "cloudflare-mcp",
        "project `cloudflare-mcp`",
      ],
      ["the whole organization", "all", "-1", "all projects"],
    ])(
      "keeps Sentry's message when no context matches for %s",
      async (_case, projectSlug, project, scope) => {
        const detail = `No context found for \`custom.tier\` in \`logs\`, \`spans\` with attributeType \`string\` for ${scope}.`;
        mockDelete(404, { detail });

        const error = remove({
          projectSlug,
          datasets: ["spans", "logs"],
        });

        await expect(error).rejects.toBeInstanceOf(ApiNotFoundError);
        await expect(error).rejects.toMatchObject({
          status: 404,
          message: detail,
        });
        expect(requests).toHaveLength(1);
        expect(requests[0]?.url.search).toBe(
          `?project=${project}&attributeType=string&dataset=spans&dataset=logs`,
        );
      },
    );

    it.each([
      "`http.method` is a reserved sentry attribute in spans, therefore its context cannot be changed.",
      "Invalid attribute query.",
      "Pass a single `project`, or all projects (`-1`/`$all`) for organization-wide context.",
      "No projects available.",
    ])("passes on Sentry's 400 message: %s", async (detail) => {
      mockDelete(400, { detail });

      await expectUserInputError(remove(), detail);
    });

    it.each([
      [
        "field errors",
        { dataset: ['"errors" is not a valid choice.'] },
        "is not a valid choice.",
      ],
      [
        "an unexpected shape",
        { dataset: { nested: ["Unexpected shape."] } },
        "Unexpected shape.",
      ],
    ])(
      "keeps Sentry's error and its text for a 400 with %s and no message",
      async (_case, body, text) => {
        mockDelete(400, body);

        const error = remove();

        await expect(error).rejects.toBeInstanceOf(ApiValidationError);
        await expect(error).rejects.toThrow(text);
      },
    );

    it("keeps Sentry's permission error", async () => {
      mockDelete(403, {
        detail: "You do not have permission to perform this action.",
      });

      const error = remove();

      await expect(error).rejects.toBeInstanceOf(ApiPermissionError);
      await expect(error).rejects.toMatchObject({
        status: 403,
        message: "You do not have permission to perform this action.",
      });
    });

    it("explains a 404 without a message as missing features", async () => {
      mockDelete(404);

      const error = remove();

      await expect(error).rejects.toBeInstanceOf(ApiNotFoundError);
      await expect(error).rejects.toMatchObject({
        status: 404,
        message:
          "This organization can't delete attribute context. Context editing is not enabled for this organization OR this organization does not have traces, logs or metrics set up.",
      });
    });

    it("keeps Sentry's server error", async () => {
      mockDelete(500, { detail: "Internal Error" });

      await expect(remove()).rejects.toBeInstanceOf(ApiServerError);
    });
  });
});
