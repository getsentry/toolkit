/**
 * The MCP question ends every wizard flow, so a run whose input has ended
 * finishes only when `--no-mcp` answers it.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  select: vi.fn(),
  multiselect: vi.fn(),
  cancel: vi.fn(),
  info: vi.fn(),
  setTag: vi.fn(),
}));

vi.mock("@clack/prompts", () => ({
  select: mocks.select,
  multiselect: mocks.multiselect,
  cancel: mocks.cancel,
  log: { info: mocks.info },
}));

vi.mock("../../../../../src/lib/wizard/telemetry.js", () => ({
  Sentry: { setTag: mocks.setTag },
}));

vi.mock("../../../../../src/lib/wizard/utils/clack/index.js", () => ({
  abortIfCancelled: vi.fn((value: unknown) => Promise.resolve(value)),
  showCopyPasteInstructions: vi.fn(),
}));

import { WizardExitError } from "../../../../../src/lib/errors.js";
import { setWizardAnswers } from "../../../../../src/lib/wizard/utils/answers.js";
import { offerProjectScopedMcpConfig } from "../../../../../src/lib/wizard/utils/clack/mcp-config.js";

describe("the MCP question when stdin ends", () => {
  const endListeners = process.stdin.listenerCount("end");

  afterEach(() => {
    setWizardAnswers({});
    vi.clearAllMocks();
  });

  it("stops the wizard with exit code 1 when no flag answers it", async () => {
    // Clack's own prompt never settles once its input has ended.
    mocks.select.mockReturnValue(new Promise(() => undefined));

    const run = offerProjectScopedMcpConfig();
    process.stdin.emit("end");

    const error = await run.catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(WizardExitError);
    expect((error as WizardExitError).exitCode).toBe(1);
    expect(process.stdin.listenerCount("end")).toBe(endListeners);
  });

  it("finishes with --no-mcp", async () => {
    mocks.select.mockReturnValue(new Promise(() => undefined));
    setWizardAnswers({ mcp: false });

    const run = offerProjectScopedMcpConfig();
    process.stdin.emit("end");

    await expect(run).resolves.toBeUndefined();
    expect(mocks.select).not.toHaveBeenCalled();
    expect(mocks.multiselect).not.toHaveBeenCalled();
    expect(mocks.cancel).not.toHaveBeenCalled();
    expect(mocks.setTag).not.toHaveBeenCalledWith("wizard.outcome", "no-input");
  });
});
