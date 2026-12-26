import { mswServer } from "@sentry/mcp-server-mocks";
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it } from "vitest";
import { resolveDescription } from "../types";
import { getServerContext } from "../../test-setup";
import {
  assertStructuredOnlyResult,
  getStructuredContent,
} from "../../test-utils/structured-content";
import getInvestigation, {
  getInvestigationOutputSchema,
} from "./get-investigation";
import getSentryResource from "./get-sentry-resource";

const org = "sentry-mcp-evals";
const base = `https://sentry.io/api/0/organizations/${org}`;
const path = `${base}/notebooks/42/`;
const url = `https://${org}.sentry.io/seer/investigations/42/?referrer=slack`;
const context = getServerContext({
  experimentalMode: true,
  availableToolNames: new Set(["get_investigation"]),
});
const params = {
  organizationSlug: org,
  investigationId: "42",
  regionUrl: null,
};
const notebook = {
  id: "42",
  title: "Checkout latency",
  status: "active",
  summary: "Slower cart queries",
  trigger: {
    type: "automation",
    automation: {
      id: "7",
      name: "Slow pages",
      strategy: "scheduled_investigation",
    },
    runId: "8",
  },
  blocks: [
    {
      kind: "text",
      title: "Finding",
      content: "Draft",
      output: { markdown: "Checkout is slower." },
    },
    {
      kind: "query",
      title: "Latency",
      content: "transaction:checkout",
      output: { tableMarkdown: "p95: 3s" },
      outputStatus: "available",
    },
    {
      kind: "embed",
      title: "Span",
      content: "",
      embedSource: "op:db",
      embedSummary: "Repeated queries",
    },
  ],
  workflowStatus: "completed",
};

function payload(result: unknown) {
  assertStructuredOnlyResult(result);
  const data = getStructuredContent(result);
  // Snapshot the serialized MCP payload, which omits undefined optional keys.
  const parsed = getInvestigationOutputSchema.parse(
    JSON.parse(JSON.stringify(data)),
  );
  expect(parsed).toEqual(data);
  return parsed;
}

