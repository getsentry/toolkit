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
import updateAttribute from "./update-attribute.js";

const CONTEXT_URL =
  "https://sentry.io/api/0/organizations/sentry-mcp-evals/trace-items/attributes/custom.tier/context/";

const ASK_FOR_BRIEF =
  "Ask the user for a short description instead of writing one, then call update_attribute again with it as the brief.";

type UpdateAttributeParams = Parameters<typeof updateAttribute.handler>[0];

const params: UpdateAttributeParams = {
  organizationSlug: "sentry-mcp-evals",
  regionUrl: null,
  projectSlug: "cloudflare-mcp",
  delete: false,
  datasets: ["spans"],
  attributeKey: "custom.tier",
  attributeType: "string",
  brief: "The customer's subscription plan.",
};

const requests: { url: URL; body: unknown }[] = [];

function savedContext(fields: Record<string, unknown> = {}) {
  return {
    id: "1",
    attributeKey: "custom.tier",
    dataset: "spans",
    attributeType: "string",
    project: "4509109104082945",
    brief: "The customer's subscription plan.",
    additionalContext: null,
    examples: [],
    dateCreated: "2026-12-14T10:00:00.000001Z",
    dateUpdated: "2026-12-14T10:00:00.000004Z",
    ...fields,
  };
}

function mockSave(contexts: unknown[], url = CONTEXT_URL) {
  mswServer.use(
    http.put(url, async ({ request }) => {
      requests.push({ url: new URL(request.url), body: await request.json() });
      return HttpResponse.json({ contexts });
    }),
  );
}

function mockSaveError(status: number, body?: unknown) {
  mswServer.use(
    http.put(CONTEXT_URL, () =>
      body === undefined
        ? new HttpResponse(null, { status })
        : HttpResponse.json(body, { status }),
    ),
  );
}

