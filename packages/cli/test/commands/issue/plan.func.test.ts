/**
 * Tests for the `issue plan` command's handling of the
 * WAITING_FOR_USER_RESPONSE root-cause state.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("../../../src/commands/issue/utils.js", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../../src/commands/issue/utils.js")
    >();
  const { mockFunctionExports } = await import("../../mock-exports.js");
  return mockFunctionExports(actual);
});

import { isatty } from "node:tty";
import { planCommand } from "../../../src/commands/issue/plan.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as issueUtils from "../../../src/commands/issue/utils.js";
import { triggerSolutionPlanning } from "../../../src/lib/api-client.js";
import { ApiError, CliError } from "../../../src/lib/errors.js";
import { logger } from "../../../src/lib/logger.js";
import { prompt } from "../../../src/lib/prompt.js";
import type { AutofixState, RootCause } from "../../../src/types/seer.js";
import { loadCommand } from "../../helpers.js";
import type { Writer } from "../../../src/types/index.js";

vi.mock("node:tty", () => ({ isatty: vi.fn() }));
vi.mock("../../../src/lib/prompt.js", () => ({ prompt: vi.fn() }));

vi.mock("../../../src/lib/api-client.js", () => ({
  triggerSolutionPlanning: vi.fn(async () => ({})),
}));

const PLAN_FLAGS = { json: false, force: false, fresh: false } as const;

function sampleCause(id: number, description: string): RootCause {
  return { id, description };
}

function waitingState(causes: RootCause[]): AutofixState {
  return {
    status: "WAITING_FOR_USER_RESPONSE",
    run_id: 42,
    steps: [
      {
        id: "root-cause",
        key: "root_cause_analysis",
        status: "WAITING_FOR_USER_RESPONSE",
        title: "Root cause",
        causes,
      },
    ],
  };
}

function createMockContext() {
  return {
    stdout: { write: vi.fn<Writer["write"]>(() => true) },
    stderr: { write: vi.fn<Writer["write"]>(() => true) },
    cwd: "/tmp",
  };
}

async function runPlan(
  context: ReturnType<typeof createMockContext>,
  json = false,
  issue = "IOS-1",
) {
  const func = await loadCommand(planCommand);
  await func.call(context, { ...PLAN_FLAGS, json }, issue);
}

describe("issue plan waiting-for-user-response", () => {
  let resolveSpy: ReturnType<typeof vi.spyOn>;
  let analyzeSpy: ReturnType<typeof vi.spyOn>;
  let promptSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    resolveSpy = vi.spyOn(issueUtils, "resolveOrgAndIssueId");
    analyzeSpy = vi.spyOn(issueUtils, "ensureRootCauseAnalysis");
    promptSpy = vi.mocked(prompt);
    promptSpy.mockReset();
    vi.spyOn(logger, "withTag").mockReturnValue({
      info: vi.fn(),
    } as unknown as ReturnType<typeof logger.withTag>);
    resolveSpy.mockResolvedValue({ org: "test-org", issueId: "1" });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("throws a UI hint when not interactive", async () => {
    vi.mocked(isatty).mockReturnValue(false);
    analyzeSpy.mockResolvedValue(waitingState([sampleCause(0, "A cause")]));

    await expect(runPlan(createMockContext())).rejects.toBeInstanceOf(CliError);
    expect(promptSpy).not.toHaveBeenCalled();
  });

  test("confirms the root cause and continues to planning when interactive", async () => {
    vi.mocked(isatty).mockReturnValue(true);
    analyzeSpy.mockResolvedValue(
      waitingState([sampleCause(0, "First"), sampleCause(1, "Second")]),
    );
    promptSpy.mockResolvedValue(true);
    const solutionSpy = vi
      .spyOn(issueUtils, "pollAutofixState")
      .mockResolvedValue({ status: "COMPLETED", run_id: 42, steps: [] });

    await runPlan(createMockContext());

    expect(promptSpy).toHaveBeenCalledWith(
      "Generate a solution plan for it?",
      expect.objectContaining({ type: "confirm" }),
    );
    expect(triggerSolutionPlanning).toHaveBeenCalledWith(
      "test-org",
      "1",
      42,
      undefined,
    );
    expect(solutionSpy).toHaveBeenCalled();
  });

  test("throws when the user declines to continue", async () => {
    vi.mocked(isatty).mockReturnValue(true);
    analyzeSpy.mockResolvedValue(waitingState([sampleCause(0, "A cause")]));
    promptSpy.mockResolvedValue(false);

    await expect(runPlan(createMockContext())).rejects.toBeInstanceOf(CliError);
    expect(triggerSolutionPlanning).not.toHaveBeenCalled();
  });

  test("throws when the user cancels the prompt", async () => {
    vi.mocked(isatty).mockReturnValue(true);
    analyzeSpy.mockResolvedValue(waitingState([sampleCause(0, "A cause")]));
    // The prompt returns a cancel symbol (non-boolean) when cancelled.
    promptSpy.mockResolvedValue(Symbol("clack:cancel"));

    await expect(runPlan(createMockContext())).rejects.toBeInstanceOf(CliError);
    expect(triggerSolutionPlanning).not.toHaveBeenCalled();
  });
});

function singleRunState(status: string, ...blocks: unknown[]): AutofixState {
  const rootCause = {
    key: "root_cause",
    data: { headline: "Regex rejects ids" },
  };
  return {
    status,
    run_id: 42,
    feature_id: "autofix_single_run",
    blocks: [{ artifacts: [rootCause] }, ...blocks],
  };
}

const fixedState = (): AutofixState => ({
  ...singleRunState("COMPLETED", {
    merged_file_patches: [
      {
        repo_name: "org/api",
        patch: { path: "src/ids.ts", type: "M", added: 3, removed: 1 },
      },
    ],
  }),
  repo_pr_states: {
    "org/api": {
      repo_name: "org/api",
      pr_number: 7,
      pr_url: "https://github.com/org/api/pull/7",
    },
  },
});

function writtenOutput(context: ReturnType<typeof createMockContext>): string {
  return context.stdout.write.mock.calls
    .map((call) => String(call[0]))
    .join("");
}

function completedState(): AutofixState {
  return { status: "COMPLETED", run_id: 42, steps: [] };
}

describe("issue plan after root cause analysis", () => {
  let resolveSpy: ReturnType<typeof vi.spyOn>;
  let analyzeSpy: ReturnType<typeof vi.spyOn>;
  let pollSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(isatty).mockReturnValue(false);
    resolveSpy = vi.spyOn(issueUtils, "resolveOrgAndIssueId");
    analyzeSpy = vi.spyOn(issueUtils, "ensureRootCauseAnalysis");
    pollSpy = vi.spyOn(issueUtils, "pollAutofixState");
    resolveSpy.mockResolvedValue({ org: "test-org", issueId: "1" });
    analyzeSpy.mockResolvedValue(completedState());
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("returns an existing solution without triggering planning", async () => {
    analyzeSpy.mockResolvedValue({
      status: "COMPLETED",
      run_id: 42,
      steps: [
        {
          id: "solution",
          key: "solution",
          status: "COMPLETED",
          title: "Solution",
          solution: [{ title: "Fix it", code_snippet_and_analysis: "do x" }],
        },
      ],
    });

    await runPlan(createMockContext());

    expect(triggerSolutionPlanning).not.toHaveBeenCalled();
    expect(pollSpy).not.toHaveBeenCalled();
  });

  test("throws when planning ends in ERROR", async () => {
    pollSpy.mockResolvedValue({ status: "ERROR", run_id: 42, steps: [] });

    await expect(runPlan(createMockContext())).rejects.toThrow(
      /Plan creation failed/,
    );
  });

  test("throws out_of_credits when planning stopped for credits", async () => {
    pollSpy.mockResolvedValue({
      status: "ERROR",
      failure_reason: "out_of_credits",
      run_id: 42,
      steps: [],
    });

    await expect(runPlan(createMockContext())).rejects.toMatchObject({
      reason: "out_of_credits",
      orgSlug: "test-org",
    });
  });

  test("throws out_of_credits when Sentry refuses planning with a 402", async () => {
    vi.mocked(triggerSolutionPlanning).mockRejectedValueOnce(
      new ApiError(
        "Failed to start solution planning: 402 Payment Required",
        402,
        "Your organization does not have enough credits to continue your Autofix run.",
        undefined,
        { code: "seer_out_of_credits" },
      ),
    );

    await expect(runPlan(createMockContext())).rejects.toMatchObject({
      reason: "out_of_credits",
      orgSlug: "test-org",
    });
    expect(pollSpy).not.toHaveBeenCalled();
  });

  test("throws when planning ends in CANCELLED", async () => {
    pollSpy.mockResolvedValue({ status: "CANCELLED", run_id: 42, steps: [] });

    await expect(runPlan(createMockContext())).rejects.toThrow(
      /Plan creation was cancelled/,
    );
  });

  test("throws a UI hint when planning still needs user input", async () => {
    pollSpy.mockResolvedValue({
      status: "WAITING_FOR_USER_RESPONSE",
      run_id: 42,
      steps: [],
    });

    await expect(runPlan(createMockContext())).rejects.toBeInstanceOf(CliError);
  });

  test("emits the plan when planning completes", async () => {
    pollSpy.mockResolvedValue({
      status: "COMPLETED",
      run_id: 42,
      steps: [
        {
          id: "solution",
          key: "solution",
          status: "COMPLETED",
          title: "Solution",
          solution: [{ title: "Fix it", code_snippet_and_analysis: "do x" }],
        },
      ],
    });

    const context = createMockContext();
    await runPlan(context);

    expect(triggerSolutionPlanning).toHaveBeenCalledWith(
      "test-org",
      "1",
      42,
      undefined,
    );
    expect(pollSpy).toHaveBeenCalled();
  });

  test("sends --instruction with the solution step it starts", async () => {
    pollSpy.mockResolvedValue({ status: "COMPLETED", run_id: 42, steps: [] });

    const func = await loadCommand(planCommand);
    await func.call(
      createMockContext(),
      { ...PLAN_FLAGS, instruction: "Keep the API unchanged" },
      "IOS-1",
    );

    expect(triggerSolutionPlanning).toHaveBeenCalledWith(
      "test-org",
      "1",
      42,
      "Keep the API unchanged",
    );
  });

  test("shows the changed files and PR of a completed single run", async () => {
    analyzeSpy.mockResolvedValue(fixedState());

    const human = createMockContext();
    await runPlan(human);
    const output = writtenOutput(human);
    expect(output).toContain("Regex rejects ids");
    expect(output).toContain("src/ids.ts (+3 −1)");
    expect(output).toContain("https://github.com/org/api/pull/7");

    const json = createMockContext();
    await runPlan(json, true);
    expect(JSON.parse(writtenOutput(json))).toMatchObject({
      solution: null,
      code_changes: [
        {
          repo: "org/api",
          path: "src/ids.ts",
          type: "M",
          added: 3,
          removed: 1,
        },
      ],
      pull_requests: [
        {
          repo: "org/api",
          url: "https://github.com/org/api/pull/7",
          number: 7,
        },
      ],
    });
    expect(triggerSolutionPlanning).not.toHaveBeenCalled();
    expect(pollSpy).not.toHaveBeenCalled();
  });

  test("shows why a single run stopped without changing code", async () => {
    const stop = {
      reason: "Fix needs a migration.",
      suggestion: "Add it by hand.",
    };
    analyzeSpy.mockResolvedValue(
      singleRunState("COMPLETED", { artifacts: [{ key: "stop", data: stop }] }),
    );

    const context = createMockContext();
    await runPlan(context);

    expect(writtenOutput(context)).toContain(stop.reason);
    expect(writtenOutput(context)).toContain(stop.suggestion);
  });

  test("throws when a single run failed", async () => {
    analyzeSpy.mockResolvedValue(singleRunState("ERROR"));

    await expect(runPlan(createMockContext())).rejects.toThrow(
      /Autofix failed/,
    );
  });

  test("waits for a single run still writing the fix", async () => {
    analyzeSpy.mockResolvedValue(singleRunState("PROCESSING"));
    pollSpy.mockResolvedValue(fixedState());

    const context = createMockContext();
    await runPlan(context);

    expect(pollSpy).toHaveBeenCalledWith(
      expect.not.objectContaining({ stopOnWaitingForUser: true }),
    );
    expect(triggerSolutionPlanning).not.toHaveBeenCalled();
    expect(writtenOutput(context)).toContain("src/ids.ts (+3 −1)");
  });

  test.each([
    ["planning", completedState()],
    ["a single run", singleRunState("PROCESSING")],
  ])("quotes search text in the retry hint while %s", async (_name, state) => {
    analyzeSpy.mockResolvedValue(state);
    pollSpy.mockResolvedValue(fixedState());

    await runPlan(createMockContext(), false, "Network request failed");

    expect(pollSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        timeoutHint: expect.stringContaining(
          "issue plan 'Network request failed'",
        ),
      }),
    );
  });
});
