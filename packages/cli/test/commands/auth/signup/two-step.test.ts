/**
 * Tests for the non-interactive two-step signup: `sentry auth signup` without a
 * terminal, then `sentry auth signup verify <code>`.
 */

import { afterEach, describe, expect, test, vi } from "vitest";

const { startSignup, finishSignup } = vi.hoisted(() => ({
  startSignup: vi.fn(),
  finishSignup: vi.fn(),
}));
vi.mock("../../../../src/lib/signup/flow.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../../src/lib/signup/flow.js")
  >()),
  startSignup,
  finishSignup,
}));

import { startCommand } from "../../../../src/commands/auth/signup/start.js";
import { verifyCommand } from "../../../../src/commands/auth/signup/verify.js";
import type { SentryContext } from "../../../../src/context.js";
import { SignupCodeError } from "../../../../src/lib/signup/flow.js";
import { loadPendingSignup } from "../../../../src/lib/signup/pending.js";
import type { Writer } from "../../../../src/types/index.js";
import { loadCommand, useTestConfigDir } from "../../../helpers.js";

useTestConfigDir("signup-test-");

const START_FLAGS = {
  json: true,
  name: "Jane",
  org: "Acme",
  region: "us",
  "agree-terms": true,
  force: false,
};

function context(): { context: SentryContext; stdout: () => string } {
  const write = vi.fn<Writer["write"]>(() => true);
  return {
    context: {
      process,
      env: process.env,
      stdout: { write },
      stderr: { write: vi.fn<Writer["write"]>(() => true) },
      stdin: process.stdin,
      cwd: "/tmp",
    } as unknown as SentryContext,
    stdout: () => write.mock.calls.map((call) => call[0]).join(""),
  };
}

afterEach(() => {
  startSignup.mockReset();
  finishSignup.mockReset();
});

describe("sentry auth signup without a terminal", () => {
  test("names every missing argument", async () => {
    const run = await loadCommand(startCommand);

    await expect(
      run.call(context().context, {
        ...START_FLAGS,
        name: undefined,
        region: undefined,
        "agree-terms": false,
      }),
    ).rejects.toThrow("needs <email>, --name, --region, --agree-terms");
    expect(startSignup).not.toHaveBeenCalled();
  });

  test("stops once the code is sent, then verify finishes", async () => {
    startSignup.mockResolvedValue("vid");
    const start = context();
    await (
      await loadCommand(startCommand)
    ).call(start.context, START_FLAGS, "jane@example.com");

    expect(JSON.parse(start.stdout())).toMatchObject({
      status: "code_sent",
      email: "jane@example.com",
    });
    expect(loadPendingSignup()).toMatchObject({ verificationId: "vid" });

    finishSignup.mockResolvedValue({
      method: "oauth",
      configPath: "/tmp/cli.db",
      refreshEnabled: true,
      passwordSetupEmailSent: true,
    });
    const verify = context();
    await (
      await loadCommand(verifyCommand)
    ).call(verify.context, { json: true }, "AB12CD34");

    expect(finishSignup).toHaveBeenCalledWith(
      expect.any(String),
      "vid",
      "AB12CD34",
    );
    expect(JSON.parse(verify.stdout())).toMatchObject({
      status: "signed_up",
      account: { passwordSetupEmailSent: true },
    });
    expect(loadPendingSignup()).toBeUndefined();
  });

  test("keeps the signup after a wrong code", async () => {
    startSignup.mockResolvedValue("vid");
    await (
      await loadCommand(startCommand)
    ).call(context().context, START_FLAGS, "jane@example.com");
    finishSignup.mockRejectedValue(
      new SignupCodeError("That code is invalid or has expired."),
    );

    await expect(
      (await loadCommand(verifyCommand)).call(
        context().context,
        { json: true },
        "WRONG",
      ),
    ).rejects.toThrow("may have expired");
    expect(loadPendingSignup()).toMatchObject({ verificationId: "vid" });
  });

  test("verify without a signup says to start one", async () => {
    await expect(
      (await loadCommand(verifyCommand)).call(
        context().context,
        { json: true },
        "AB12CD34",
      ),
    ).rejects.toThrow("No signup is waiting for a code");
  });
});
