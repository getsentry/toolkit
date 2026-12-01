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

    const answer = clack.confirm({ message: "Continue?" });
    process.stdin.emit("end");

    const error = await answer.catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(WizardExitError);
    expect((error as WizardExitError).exitCode).toBe(1);
    expect(mocks.cancel).toHaveBeenCalledWith(
      expect.stringContaining("its input ended"),
    );
    expect(mocks.setTag).toHaveBeenCalledWith("wizard.outcome", "no-input");
    expect(process.stdin.listenerCount("end")).toBe(endListeners);
  });

  it("returns the answer, and stops listening for the end of stdin", async () => {
    mocks.confirm.mockResolvedValue(true);

    await expect(clack.confirm({ message: "Continue?" })).resolves.toBe(true);

    expect(mocks.cancel).not.toHaveBeenCalled();
    expect(process.stdin.listenerCount("end")).toBe(endListeners);
  });
});
