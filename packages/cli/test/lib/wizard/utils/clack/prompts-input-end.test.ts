/**
 * The wizard's clack prompts stop the wizard with exit code 1 when stdin
 * ends before a question is answered, instead of letting the process exit 0.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  confirm: vi.fn(),
  cancel: vi.fn(),
  setTag: vi.fn(),
}));

vi.mock("@clack/prompts", () => ({
  confirm: mocks.confirm,
  cancel: mocks.cancel,
}));

vi.mock("../../../../../src/lib/wizard/telemetry.js", () => ({
  Sentry: { setTag: mocks.setTag },
}));

import { WizardExitError } from "../../../../../src/lib/errors.js";
import { clack } from "../../../../../src/lib/wizard/utils/clack/prompts.js";

describe("clack prompts when stdin ends", () => {
  const endListeners = process.stdin.listenerCount("end");

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("stops the wizard with exit code 1 when stdin ends before the answer", async () => {
    // Clack's own prompt never settles once its input has ended.
    mocks.confirm.mockReturnValue(new Promise(() => undefined));

    const answer = clack.confirm({
      id: "continue-without-git",
      message: "Continue?",
    });
    process.stdin.emit("end");

    const error = await answer.catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(WizardExitError);
    expect((error as WizardExitError).exitCode).toBe(1);
    expect(mocks.cancel).toHaveBeenCalledWith(
      expect.stringContaining(
        'The wizard needs an answer to this question ("continue-without-git"), but its input ended.',
      ),
    );
    expect(mocks.cancel).toHaveBeenCalledWith(
      expect.stringContaining(
        "pass --continue-without-git or --no-continue-without-git",
      ),
    );
    expect(mocks.setTag).toHaveBeenCalledWith("wizard.outcome", "no-input");
    expect(process.stdin.listenerCount("end")).toBe(endListeners);
  });

  it("returns the answer, and stops listening for the end of stdin", async () => {
    mocks.confirm.mockResolvedValue(true);

    await expect(
      clack.confirm({ id: "continue-without-git", message: "Continue?" }),
    ).resolves.toBe(true);

    expect(mocks.cancel).not.toHaveBeenCalled();
    expect(process.stdin.listenerCount("end")).toBe(endListeners);
  });

  it("returns the answer when stdin ends right after it", async () => {
    // A stream delivers the last answer and the end of the input in one I/O
    // callback: the prompt resolves, then `end` fires on the next tick, which
    // Node runs before the promise's callbacks.
    let resolveAnswer: (value: boolean) => void = () => undefined;
    mocks.confirm.mockReturnValue(
      new Promise<boolean>((resolve) => {
        resolveAnswer = resolve;
      }),
    );
    setImmediate(() => {
      resolveAnswer(true);
      process.nextTick(() => process.stdin.emit("end"));
    });

    await expect(
      clack.confirm({ id: "continue-without-git", message: "Continue?" }),
    ).resolves.toBe(true);
    await new Promise((resolve) => setImmediate(resolve));

    expect(mocks.cancel).not.toHaveBeenCalled();
    expect(mocks.setTag).not.toHaveBeenCalled();
    expect(process.stdin.listenerCount("end")).toBe(endListeners);
  });
});
