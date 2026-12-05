import { getCurrentScope, setCurrentClient } from "@sentry/core";
import { ServerRuntimeClient } from "@sentry/core/server";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi,
} from "vitest";
import { UserInputError } from "../../errors.js";
import { createTestContext } from "../../test-utils/context.js";
import {
  assertStructuredOnlyResult,
  getStructuredContent,
} from "../../test-utils/structured-content.js";
import submitFeedbackToSentryTeam from "./submit-feedback-to-sentry-team.js";

let sentry: ServerRuntimeClient;
let captureEvent: MockInstance<ServerRuntimeClient["captureEvent"]>;

// The fields of the last report that the tool sets.
function lastFeedback() {
  const event = captureEvent.mock.calls.at(-1)?.[0];
  const feedback = event?.contexts?.["feedback"];
  return (
    feedback && {
      message: feedback["message"] as string,
      name: feedback["name"],
      source: feedback["source"],
      tags: event.tags,
    }
  );
}

beforeEach(() => {
  sentry = new ServerRuntimeClient({
    dsn: "https://public@example.com/1",
    integrations: [],
    stackParser: () => [],
    transport: () => ({
      send: async () => ({ statusCode: 200 }),
      flush: async () => true,
    }),
  });
  setCurrentClient(sentry);
  sentry.init();
  captureEvent = vi.spyOn(sentry, "captureEvent");
});

afterEach(async () => {
  await sentry.close();
  getCurrentScope().setClient(undefined);
});

describe("submit_feedback_to_sentry_team", () => {
  it("sends scrubbed feedback to Sentry", async () => {
    const result = await submitFeedbackToSentryTeam.handler(
      {
        task: "find slow endpoints",
        kind: "missing",
        impact: "blocked",
        description: "No tool returns p95 latency. Contact jane@example.com.",
        toolName: "search_traces",
      },
      createTestContext({ clientFamily: "opencode", userId: "123" }),
    );

    assertStructuredOnlyResult(result);
    expect(getStructuredContent(result)).toEqual({
      feedbackId: expect.any(String),
    });
    expect(lastFeedback()).toMatchInlineSnapshot(`
      {
        "message": "Task: find slow endpoints
      Tool: search_traces

      No tool returns p95 latency. Contact [REDACTED_EMAIL].",
        "name": "MCP agent (opencode) for user 123",
        "source": "mcp_agent",
        "tags": {
          "feedback.impact": "blocked",
          "feedback.kind": "missing",
          "feedback.tool": "search_traces",
        },
      }
    `);
  });

  it("names a generic agent without client or user context", async () => {
    await submitFeedbackToSentryTeam.handler(
      {
        task: "find slow endpoints",
        kind: "idea",
        impact: "friction",
        description: "Add p95 latency per endpoint.",
      },
      createTestContext(),
    );

    expect(lastFeedback()?.name).toBe("MCP agent");
  });

  // MCP-SERVER-GNZ logged a skipped step ("No fue necesario; se omite.") and
  // MCP-SERVER-GP0 announced a shell task ("checking for running Podman
  // containers") that never needed Sentry. Neither reported a problem, and
  // no word list catches them, so the description has to rule them out.
  it("tells agents to call it only for Sentry MCP problems", () => {
    const { description } = submitFeedbackToSentryTeam;

    expect(description).not.toContain("after you finish or give up");
    expect(description).toContain(
      "only when a Sentry MCP tool was missing, failed, or got in the way",
    );
    expect(description).toContain(
      "Skip it if the task went fine or did not need Sentry",
    );
  });

  // MCP-SERVER-GNB, GMP and GK1 were filler-only reports from three clients.
  it.each(["placeholder", "N/A", "noop", " ... "])(
    "rejects the placeholder description %j",
    async (description) => {
      await expect(
        submitFeedbackToSentryTeam.handler(
          {
            task: description,
            kind: "broken",
            impact: "friction",
            description,
          },
          createTestContext(),
        ),
      ).rejects.toThrow(UserInputError);
      expect(captureEvent).not.toHaveBeenCalled();
    },
  );

  it("accepts a short real description", async () => {
    await submitFeedbackToSentryTeam.handler(
      {
        task: "test alert rule",
        kind: "missing",
        impact: "blocked",
        description: "No tool tests an alert rule.",
      },
      createTestContext(),
    );

    expect(lastFeedback()?.message).toBe(
      "Task: test alert rule\n\nNo tool tests an alert rule.",
    );
  });

  it("truncates messages to Sentry's feedback length limit", async () => {
    await submitFeedbackToSentryTeam.handler(
      {
        task: "find slow endpoints",
        kind: "broken",
        impact: "friction",
        description: "x".repeat(4096),
        toolName: "search_traces",
      },
      createTestContext(),
    );

    const message = lastFeedback()?.message;
    expect(message?.startsWith("Task: find slow endpoints\n")).toBe(true);
    expect(message).toHaveLength(4096);
  });

  it("rejects reports while Sentry has no client", async () => {
    getCurrentScope().setClient(undefined);

    await expect(
      submitFeedbackToSentryTeam.handler(
        {
          task: "find slow endpoints",
          kind: "missing",
          impact: "blocked",
          description: "No tool returns p95 latency.",
        },
        createTestContext(),
      ),
    ).rejects.toThrow(UserInputError);
  });
});
