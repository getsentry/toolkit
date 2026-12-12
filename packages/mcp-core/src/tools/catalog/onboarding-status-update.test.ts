import { mswServer } from "@sentry/mcp-server-mocks";
import { HttpResponse, http } from "msw";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  assertStructuredOnlyResult,
  getStructuredContent,
} from "../../test-utils/structured-content";
import onboardingStatusUpdate, {
  onboardingStatusUpdateOutputSchema,
} from "./onboarding-status-update.js";

const BASE_RUN_RESPONSE = {
  schemaVersion: 1,
  runId: "2d27f6654b754dcaa2d26af18274d142",
  channelId: "6835652362204cb1b10719783c26983a",
  clientRunId: "e806c6f4-fef8-47b4-a720-5ab582b2fcf0",
  createdAt: "2026-08-12T12:00:00Z",
  updatedAt: "2026-08-12T12:01:00Z",
  sequence: 1,
  expiresAt: "2026-08-13T12:00:00Z",
  continueUpdates: true,
  runStatus: "active",
  stages: [],
};

function getOutput(result: unknown) {
  assertStructuredOnlyResult(result);
  const content = getStructuredContent(result);
  const parsed = onboardingStatusUpdateOutputSchema.parse(content);
  expect(parsed).toEqual(content);
  return parsed;
}

const context = {
  constraints: {
    organizationSlug: null,
    projectSlug: null,
    regionUrl: null,
  },
  accessToken: "access-token",
  userId: "1",
};

