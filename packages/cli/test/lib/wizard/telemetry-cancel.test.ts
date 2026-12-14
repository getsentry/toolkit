/**
 * A wizard the user stopped (exit code 0) marks its flow and step spans
 * `cancelled` instead of `internal_error`; a wizard that aborted still marks
 * them `internal_error`.
 */

import { spanToStaticSpanJSON } from "@sentry/core";
import { close, getActiveSpan, init, type Span, startSpan } from "@sentry/node";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { WizardExitError } from "../../../src/lib/errors.js";
import { traceStep, withTelemetry } from "../../../src/lib/wizard/telemetry.js";

beforeAll(() => {
  init({
    dsn: "https://public@example.invalid/1",
    tracesSampleRate: 1,
    defaultIntegrations: false,
    // Same trace mode as the CLI; the DSN's host never resolves.
    traceLifecycle: "static",
  });
});

afterAll(async () => {
  await close();
});

/** The status a span sends in its transaction, after it ended. */
function statusOf(span: Span | undefined): string | undefined {
  return span ? spanToStaticSpanJSON(span).status : undefined;
}

/**
 * Run a wizard flow whose async `check-git-status` step throws `error`, and
 * return the flow and step span statuses.
 */
async function flowStatuses(
  error: unknown,
): Promise<{ flow: string | undefined; step: string | undefined }> {
  let flow: Span | undefined;
  let step: Span | undefined;
  await startSpan({ name: "sentry.wizard" }, () =>
    withTelemetry(
      { integration: "nextjs", wizardOptions: { telemetryEnabled: true } },
      async () => {
        flow = getActiveSpan();
        await traceStep("check-git-status", async (span) => {
          step = span;
          throw error;
        });
      },
    ).catch(() => undefined),
  );
  return { flow: statusOf(flow), step: statusOf(step) };
}

describe("wizard span status", () => {
  test("marks spans cancelled when the user stopped the wizard", async () => {
    expect(await flowStatuses(new WizardExitError(0))).toEqual({
      flow: "cancelled",
      step: "cancelled",
    });
  });

  test("keeps internal_error when the wizard aborted", async () => {
    expect(await flowStatuses(new WizardExitError(1))).toEqual({
      flow: "internal_error",
      step: "internal_error",
    });
  });

  test("keeps internal_error for other errors", async () => {
    expect(await flowStatuses(new Error("boom"))).toEqual({
      flow: "internal_error",
      step: "internal_error",
    });
  });

  test("marks a synchronous step cancelled", () => {
    let step: Span | undefined;
    startSpan({ name: "sentry.wizard" }, () => {
      expect(() =>
        traceStep("sync-step", (span) => {
          step = span;
          throw new WizardExitError(0);
        }),
      ).toThrow(WizardExitError);
    });

    expect(statusOf(step)).toBe("cancelled");
  });

  test("leaves a step that finished ok and passes its value through", async () => {
    let step: Span | undefined;
    const result = await startSpan({ name: "sentry.wizard" }, () =>
      traceStep("ok-step", async (span) => {
        step = span;
        return 1;
      }),
    );

    expect(result).toBe(1);
    expect(statusOf(step)).toBe("ok");
  });

  test("passes a synchronous step's value through", () => {
    const result = startSpan({ name: "sentry.wizard" }, () =>
      traceStep("sync-ok-step", () => 42),
    );

    expect(result).toBe(42);
  });
});
