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
      generationPrompt: "Explain the slowdown.",
      staleAt: null,
      output: { markdown: "Checkout is slower." },
    },
    {
      kind: "query",
      title: "Latency",
      content: "transaction:checkout",
      generationPrompt: "Break down checkout latency by region.",
      staleAt: "2026-06-08T12:30:00Z",
      output: { tableMarkdown: "p95: 3s", chart: { title: "Latency" } },
      outputStatus: "available",
    },
    {
      kind: "embed",
      title: "Span",
      content: "",
      generationPrompt: "",
      embed: { name: "chart", body: { title: "Database spans" } },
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
        "investigation": {
          "blocks": [
            {
              "content": "Draft",
              "generationPrompt": "Explain the slowdown.",
              "kind": "text",
              "output": {
                "markdown": "Checkout is slower.",
              },
              "title": "Finding",
            },
            {
              "content": "transaction:checkout",
              "generationPrompt": "Break down checkout latency by region.",
              "kind": "query",
              "output": {
                "tableMarkdown": "p95: 3s",
              },
              "outputStatus": "available",
              "staleAt": "2026-06-08T12:30:00Z",
              "title": "Latency",
            },
            {
              "embedSource": "op:db",
              "embedSummary": "Repeated queries",
              "kind": "embed",
              "title": "Span",
            },
          ],
          "id": "42",
          "status": "active",
          "summary": "Slower cart queries",
          "title": "Checkout latency",
          "trigger": {
            "automation": {
              "id": "7",
              "name": "Slow pages",
            },
            "runId": "8",
            "type": "automation",
          },
          "url": "https://sentry-mcp-evals.sentry.io/seer/investigations/42/",
          "workflowStatus": "completed",
        },
      }
    `);
  });

  it("keeps findings when block and trigger metadata is missing or null", async () => {
    const trigger = {
      type: null,
      runId: "8",
      automation: { name: null, id: "7" },
    };
    mswServer.use(
      http.get(path, () =>
        HttpResponse.json({
          id: "42",
          trigger,
          blocks: [
            {
              kind: null,
              title: null,
              content: "Saved notes",
              outputStatus: null,
            },
            { content: null, output: { tableMarkdown: "p95: 3s" } },
          ],
        }),
      ),
    );
    const { investigation } = payload(
      await getInvestigation.handler(params, context),
    );
    expect(investigation).toEqual({
      id: "42",
      url: `https://${org}.sentry.io/seer/investigations/42/`,
      trigger,
      blocks: [
        { content: "Saved notes" },
        { output: { tableMarkdown: "p95: 3s" } },
      ],
    });
  });

  it("uses the report status when workflowStatus is missing", async () => {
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
    const { investigation } = payload(
      await getInvestigation.handler(params, context),
    );
    expect(investigation.workflowStatus).toBe("running");
    expect(investigation).not.toHaveProperty("workflowReport");
    expect(investigation.trigger).toBeUndefined();
  });

  it("prefers an explicit workflowStatus over the report status", async () => {
    mswServer.use(
      http.get(path, () =>
        HttpResponse.json({
          ...notebook,
          workflowStatus: "succeeded",
          workflowReport: { status: "running" },
        }),
      ),
    );
    const { investigation } = payload(
      await getInvestigation.handler(params, context),
    );
    expect(investigation.workflowStatus).toBe("succeeded");
  });

  it("provides the original manual question without exposing the user profile", async () => {
    mswServer.use(
      http.get(path, () =>
        HttpResponse.json({
          ...notebook,
          status: "archived",
          summaryDescription: "Repeated cart queries slowed down checkout.",
          trigger: { type: "user", user: { email: "user@example.com" } },
          source: { prompt: "Why slow?", snapshot: { type: "internal" } },
          workflowStatus: undefined,
          blocks: [],
        }),
      ),
    );
    const result = await getSentryResource.handler(
      { url: `https://sentry.io/organizations/${org}/seer/investigations/42` },
      context,
    );
    const { investigation } = payload(result);
    expect(investigation).toMatchObject({
      status: "archived",
      summaryDescription: "Repeated cart queries slowed down checkout.",
      blocks: [],
    });
    expect(investigation.source).toEqual({ prompt: "Why slow?" });
    expect(investigation.trigger).toEqual({ type: "user" });
  });

  it("keeps a detector and reports truncated output without a workflow", async () => {
    const detector = { id: "9", type: "anomaly_detection", name: "Latency" };
    mswServer.use(
      http.get(path, () =>
        HttpResponse.json({
          ...notebook,
          trigger: { type: "detector", detector },
          workflowStatus: undefined,
          blocks: Array.from({ length: 33 }, () => ({
            kind: "text",
            title: "Notes",
            content: "a".repeat(4100),
            generationPrompt: "b".repeat(4200),
          })),
        }),
      ),
    );
    const { investigation } = payload(
      await getInvestigation.handler(params, context),
    );
    expect(investigation.trigger?.detector).toEqual(detector);
    expect(investigation.workflowStatus).toBeUndefined();
    expect(investigation.blocks).toHaveLength(32);
    expect(investigation.blocks[0]?.content).toContain(
      "100 characters omitted",
    );
    expect(investigation.blocks[0]?.generationPrompt).toContain(
      "200 characters omitted",
    );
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
            {
              kind: "embed",
              title: "",
              content: "op:db",
              embed: null,
            },
          ],
        }),
      ),
    );
    const { investigation } = payload(
      await getInvestigation.handler(params, context),
    );
    expect(investigation.blocks).toEqual([
      { kind: "text", content: "Saved notes" },
      { kind: "embed", content: "op:db" },
    ]);
    expect(investigation.trigger?.type).toBe("automation");
    expect(investigation.workflowStatus).toBe("completed");
  });

  it("describes the block limit wherever investigations are available", () => {
    const description = (availableToolNames?: ReadonlySet<string>) =>
      resolveDescription(getSentryResource.description, {
        experimentalMode: true,
        availableToolNames,
      });
    expect(getInvestigation.description).toContain("first 32 blocks");
    expect(description(context.availableToolNames)).toContain(
      "Seer investigations (first 32 blocks)",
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