describe("onboarding_status_update", () => {
  afterEach(() => {
    mswServer.resetHandlers();
  });

  it("updates onboarding progress without echoing its inputs", async () => {
    let requestBody: unknown;
    mswServer.use(
      http.post(
        "https://us.sentry.io/api/0/organizations/sentry-mcp-evals/onboarding/agent/status/",
        async ({ request }) => {
          requestBody = await request.json();
          return HttpResponse.json({
            schemaVersion: 1,
            runId: "2d27f6654b754dcaa2d26af18274d142",
            channelId: "6835652362204cb1b10719783c26983a",
            clientRunId: "e806c6f4-fef8-47b4-a720-5ab582b2fcf0",
            createdAt: "2026-08-12T12:00:00Z",
            updatedAt: "2026-08-12T12:01:00Z",
            sequence: 3,
            expiresAt: "2026-08-13T12:00:00Z",
            continueUpdates: true,
            runStatus: "active",
            stages: [
              {
                stage: "analyze_project",
                status: "bypassed",
                eventNote: null,
                extra: null,
              },
            ],
          });
        },
      ),
    );

    const result = await onboardingStatusUpdate.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        regionUrl: "https://us.sentry.io",
        runToken: "a1B2c3D4e5",
        update: {
          stage: "create_project",
          status: "completed",
          eventNote: "Project already existed.",
          extra: { projectSlugs: ["private-project", "worker-project"] },
        },
      },
      context,
    );

    expect(requestBody).toEqual({
      schemaVersion: 1,
      runToken: "a1B2c3D4e5",
      stage: "create_project",
      status: "completed",
      eventNote: "Project already existed.",
      extra: { projectSlugs: ["private-project", "worker-project"] },
    });
    expect(getOutput(result)).toMatchInlineSnapshot(`
      {
        "continueUpdates": true,
      }
    `);
    // The run token and stage extras are not echoed back.
    const text = JSON.stringify(result);
    expect(text).not.toContain("a1B2c3D4e5");
    expect(text).not.toContain("private-project");
  });

  it("does not accept the backend-derived bypassed status as input", () => {
    expect(
      onboardingStatusUpdate.inputSchema.update.safeParse({
        stage: "connect_agent",
        status: "bypassed",
      }).success,
    ).toBe(false);
    expect(onboardingStatusUpdate.inputSchema).not.toHaveProperty(
      "failureReason",
    );
    expect(
      onboardingStatusUpdate.inputSchema.update.safeParse({
        stage: "create_project",
        status: "completed",
        extra: { projectSlugs: [] },
      }).success,
    ).toBe(false);
    expect(
      onboardingStatusUpdate.inputSchema.update.safeParse({
        stage: "receive_verification_error",
        status: "completed",
        extra: { issueIds: [] },
      }).success,
    ).toBe(false);
  });

  it("rejects metadata that does not belong to the stage", () => {
    expect(
      onboardingStatusUpdate.inputSchema.update.safeParse({
        stage: "receive_verification_error",
        status: "completed",
        extra: { projectSlugs: ["private-project"] },
      }).success,
    ).toBe(false);
    expect(
      onboardingStatusUpdate.inputSchema.update.safeParse({
        stage: "connect_agent",
        status: "completed",
        extra: { issueIds: ["123"] },
      }).success,
    ).toBe(false);
    // The tool adds the method itself; agents must not supply extra on connect stages.
    expect(
      onboardingStatusUpdate.inputSchema.update.safeParse({
        stage: "connect_agent",
        status: "completed",
        extra: { method: "cli" },
      }).success,
    ).toBe(false);
  });

  it("uses the default mock endpoint", async () => {
    const result = await onboardingStatusUpdate.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        regionUrl: null,
        runToken: "a1B2c3D4e5",
        update: { stage: "connect_agent", status: "completed" },
      },
      context,
    );
    expect(getOutput(result)).toEqual({ continueUpdates: true });
  });

  it("accepts nullable stage extras from the backend", async () => {
    mswServer.use(
      http.post(
        "https://us.sentry.io/api/0/organizations/sentry-mcp-evals/onboarding/agent/status/",
        () =>
          HttpResponse.json({
            schemaVersion: 1,
            runId: "2d27f6654b754dcaa2d26af18274d142",
            channelId: "6835652362204cb1b10719783c26983a",
            clientRunId: "e806c6f4-fef8-47b4-a720-5ab582b2fcf0",
            createdAt: "2026-08-12T12:00:00Z",
            updatedAt: "2026-08-12T12:01:00Z",
            sequence: 1,
            expiresAt: "2026-08-13T12:00:00Z",
            continueUpdates: true,
            runStatus: "active",
            stages: [],
          }),
      ),
    );

    const result = await onboardingStatusUpdate.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        regionUrl: "https://us.sentry.io",
        runToken: "a1B2c3D4e5",
        update: { stage: "connect_agent", status: "completed" },
      },
      context,
    );
    expect(getOutput(result)).toEqual({ continueUpdates: true });
  });

  it("reports when the run no longer accepts updates", async () => {
    mswServer.use(
      http.post(
        "https://us.sentry.io/api/0/organizations/sentry-mcp-evals/onboarding/agent/status/",
        () =>
          HttpResponse.json({
            schemaVersion: 1,
            runId: "2d27f6654b754dcaa2d26af18274d142",
            channelId: "6835652362204cb1b10719783c26983a",
            clientRunId: "e806c6f4-fef8-47b4-a720-5ab582b2fcf0",
            createdAt: "2026-08-12T12:00:00Z",
            updatedAt: "2026-08-12T12:01:00Z",
            sequence: 9,
            expiresAt: "2026-08-13T12:00:00Z",
            continueUpdates: false,
            runStatus: "completed",
            stages: [],
          }),
      ),
    );

    const result = await onboardingStatusUpdate.handler(
      {
        organizationSlug: "sentry-mcp-evals",
        regionUrl: "https://us.sentry.io",
        runToken: "a1B2c3D4e5",
        update: {
          stage: "check_stack_trace_quality",
          status: "completed",
          runStatus: "completed",
        },
      },
      context,
    );
    expect(getOutput(result)).toEqual({ continueUpdates: false });
  });

  it.each(["connect_agent", "connect_mcp"] as const)(
    'sends connect_agent with method mcp when stage is "%s"',
    async (stageName) => {
      let requestBody: unknown;
      mswServer.use(
        http.post(
          "https://us.sentry.io/api/0/organizations/sentry-mcp-evals/onboarding/agent/status/",
          async ({ request }) => {
            requestBody = await request.json();
            return HttpResponse.json({ ...BASE_RUN_RESPONSE });
          },
        ),
      );

      await onboardingStatusUpdate.handler(
        {
          organizationSlug: "sentry-mcp-evals",
          regionUrl: "https://us.sentry.io",
          runToken: "a1B2c3D4e5",
          update: { stage: stageName, status: "completed" },
        },
        context,
      );

      expect(requestBody).toEqual({
        schemaVersion: 1,
        runToken: "a1B2c3D4e5",
        stage: "connect_agent",
        status: "completed",
        extra: { method: "mcp" },
      });
    },
  );

  it.each(["connect_agent", "connect_mcp"] as const)(
    "parses a reply where the %s stage was written by the CLI",
    async (stageName) => {
      mswServer.use(
        http.post(
          "https://us.sentry.io/api/0/organizations/sentry-mcp-evals/onboarding/agent/status/",
          () =>
            HttpResponse.json({
              ...BASE_RUN_RESPONSE,
              stages: [
                {
                  stage: stageName,
                  status: "completed",
                  eventNote: null,
                  extra: { method: "cli" },
                },
              ],
            }),
        ),
      );

      const result = await onboardingStatusUpdate.handler(
        {
          organizationSlug: "sentry-mcp-evals",
          regionUrl: "https://us.sentry.io",
          runToken: "a1B2c3D4e5",
          update: { stage: "analyze_project", status: "active" },
        },
        context,
      );
      expect(getOutput(result)).toEqual({ continueUpdates: true });
    },
  );

  it("requires eventNote when a stage failed", () => {
    const inputSchema = z.object(onboardingStatusUpdate.inputSchema);
    const params = {
      organizationSlug: "sentry-mcp-evals",
      runToken: "a1B2c3D4e5",
    };

    const missing = inputSchema.safeParse({
      ...params,
      update: { stage: "instrument_app", status: "failed" },
    });
    expect(missing.success).toBe(false);
    expect(missing.error?.issues).toMatchObject([
      {
        path: ["update", "eventNote"],
        message: "eventNote is required when status is failed.",
      },
    ]);

    expect(
      inputSchema.safeParse({
        ...params,
        update: {
          stage: "instrument_app",
          status: "failed",
          eventNote: "The SDK package could not be installed.",
        },
      }).success,
    ).toBe(true);
  });
});
