import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createCommand } from "../../../../src/commands/alert/issues/create.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as apiClient from "../../../../src/lib/api-client.js";
import { classifySilenced } from "../../../../src/lib/error-reporting.js";
import { ApiError, ValidationError } from "../../../../src/lib/errors.js";
import type { ResolvedTarget } from "../../../../src/lib/resolve-target.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as resolveTarget from "../../../../src/lib/resolve-target.js";
import { useTestConfigDir } from "../../../helpers.js";
import type { Writer } from "../../../../src/types/index.js";

const getConfigDir = useTestConfigDir("test-alert-issues-create-", {
  isolateProjectRoot: true,
});

const sampleTarget: ResolvedTarget = {
  org: "test-org",
  project: "test-project",
  orgDisplay: "test-org",
  projectDisplay: "test-project",
};

type CreateFlags = {
  readonly name: string;
  readonly condition?: string[];
  readonly action?: string[];
  readonly frequency: number;
  readonly environment?: string;
  readonly filter?: string[];
  readonly "filter-match"?: "all" | "any";
  readonly owner?: string;
  readonly "dry-run": boolean;
  readonly json: boolean;
};

function createContext() {
  const stdoutWrite = vi.fn<Writer["write"]>(() => true);
  return {
    stdout: { write: stdoutWrite },
    stderr: { write: vi.fn<Writer["write"]>(() => true) },
    cwd: getConfigDir(),
    commandPrefix: ["sentry", "alert", "issues", "create"],
    stdoutWrite,
  };
}

