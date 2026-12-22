/** Which commands read organization `@local`, and how the others refuse it. */

import { homedir } from "node:os";
import { run } from "@stricli/core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { app, routes } from "../../src/app.js";
import type { SentryContext } from "../../src/context.js";
import { getConfigDir } from "../../src/lib/db/index.js";
import {
  hasSpacedLocalSession,
  LOCAL_COMMANDS,
  resetLocalServerForTesting,
  setLocalServerLocator,
  targetInHint,
} from "../../src/lib/local-server.js";
import {
  extractCommandCompletions,
  type RouteMap,
} from "../../src/lib/introspect.js";
import { useTestConfigDir } from "../helpers.js";

useTestConfigDir("local-server-");

const fetchMock = vi.fn(() => Promise.reject(new Error("unexpected request")));

beforeEach(() => {
  setLocalServerLocator(async () => undefined);
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetLocalServerForTesting();
});

/** Run a command line and return what it writes to stderr. */
async function stderrOf(...args: string[]): Promise<string> {
  let stderr = "";
  const write = (text: string) => {
    stderr += text;
    return true;
  };
  const base: SentryContext = {
    process: Object.create(process, {
      stdout: { value: { write: () => true } },
      stderr: { value: { write } },
    }) as NodeJS.Process,
    env: process.env,
    cwd: process.cwd(),
    homeDir: homedir(),
    configDir: getConfigDir(),
    stdout: { write: () => true },
    stderr: { write },
    stdin: process.stdin,
  };
  try {
    await run(app, args, {
      ...base,
      forCommand: ({ prefix }) => ({ ...base, commandPrefix: prefix }),
    });
  } catch (error) {
    // Errors that `sentry` handles after the command, such as a missing login
    stderr += String(error);
  }
  return stderr;
}

const REFUSED = "is not available on Sentry Local";

describe("supportsLocal", () => {
  test("generates the list that errors name", () => {
    // On failure, run `pnpm run generate`.
    const commands = extractCommandCompletions(routes as unknown as RouteMap);
    expect(LOCAL_COMMANDS).toEqual(
      Object.keys(commands).filter((path) => commands[path]?.supportsLocal),
    );
    expect(LOCAL_COMMANDS).toContain("trace list");
  });

  test.each(["trace list", "trace ls", "traces", "issues", "explore -F id"])(
    "accepts @local in `%s`",
    async (command) => {
      const stderr = await stderrOf(...command.split(" "), "@local/web");
      expect(stderr).toContain("Sentry Local isn't running");
    },
  );

  test.each(["@local", "@local/", "@local/web", "@local/@latest"])(
    "refuses %s in a command that doesn't declare it",
    async (target) => {
      expect(await stderrOf("project", "view", target)).toMatch(
        /'sentry project view' is not available on Sentry Local.*trace list.*trace view/s,
      );
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  test("refuses @local as --org", async () => {
    expect(await stderrOf("project", "list", "--org", "@local")).toContain(
      REFUSED,
    );
  });

  test("reports a malformed @local target of a supported command", async () => {
    expect(await stderrOf("trace", "list", "@local")).toMatch(
      /Failed to parse "@local".*@local\/<session>/s,
    );
  });

  test("leaves the version of an npm package in the scope @local alone", async () => {
    expect(await stderrOf("release", "view", "@local/web@1.0.0")).not.toContain(
      REFUSED,
    );
  });
});

test("hasSpacedLocalSession tells a session name from several pasted IDs", () => {
  const hex = "ab".repeat(16);
  for (const arg of [
    "@local/my app",
    "@local/my app/12",
    "@local/2 apps/12",
    "@local/build 12",
    `@local/my app/${hex}`,
    "@local/my app/@latest",
  ]) {
    expect(hasSpacedLocalSession(arg), arg).toBe(true);
  }
  for (const arg of [
    "@local/web",
    "@local/1 2",
    "@local/1 @local/2",
    "@local/web/1\n@local/web/2",
    `@local/web ${hex}`,
    "acme/my app",
  ]) {
    expect(hasSpacedLocalSession(arg), arg).toBe(false);
  }
});

test("targetInHint quotes a @local target only when the shell needs it", () => {
  expect(targetInHint("@local/my app/<id>")).toBe("'@local/my app/<id>'");
  expect(targetInHint("@local/it's")).toBe(`'@local/it'"'"'s'`);
  for (const target of [
    "@local/web/<trace-id>",
    "@local/café",
    "acme/my app",
  ]) {
    expect(targetInHint(target)).toBe(target);
  }
});