describe("get_investigation", () => {
  afterEach(() => mswServer.resetHandlers());

  it("reads the findings and trigger from a pasted URL with one notebook request", async () => {
    mswServer.use(http.get(path, () => HttpResponse.json(notebook)));
    const requests: string[] = [];
    function recordRequest({ request }: { request: Request }) {
      requests.push(request.url);
    }
    mswServer.events.on("request:start", recordRequest);
    const result = await getSentryResource
      .handler({ url }, context)
      .finally(() => {
        mswServer.events.removeListener("request:start", recordRequest);
      });
    expect(requests).toEqual([path]);
    expect(payload(result)).toMatchInlineSnapshot(`
      {
        "archived": false,
        "blocks": [
          {
            "kind": "text",
            "text": "Checkout is slower.",
            "title": "Finding",
          },
          {
            "kind": "query",
            "outputStatus": "available",
            "query": "transaction:checkout",
            "result": "p95: 3s",
            "title": "Latency",
          },
          {
            "finding": "Repeated queries",
            "kind": "embed",
            "source": "op:db",
            "title": "Span",
          },
        ],
        "investigationId": "42",
        "runStatus": "completed",
        "summary": "Slower cart queries",
        "title": "Checkout latency",
        "trigger": {
          "automation": {
            "id": "7",
            "name": "Slow pages",
            "strategy": "scheduled_investigation",
          },
          "runId": "8",
          "type": "automation",
        },
        "url": "https://sentry-mcp-evals.sentry.io/seer/investigations/42/",
      }
    `);
  });

  it("keeps only run status when the detail response supplies a report", async () => {
    mswServer.use(
      http.get(path, () =>
        HttpResponse.json({
          ...notebook,
          trigger: null,
          workflowStatus: undefined,
          workflowReport: {
            status: "running",
            summary: "Internal",
            hypotheses: [{}],
          },
        }),
      ),
    );
    const result = payload(await getInvestigation.handler(params, context));
    expect(result.runStatus).toBe("running");
    expect(result.trigger).toBeUndefined();
    expect(result).not.toHaveProperty("runSummary");
    expect(result).not.toHaveProperty("hypotheses");
  });

  it("provides the original manual question without exposing the user profile", async () => {
    mswServer.use(
      http.get(path, () =>
        HttpResponse.json({
          ...notebook,
          trigger: { type: "user", user: { email: "user@example.com" } },
          source: { prompt: "Why slow?" },
          workflowStatus: undefined,
          blocks: [],
        }),
      ),
    );
    const result = await getSentryResource.handler(
      { url: `https://sentry.io/organizations/${org}/seer/investigations/42` },
      context,
    );
    const data = payload(result);
    expect(data).toMatchObject({
      question: "Why slow?",
      blocks: [],
    });
    expect(data.trigger).toEqual({ type: "user" });
  });

  it("keeps a detector and reports truncated output without a workflow", async () => {
    const detector = { id: "9", type: "anomaly_detection", name: "Latency" };
    mswServer.use(
      http.get(path, () =>
        HttpResponse.json({
          ...notebook,
          trigger: { type: "detector", detector },
          workflowStatus: undefined,
          blocks: Array.from({ length: 32 }, () => ({
            kind: "text",
            title: "Notes",
            content: "a".repeat(4100),
          })),
        }),
      ),
    );
    const result = payload(await getInvestigation.handler(params, context));
    expect(result.trigger?.detector).toEqual(detector);
    expect(result.blocks).toHaveLength(30);
    expect(result.omittedBlocks).toBe(2);
    expect(result.blocks[0]?.text).toContain("100 characters omitted");
  });

  it("keeps the notebook readable if optional output changes shape", async () => {
    mswServer.use(
      http.get(path, () =>
        HttpResponse.json({
          ...notebook,
          workflowReport: { status: { code: 1 } },
          trigger: { type: "automation", automation: { id: "7", name: null } },
          blocks: [
            {
              kind: "text",
              title: "",
              content: "Saved notes",
              output: { markdown: null },
            },
          ],
        }),
      ),
    );
    const result = payload(await getInvestigation.handler(params, context));
    expect(result.blocks).toEqual([{ kind: "text", text: "Saved notes" }]);
    expect(result.trigger?.type).toBe("automation");
    expect(result.runStatus).toBe("completed");
  });

  it("advertises links only when the investigation tool is available", () => {
    const description = (availableToolNames?: ReadonlySet<string>) =>
      resolveDescription(getSentryResource.description, {
        experimentalMode: true,
        availableToolNames,
      });
    expect(description(context.availableToolNames)).toContain(
      "Seer investigations",
    );
    expect(description(new Set(["get_sentry_resource"]))).not.toContain(
      "Seer investigations",
    );
    expect(description()).not.toContain("Seer investigations");
  });

  it("explains missing or disabled investigations", async () => {
    mswServer.use(
      http.get(path, () =>
        HttpResponse.json({ detail: "Unavailable" }, { status: 404 }),
      ),
    );
    await expect(getInvestigation.handler(params, context)).rejects.toThrow(
      "Investigation not found",
    );
  });

  it.each([undefined, new Set(["get_sentry_resource"])])(
    "prevents URL lookup without an available investigation tool (%s)",
    async (availableToolNames) => {
      await expect(
        getSentryResource.handler(
          { url },
          availableToolNames
            ? getServerContext({ availableToolNames })
            : getServerContext(),
        ),
      ).rejects.toThrow("experimental mode");
    },
  );

  it("rejects links outside the scoped organization", async () => {
    await expect(
      getSentryResource.handler(
        { url },
        { ...context, constraints: { organizationSlug: "different-org" } },
      ),
    ).rejects.toThrow(/organization/i);
  });
});