describe("alert issues create", () => {
  let resolveSpy: ReturnType<typeof vi.spyOn>;
  let createSpy: ReturnType<typeof vi.spyOn>;
  let detectorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    resolveSpy = vi.spyOn(resolveTarget, "resolveProjectBoundTargets");
    createSpy = vi.spyOn(apiClient, "createIssueAlertRule");
    detectorSpy = vi.spyOn(apiClient, "resolveErrorDetectorId");
    detectorSpy.mockResolvedValue(100);
  });

  afterEach(() => {
    resolveSpy.mockRestore();
    createSpy.mockRestore();
    detectorSpy.mockRestore();
  });

  test("rejects blank rule name", async () => {
    const context = createContext();
    const func = (await createCommand.loader()) as unknown as (
      this: unknown,
      flags: CreateFlags,
      arg: string,
    ) => Promise<void>;

    await expect(
      func.call(
        context,
        {
          name: "   ",
          condition: ['{"id":"condition-a"}'],
          action: ['{"id":"action-a"}'],
          frequency: 30,
          "dry-run": true,
          json: true,
        },
        "test-org/test-project",
      ),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  test("rejects a negative frequency", async () => {
    const context = createContext();
    const func = (await createCommand.loader()) as unknown as (
      this: unknown,
      flags: CreateFlags,
      arg: string,
    ) => Promise<void>;

    await expect(
      func.call(
        context,
        {
          name: "Rule A",
          condition: ['{"id":"condition-a"}'],
          action: ['{"id":"action-a"}'],
          frequency: -1,
          "dry-run": true,
          json: true,
        },
        "test-org/test-project",
      ),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  test("accepts frequency 0, which notifies on every trigger (CLI-1ZT)", async () => {
    const context = createContext();
    resolveSpy.mockResolvedValue({ targets: [sampleTarget] });
    const func = (await createCommand.loader()) as unknown as (
      this: unknown,
      flags: CreateFlags,
      arg: string,
    ) => Promise<void>;

    await func.call(
      context,
      {
        name: "Rule A",
        condition: ['{"id":"condition-a"}'],
        action: ['{"id":"action-a"}'],
        frequency: 0,
        "dry-run": true,
        json: true,
      },
      "test-org/test-project",
    );

    expect(createSpy).not.toHaveBeenCalled();
  });

  test("dry run does not call create API", async () => {
    const context = createContext();
    resolveSpy.mockResolvedValue({ targets: [sampleTarget] });
    const func = (await createCommand.loader()) as unknown as (
      this: unknown,
      flags: CreateFlags,
      arg: string,
    ) => Promise<void>;

    await func.call(
      context,
      {
        name: "Rule A",
        condition: ['{"id":"condition-a"}'],
        action: ['{"id":"action-a"}'],
        frequency: 30,
        "dry-run": true,
        json: true,
      },
      "test-org/test-project",
    );

    expect(createSpy).not.toHaveBeenCalled();
  });

  test("dry run JSON includes optional fields and default filterMatch", async () => {
    const context = createContext();
    resolveSpy.mockResolvedValue({ targets: [sampleTarget] });
    const func = (await createCommand.loader()) as unknown as (
      this: unknown,
      flags: CreateFlags,
      arg: string,
    ) => Promise<void>;

    await func.call(
      context,
      {
        name: "Rule A",
        condition: ['{"id":"condition-a"}'],
        action: ['{"id":"action-a"}'],
        frequency: 30,
        environment: "prod",
        filter: ['{"id":"filter-a"}'],
        owner: "team:ops",
        "dry-run": true,
        json: true,
      },
      "test-org/test-project",
    );

    const parsed = JSON.parse(
      context.stdoutWrite.mock.calls.map((c) => c[0]).join(""),
    );
    expect(parsed).toEqual({
      org: "test-org",
      project: "test-project",
      name: "Rule A",
      dryRun: true,
      body: {
        name: "Rule A",
        detectorIds: [100],
        config: { frequency: 30 },
        triggers: {
          logicType: "any-short",
          conditions: [{ id: "condition-a" }],
        },
        actionFilters: [
          {
            logicType: "all",
            conditions: [{ id: "filter-a" }],
            actions: [{ id: "action-a" }],
          },
        ],
        environment: "prod",
        owner: "team:ops",
      },
    });
    expect(createSpy).not.toHaveBeenCalled();
  });

  // CLI-1ZD: agents pass filters (frequency, attribute) with no trigger.
  test.each([[undefined], [["[]"]]])(
    "creates a filter-only alert when --condition is %j",
    async (condition) => {
      const context = createContext();
      resolveSpy.mockResolvedValue({ targets: [sampleTarget] });
      createSpy.mockResolvedValue({ id: "99", name: "Busy", status: "active" });
      const func = (await createCommand.loader()) as unknown as (
        this: unknown,
        flags: CreateFlags,
        arg: string,
      ) => Promise<void>;

      await func.call(
        context,
        {
          name: "Busy",
          ...(condition === undefined ? {} : { condition }),
          action: ['{"id":"action-a"}'],
          filter: [
            '{"type":"event_frequency_count","comparison":{"value":50,"interval":"1d"},"conditionResult":true}',
          ],
          frequency: 1440,
          "dry-run": false,
          json: true,
        },
        "test-org/test-project",
      );

      expect(createSpy).toHaveBeenCalledWith(
        "test-org",
        expect.objectContaining({
          triggers: { logicType: "any-short", conditions: [] },
        }),
      );
    },
  );

  test("still rejects an alert with no trigger and no filter", async () => {
    const context = createContext();
    resolveSpy.mockResolvedValue({ targets: [sampleTarget] });
    const func = (await createCommand.loader()) as unknown as (
      this: unknown,
      flags: CreateFlags,
      arg: string,
    ) => Promise<void>;

    await expect(
      func.call(
        context,
        {
          name: "Rule A",
          condition: ["[]"],
          action: ['{"id":"action-a"}'],
          frequency: 30,
          "dry-run": true,
          json: true,
        },
        "test-org/test-project",
      ),
    ).rejects.toMatchObject({ field: "condition" });
    expect(createSpy).not.toHaveBeenCalled();
  });

  test("sends trigger names and quote-stripped trigger JSON as trigger objects", async () => {
    const context = createContext();
    resolveSpy.mockResolvedValue({ targets: [sampleTarget] });
    createSpy.mockResolvedValue({ id: "99", name: "Rule A", status: "active" });
    const func = (await createCommand.loader()) as unknown as (
      this: unknown,
      flags: CreateFlags,
      arg: string,
    ) => Promise<void>;

    await func.call(
      context,
      {
        name: "Rule A",
        condition: [
          "first-seen",
          "{type:regression_event,comparison:true,conditionResult:true}",
        ],
        action: ['{"id":"action-a"}'],
        frequency: 30,
        "dry-run": false,
        json: true,
      },
      "test-org/test-project",
    );

    expect(createSpy).toHaveBeenCalledWith(
      "test-org",
      expect.objectContaining({
        triggers: {
          logicType: "any-short",
          conditions: [
            {
              type: "first_seen_event",
              comparison: true,
              conditionResult: true,
            },
            {
              type: "regression_event",
              comparison: true,
              conditionResult: true,
            },
          ],
        },
      }),
    );
  });

  test("rejects targets that resolve to multiple projects", async () => {
    const context = createContext();
    resolveSpy.mockResolvedValue({
      targets: [
        sampleTarget,
        {
          ...sampleTarget,
          project: "other-project",
          projectDisplay: "other-project",
        },
      ],
    });
    const func = (await createCommand.loader()) as unknown as (
      this: unknown,
      flags: CreateFlags,
      arg: string,
    ) => Promise<void>;

    await expect(
      func.call(
        context,
        {
          name: "Rule A",
          condition: ['{"id":"condition-a"}'],
          action: ['{"id":"action-a"}'],
          frequency: 30,
          "dry-run": true,
          json: true,
        },
        "test-org/",
      ),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(createSpy).not.toHaveBeenCalled();
  });

  test("calls create API with parsed body", async () => {
    const context = createContext();
    resolveSpy.mockResolvedValue({ targets: [sampleTarget] });
    createSpy.mockResolvedValue({
      id: "99",
      name: "Rule A",
      status: "active",
    });
    const func = (await createCommand.loader()) as unknown as (
      this: unknown,
      flags: CreateFlags,
      arg: string,
    ) => Promise<void>;

    await func.call(
      context,
      {
        name: "Rule A",
        condition: ['{"id":"condition-a"}'],
        action: ['{"id":"action-a"}'],
        frequency: 15,
        "dry-run": false,
        json: true,
      },
      "test-org/test-project",
    );

    expect(createSpy).toHaveBeenCalledWith("test-org", {
      name: "Rule A",
      detectorIds: [100],
      config: { frequency: 15 },
      triggers: { logicType: "any-short", conditions: [{ id: "condition-a" }] },
      actionFilters: [
        { logicType: "all", conditions: [], actions: [{ id: "action-a" }] },
      ],
    });
  });
});

// CLI-1ZF: input Sentry's workflows endpoint rejects with a bare 400.
describe("alert issues create: rejected input", () => {
  let resolveSpy: ReturnType<typeof vi.spyOn>;
  let createSpy: ReturnType<typeof vi.spyOn>;
  let detectorSpy: ReturnType<typeof vi.spyOn>;
  let environmentsSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    resolveSpy = vi.spyOn(resolveTarget, "resolveProjectBoundTargets");
    resolveSpy.mockResolvedValue({ targets: [sampleTarget] });
    createSpy = vi.spyOn(apiClient, "createIssueAlertRule");
    detectorSpy = vi.spyOn(apiClient, "resolveErrorDetectorId");
    detectorSpy.mockResolvedValue(100);
    environmentsSpy = vi.spyOn(apiClient, "listProjectEnvironments");
  });

  afterEach(() => {
    resolveSpy.mockRestore();
    createSpy.mockRestore();
    detectorSpy.mockRestore();
    environmentsSpy.mockRestore();
  });

  async function create(flags: Partial<CreateFlags>): Promise<unknown> {
    const func = (await createCommand.loader()) as unknown as (
      this: unknown,
      flags: CreateFlags,
      arg: string,
    ) => Promise<void>;
    try {
      await func.call(
        createContext(),
        {
          name: "Rule A",
          condition: ["first-seen"],
          action: ['{"type":"email","data":{},"config":{}}'],
          frequency: 30,
          "dry-run": false,
          json: true,
          ...flags,
        },
        "test-org/test-project",
      );
    } catch (error) {
      return error;
    }
    throw new Error("expected alert issues create to fail");
  }

  test("an environment Sentry doesn't know lists the project's environments", async () => {
    createSpy.mockRejectedValue(
      new ApiError(
        "Failed to create issue alert rule",
        400,
        '{"environment":["Environment is not part of this organization"]}',
      ),
    );
    environmentsSpy.mockResolvedValue([
      { id: "1", name: "prod", isHidden: false },
      { id: "2", name: "staging", isHidden: false },
    ]);

    const error = await create({ environment: "production" });

    expect(environmentsSpy).toHaveBeenCalledWith("test-org", "test-project");
    expect(error).toBeInstanceOf(ValidationError);
    expect((error as Error).message).toContain(
      "Environment 'production' doesn't exist",
    );
    expect((error as Error).message).toContain("prod, staging");
    expect(classifySilenced(error)).toBe("user_input_error");
  });

  test("a filter passed as a trigger points at --filter", async () => {
    createSpy.mockRejectedValue(
      new ApiError(
        "Failed to create issue alert rule",
        400,
        `{"triggers":["Condition type 'event_frequency_count' is not a valid workflow_trigger condition"]}`,
      ),
    );

    const error = await create({
      condition: [
        '{"type":"event_frequency_count","comparison":{"value":5,"interval":"1h"},"conditionResult":true}',
      ],
    });

    expect(error).toBeInstanceOf(ValidationError);
    expect((error as Error).message).toContain(
      "'event_frequency_count' is a filter, not a trigger. Pass it with --filter",
    );
  });

  test("Sentry's error code wins over the message text", async () => {
    createSpy.mockRejectedValue(
      new ApiError(
        "Failed to create issue alert rule",
        400,
        '{"triggers":{"conditions":["Reworded message"]},"code":"invalid_trigger_condition"}',
        undefined,
        { code: "invalid_trigger_condition" },
      ),
    );

    const error = await create({
      condition: [
        '{"type":"event_frequency_count","comparison":{"value":5,"interval":"1h"},"conditionResult":true}',
      ],
    });

    expect(error).toBeInstanceOf(ValidationError);
    expect((error as Error).message).toContain(
      "A condition is a filter, not a trigger. Pass it with --filter",
    );
  });

  test("an environment error code lists the project's environments", async () => {
    createSpy.mockRejectedValue(
      new ApiError(
        "Failed to create issue alert rule",
        400,
        '{"environment":["Reworded message"],"code":"environment_not_found"}',
        undefined,
        { code: "environment_not_found" },
      ),
    );
    environmentsSpy.mockResolvedValue([
      { id: "1", name: "prod", isHidden: false },
    ]);

    const error = await create({ environment: "production" });

    expect(error).toBeInstanceOf(ValidationError);
    expect((error as Error).message).toContain(
      "Environment 'production' doesn't exist",
    );
  });

  test("a legacy rule condition fails before any request", async () => {
    const error = await create({
      condition: [
        '{"id":"sentry.rules.conditions.first_seen_event.FirstSeenEventCondition"}',
      ],
    });

    expect(createSpy).not.toHaveBeenCalled();
    expect(error).toBeInstanceOf(ValidationError);
    expect((error as Error).message).toContain("legacy alert rule format");
    expect((error as Error).message).toContain("first-seen");
  });

  test("any other 400 stays a reported ApiError", async () => {
    createSpy.mockRejectedValue(
      new ApiError(
        "Failed to create issue alert rule",
        400,
        '{"name":["This field is required."]}',
      ),
    );

    const error = await create({});

    expect(error).toBeInstanceOf(ApiError);
    expect(classifySilenced(error)).toBeNull();
  });
});
