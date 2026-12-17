/**
 * `project create` offering to run the platform's wizard.
 *
 * The prompt depends on the terminal, CI and agent detection, which this
 * file mocks; `create.test.ts` covers the rest of the command.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createCommand } from "../../../src/commands/project/create.js";
import type { SentryContext } from "../../../src/context.js";

vi.mock("node:tty", () => ({ isatty: vi.fn(() => true) }));
vi.mock("../../../src/lib/ci.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/lib/ci.js")>()),
  isCi: vi.fn(() => false),
}));
vi.mock("../../../src/lib/detect-agent.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../src/lib/detect-agent.js")
  >()),
  detectAgent: vi.fn(() => undefined),
}));
const { mockPrompt } = vi.hoisted(() => ({
  mockPrompt:
    vi.fn<(message: string, opts: unknown) => Promise<boolean | symbol>>(),
}));
vi.mock("../../../src/lib/prompt.js", () => ({ prompt: mockPrompt }));
vi.mock("../../../src/lib/wizard/run.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/lib/wizard/run.js")>()),
  launchWizard: vi.fn(),
}));
vi.mock("../../../src/lib/api/projects.js");
vi.mock("../../../src/lib/api/teams.js");
vi.mock("../../../src/lib/api/repositories.js");
vi.mock("../../../src/lib/resolve-target.js");

// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for vi.spyOn mocking
import * as tty from "node:tty";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for vi.spyOn mocking
import * as projectsApi from "../../../src/lib/api/projects.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for vi.spyOn mocking
import * as teamsApi from "../../../src/lib/api/teams.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for vi.spyOn mocking
import * as ci from "../../../src/lib/ci.js";
import { DEFAULT_SENTRY_URL } from "../../../src/lib/constants.js";
import { setOrgRegion } from "../../../src/lib/db/regions.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for vi.spyOn mocking
import * as gitLib from "../../../src/lib/git.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for vi.spyOn mocking
import * as resolveTarget from "../../../src/lib/resolve-target.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for vi.spyOn mocking
import * as wizardRun from "../../../src/lib/wizard/run.js";
import type { Writer } from "../../../src/types/index.js";
import { loadCommand, useTestConfigDir } from "../../helpers.js";

useTestConfigDir("test-project-create-wizard-");

function createMockContext(): SentryContext {
  return {
    process,
    env: process.env,
    stdout: { write: vi.fn<Writer["write"]>(() => true) },
    stderr: { write: vi.fn<Writer["write"]>(() => true) },
    stdin: process.stdin,
    cwd: "/tmp",
    homeDir: "/tmp",
    configDir: "/tmp",
  };
}

describe("project create wizard offer", () => {
  const promptSpy = mockPrompt;
  const launchSpy = vi.mocked(wizardRun.launchWizard);
  const isattySpy = vi.mocked(tty.isatty);
  const isCiSpy = vi.mocked(ci.isCi);

  async function create(
    flags: Record<string, unknown>,
    ...specs: string[]
  ): Promise<void> {
    const func = await loadCommand(createCommand);
    await func.call(createMockContext(), { json: false, ...flags }, ...specs);
  }

  beforeEach(() => {
    setOrgRegion("acme-corp", DEFAULT_SENTRY_URL);
    vi.mocked(resolveTarget.resolveOrg).mockResolvedValue({ org: "acme-corp" });
    vi.mocked(teamsApi.listTeams).mockResolvedValue([
      { id: "1", slug: "engineering", name: "Engineering", isMember: true },
    ]);
    vi.mocked(projectsApi.createProjectWithDsn).mockImplementation(
      async (_org, _team, body) => ({
        project: {
          id: "999",
          slug: body.name,
          name: body.name,
          platform: body.platform ?? null,
        },
        dsn: null,
        url: `https://sentry.io/settings/acme-corp/projects/${body.name}/`,
      }),
    );
    vi.spyOn(gitLib, "inferRepositoryName").mockResolvedValue(undefined);
    isattySpy.mockReturnValue(true);
    isCiSpy.mockReturnValue(false);
    promptSpy.mockResolvedValue(true);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  test("runs the wizard for the new project on yes", async () => {
    await create({}, "web:javascript-nextjs");

    expect(promptSpy).toHaveBeenCalledWith(
      "Run the Next.js wizard in this directory now?",
      { type: "confirm", initial: false },
    );
    expect(launchSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        integration: "nextjs",
        wizardOptions: expect.objectContaining({
          target: { type: "explicit", org: "acme-corp", project: "web" },
        }),
      }),
    );
  });

  test("doesn't run the wizard on no", async () => {
    promptSpy.mockResolvedValue(false);
    await create({}, "web:javascript-nextjs");

    expect(promptSpy).toHaveBeenCalled();
    expect(launchSpy).not.toHaveBeenCalled();
  });

  test.each([
    ["--json", { json: true }],
    ["--dry-run", { "dry-run": true }],
  ])("doesn't ask with %s", async (_name, flags) => {
    await create(flags, "web:javascript-nextjs");

    expect(promptSpy).not.toHaveBeenCalled();
  });

  test("doesn't ask without a terminal", async () => {
    isattySpy.mockReturnValue(false);
    await create({}, "web:javascript-nextjs");

    expect(promptSpy).not.toHaveBeenCalled();
  });

  test("doesn't ask in CI", async () => {
    isCiSpy.mockReturnValue(true);
    await create({}, "web:javascript-nextjs");

    expect(promptSpy).not.toHaveBeenCalled();
  });

  test("doesn't ask for a platform without a wizard", async () => {
    await create({}, "api:python");

    expect(promptSpy).not.toHaveBeenCalled();
  });

  test("doesn't ask when creating several projects", async () => {
    await create({}, "web:javascript-nextjs", "app:react-native");

    expect(promptSpy).not.toHaveBeenCalled();
  });
});