function mockDelete(status: number, body?: unknown) {
  mswServer.use(
    http.delete(CONTEXT_URL, ({ request }) => {
      requests.push({ url: new URL(request.url), body: undefined });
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

function update(overrides: Partial<UpdateAttributeParams> = {}) {
  return updateAttribute.handler(
    { ...params, ...overrides },
    getServerContext(),
  );
}

describe("update_attribute", () => {
  afterEach(() => {
    mswServer.resetHandlers();
    requests.length = 0;
  });

  it("is listed only in experimental mode", () => {
    expect(isToolVisibleInMode(updateAttribute, false)).toBe(false);
    expect(isToolVisibleInMode(updateAttribute, true)).toBe(true);
  });

  describe("saving", () => {
    it("saves context for one project and returns what Sentry stored", async () => {
      mockSave([
        savedContext({
          additionalContext: "Set when the user logs in.",
          examples: ["free", "pro", "enterprise"],
        }),
      ]);

      const result = await update({
        additionalContext: "Set when the user logs in.",
        examples: ["free", "pro", "enterprise"],
      });

      expect(requests).toHaveLength(1);
      expect(requests[0]?.url.search).toBe("?project=cloudflare-mcp");
      expect(requests[0]?.body).toEqual({
        datasets: ["spans"],
        attributeType: "string",
        brief: "The customer's subscription plan.",
        additionalContext: "Set when the user logs in.",
        examples: ["free", "pro", "enterprise"],
      });
      assertStructuredOnlyResult(result);
      expect(getStructuredContent(result)).toMatchInlineSnapshot(`
        {
          "attributeKey": "custom.tier",
          "attributeType": "string",
          "contexts": [
            {
              "additionalContext": "Set when the user logs in.",
              "brief": "The customer's subscription plan.",
              "dataset": "spans",
              "dateCreated": "2026-12-14T10:00:00.000001Z",
              "dateUpdated": "2026-12-14T10:00:00.000004Z",
              "examples": [
                "free",
                "pro",
                "enterprise",
              ],
            },
          ],
          "organizationSlug": "sentry-mcp-evals",
          "projectSlug": "cloudflare-mcp",
        }
      `);
    });

    it("saves org-wide context with project -1 and returns a null projectSlug", async () => {
      mockSave([savedContext({ project: null })]);

      const result = await update({ projectSlug: "all" });

      expect(requests[0]?.url.search).toBe("?project=-1");
      expect(getStructuredContent(result)).toMatchObject({
        projectSlug: null,
      });
    });

    it("saves several datasets at once, sending metrics as tracemetrics", async () => {
      mockSave([
        savedContext({ dataset: "spans", additionalContext: "From spans." }),
        savedContext({ dataset: "logs", additionalContext: "From logs." }),
        savedContext({ dataset: "tracemetrics", additionalContext: null }),
      ]);

      const result = await update({ datasets: ["spans", "logs", "metrics"] });

      expect(requests[0]?.body).toMatchObject({
        datasets: ["spans", "logs", "tracemetrics"],
      });
      expect(
        getStructuredContent<{
          contexts: { dataset: string; additionalContext: string | null }[];
        }>(result).contexts.map(({ dataset, additionalContext }) => ({
          dataset,
          additionalContext,
        })),
      ).toEqual([
        { dataset: "spans", additionalContext: "From spans." },
        { dataset: "logs", additionalContext: "From logs." },
        { dataset: "metrics", additionalContext: null },
      ]);
    });

    it("leaves out fields the call didn't pass so Sentry keeps their stored values", async () => {
      mockSave([savedContext()]);

      await update();

      expect(requests[0]?.body).toEqual({
        datasets: ["spans"],
        attributeType: "string",
        brief: "The customer's subscription plan.",
      });
    });

    it("updates notes and examples without a brief", async () => {
      mockSave([savedContext({ examples: ["free"] })]);

      await update({ brief: undefined, examples: ["free"] });

      expect(requests[0]?.body).toEqual({
        datasets: ["spans"],
        attributeType: "string",
        examples: ["free"],
      });
    });

    it("clears notes and examples when they are sent empty", async () => {
      mockSave([savedContext({ additionalContext: null, examples: [] })]);

      const result = await update({
        brief: undefined,
        additionalContext: "",
        examples: [],
      });

      expect(requests[0]?.body).toEqual({
        datasets: ["spans"],
        attributeType: "string",
        additionalContext: "",
        examples: [],
      });
      expect(getStructuredContent(result)).toMatchObject({
        contexts: [{ additionalContext: null, examples: [] }],
      });
    });

    it.each(["string", "number", "boolean"] as const)(
      "sends the %s attribute type",
      async (attributeType) => {
        mockSave([savedContext({ attributeType })]);

        const result = await update({ attributeType });

        expect(requests[0]?.body).toMatchObject({ attributeType });
        expect(getStructuredContent(result)).toMatchObject({ attributeType });
      },
    );

    it("sends the request to the organization's region", async () => {
      mockSave(
        [savedContext()],
        CONTEXT_URL.replace("https://sentry.io", "https://us.sentry.io"),
      );

      await update({ regionUrl: "https://us.sentry.io" });

      expect(requests[0]?.url.host).toBe("us.sentry.io");
    });

    it("returns an empty contexts list when Sentry returns none", async () => {
      mockSave([]);

      const result = await update();

      expect(getStructuredContent(result)).toMatchObject({ contexts: [] });
    });
  });

  describe("rejected before calling Sentry", () => {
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
    ])("rejects %s", (_case, overrides, message) => {
      expect(() =>
        prepareToolParams({
          tool: updateAttribute,
          params: { ...params, ...overrides },
          context: getServerContext(),
        }),
      ).toThrow(message);
    });
  });

  describe("input validation", () => {
    it.each<[string, Record<string, unknown>]>([
      ["a brief over 280 characters", { brief: "a".repeat(281) }],
      ["a brief of only spaces", { brief: "   " }],
      ["an empty attribute key", { attributeKey: " " }],
      ["the errors dataset", { datasets: ["errors"] }],
      ["no datasets", { datasets: undefined }],
      ["an unknown attribute type", { attributeType: "date" }],
      ["no project", { projectSlug: undefined }],
    ])("rejects %s", (_case, overrides) => {
      expect(() =>
        prepareToolParams({
          tool: updateAttribute,
          params: { ...params, ...overrides },
          context: getServerContext(),
        }),
      ).toThrow(UserInputError);
    });

    it("trims keys and text and fills in defaults", () => {
      expect(
        prepareToolParams({
          tool: updateAttribute,
          params: {
            organizationSlug: "sentry-mcp-evals",
            projectSlug: "cloudflare-mcp",
            datasets: ["spans"],
            attributeKey: " custom.tier ",
            attributeType: "string",
            brief: " The customer's subscription plan. ",
            additionalContext: " Set at login. ",
          },
          context: getServerContext(),
        }),
      ).toEqual({
        organizationSlug: "sentry-mcp-evals",
        regionUrl: null,
        projectSlug: "cloudflare-mcp",
        delete: false,
        datasets: ["spans"],
        attributeKey: "custom.tier",
        attributeType: "string",
        brief: "The customer's subscription plan.",
        additionalContext: "Set at login.",
      });
    });

    it("saves to the constrained project when the session is limited to one", async () => {
      mockSave([savedContext()]);
      const context = getServerContext({
        constraints: {
          organizationSlug: "sentry-mcp-evals",
          projectSlug: "cloudflare-mcp",
        },
      });

      const prepared = prepareToolParams({
        tool: updateAttribute,
        params: { ...params, projectSlug: "all" },
        context,
      }) as UpdateAttributeParams;
      await updateAttribute.handler(prepared, context);

      expect(requests[0]?.url.search).toBe("?project=cloudflare-mcp");
    });
  });

  describe("Sentry errors", () => {
    it.each([
      "`http.method` is a reserved sentry attribute in spans, therefore its context cannot be changed.",
      "Attribute `custom.tier` was not found in logs.",
    ])("passes on Sentry's 400 message: %s", async (detail) => {
      mockSaveError(400, { detail });

      await expectUserInputError(update(), detail);
    });

    it.each([
      ["a list", ["A brief is required to create context for spans."]],
      ["a string", "A brief is required to create context for spans."],
    ])(
      "asks for a description when Sentry needs one to create context, given as %s",
      async (_case, brief) => {
        mockSaveError(400, { brief });

        await expectUserInputError(
          update({ brief: undefined, examples: ["free"] }),
          `\`A brief is required to create context for spans.\` ${ASK_FOR_BRIEF}`,
        );
      },
    );

    it("keeps the dataset Sentry names when only one of several datasets needs a description", async () => {
      mswServer.use(
        http.put(CONTEXT_URL, async ({ request }) => {
          requests.push({
            url: new URL(request.url),
            body: await request.json(),
          });
          return HttpResponse.json(
            { brief: ["A brief is required to create context for logs."] },
            { status: 400 },
          );
        }),
      );

      await expectUserInputError(
        update({
          brief: undefined,
          datasets: ["spans", "logs"],
          examples: ["free"],
        }),
        `\`A brief is required to create context for logs.\` ${ASK_FOR_BRIEF}`,
      );
      expect(requests).toHaveLength(1);
      expect(requests[0]?.body).toEqual({
        datasets: ["spans", "logs"],
        attributeType: "string",
        examples: ["free"],
      });
    });

    it("passes on a field error for another field when no brief was sent", async () => {
      mockSaveError(400, { examples: ["Expected a list of items."] });

      await expectUserInputError(
        update({ brief: undefined }),
        "examples: Expected a list of items.",
      );
    });

    it("passes on every message for every field, one field per line", async () => {
      mockSaveError(400, {
        brief: ["Ensure this field has no more than 280 characters."],
        examples: ["Expected a list of items.", "Not a valid string."],
      });

      await expectUserInputError(
        update(),
        "brief: Ensure this field has no more than 280 characters.\nexamples: Expected a list of items. Not a valid string.",
      );
    });

    it("keeps Sentry's error when a 400 body isn't a field error", async () => {
      mockSaveError(400, { brief: { nested: ["Unexpected shape."] } });

      await expect(update()).rejects.toBeInstanceOf(ApiValidationError);
    });

    it("keeps Sentry's permission error", async () => {
      mockSaveError(403, {
        detail: "You do not have permission to perform this action.",
      });

      const error = update();

      await expect(error).rejects.toBeInstanceOf(ApiPermissionError);
      await expect(error).rejects.toMatchObject({
        status: 403,
        message: "You do not have permission to perform this action.",
      });
    });

    it("explains a 404 without a message as missing features", async () => {
      mockSaveError(404);

      const error = update();

      await expect(error).rejects.toBeInstanceOf(ApiNotFoundError);
      await expect(error).rejects.toMatchObject({
        status: 404,
        message:
          "This organization can't store attribute context. Context editing is not enabled for this organization OR this organization does not have traces, logs or metrics set up.",
      });
    });

    it("keeps Sentry's message for a 404 that has one", async () => {
      mockSaveError(404, { detail: "The requested resource does not exist" });

      const error = update();

      await expect(error).rejects.toBeInstanceOf(ApiNotFoundError);
      await expect(error).rejects.toMatchObject({
        status: 404,
        message: "The requested resource does not exist",
      });
    });

    it.each([null, "errors"])(
      "fails when Sentry returns the unexpected dataset %s",
      async (dataset) => {
        mockSave([savedContext({ dataset })]);

        await expect(update()).rejects.toBeInstanceOf(ZodError);
      },
    );
  });

  describe("deleting", () => {
    it("deletes the context from every dataset without saving anything", async () => {
      mockSave([savedContext()]);
      mockDelete(204);

      const result = await update({
        delete: true,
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
          "contexts": [],
          "datasetsDeleteUnavailable": undefined,
          "organizationSlug": "sentry-mcp-evals",
          "projectSlug": "cloudflare-mcp",
        }
      `);
    });

    it("lists the datasets that had no context, naming tracemetrics metrics", async () => {
      mockDelete(200, { missingDatasets: ["logs", "tracemetrics"] });

      const result = await update({
        delete: true,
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
          "contexts": [],
          "datasetsDeleteUnavailable": [
            "logs",
            "metrics",
          ],
          "organizationSlug": "sentry-mcp-evals",
          "projectSlug": null,
        }
      `);
    });

    it("fails when Sentry lists a dataset the tool can't name", async () => {
      mockDelete(200, { missingDatasets: ["errors"] });

      await expect(update({ delete: true })).rejects.toBeInstanceOf(ZodError);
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

        const error = update({
          delete: true,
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

      await expectUserInputError(update({ delete: true }), detail);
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

        const error = update({ delete: true });

        await expect(error).rejects.toBeInstanceOf(ApiValidationError);
        await expect(error).rejects.toThrow(text);
      },
    );

    it("keeps Sentry's permission error", async () => {
      mockDelete(403, {
        detail: "You do not have permission to perform this action.",
      });

      const error = update({ delete: true });

      await expect(error).rejects.toBeInstanceOf(ApiPermissionError);
      await expect(error).rejects.toMatchObject({
        status: 403,
        message: "You do not have permission to perform this action.",
      });
    });

    it("explains a 404 without a message as missing features", async () => {
      mockDelete(404);

      const error = update({ delete: true });

      await expect(error).rejects.toBeInstanceOf(ApiNotFoundError);
      await expect(error).rejects.toMatchObject({
        status: 404,
        message:
          "This organization can't delete attribute context. Context editing is not enabled for this organization OR this organization does not have traces, logs or metrics set up.",
      });
    });

    it("keeps Sentry's server error", async () => {
      mockDelete(500, { detail: "Internal Error" });

      await expect(update({ delete: true })).rejects.toBeInstanceOf(
        ApiServerError,
      );
    });
  });
});
