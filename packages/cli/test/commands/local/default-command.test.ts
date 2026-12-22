/**
 * A bare `sentry local` runs the project's detected dev command, and serves
 * when there is none.
 */

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { SentryContext } from "../../../src/context.js";

const run = vi.fn(async () => undefined);

vi.mock("../../../src/commands/local/run.js", () => ({
  runCommand: { loader: async () => run },
}));

const { DEFAULT_PORT, runsDetectedCommand } =
  await import("../../../src/commands/local/server.js");

type Flags = Parameters<typeof runsDetectedCommand>[1];

const flags = (overrides: Partial<Flags> = {}): Flags => ({
  host: "localhost",
  quiet: false,
  filter: [],
  json: false,
  format: "human",
  attributes: false,
  open: false,
  ...overrides,
});

describe("bare sentry local", () => {
  let project: string;
  let empty: string;

  beforeEach(async () => {
    run.mockClear();
    project = await mkdtemp(join(tmpdir(), "local-default-"));
    await writeFile(
      join(project, "package.json"),
      JSON.stringify({ scripts: { dev: "node server.js" } }),
    );
    empty = await mkdtemp(join(tmpdir(), "local-default-empty-"));
  });

  afterEach(async () => {
    await rm(project, { recursive: true, force: true });
    await rm(empty, { recursive: true, force: true });
  });

  const context = (cwd: string, prefix: string[]) =>
    ({ cwd, commandPrefix: prefix }) as unknown as SentryContext;

  test("runs the detected dev command with its flags", async () => {
    const ran = await runsDetectedCommand(
      context(project, ["sentry", "local"]),
      flags({ session: "app", port: 9000, filter: ["error"] }),
    );
    expect(ran).toBe(true);
    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({
        session: "app",
        port: 9000,
        filter: ["error"],
        verify: false,
        timeout: 0,
        "capture-output": false,
      }),
    );
  });

  test("runs a process-compose file", async () => {
    await writeFile(join(empty, "process-compose.yaml"), "processes: {}\n");
    const ran = await runsDetectedCommand(
      context(empty, ["sentry", "local"]),
      flags(),
    );
    expect(ran).toBe(true);
    expect(run).toHaveBeenCalled();
  });

  test("leaves the port to run when it was not set", async () => {
    await runsDetectedCommand(context(project, ["sentry", "local"]), flags());
    expect(run).toHaveBeenCalledWith(
      expect.not.objectContaining({ port: expect.anything() }),
    );
  });

  test("keeps an explicit --port that equals the default", async () => {
    await runsDetectedCommand(
      context(project, ["sentry", "local"]),
      flags({ port: DEFAULT_PORT }),
    );
    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({ port: DEFAULT_PORT }),
    );
  });

  test("serves when no dev command is detected", async () => {
    const ran = await runsDetectedCommand(
      context(empty, ["sentry", "local"]),
      flags(),
    );
    expect(ran).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });

  test.each([{ quiet: true }, { otlp: true }])(
    "serves with %o, which run has no spelling for",
    async (flag) => {
      const ran = await runsDetectedCommand(
        context(project, ["sentry", "local"]),
        flags(flag),
      );
      expect(ran).toBe(false);
      expect(run).not.toHaveBeenCalled();
    },
  );

  test("an explicit local serve always serves", async () => {
    const ran = await runsDetectedCommand(
      context(project, ["sentry", "local", "serve"]),
      flags(),
    );
    expect(ran).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });
});
