import { describe, expect, test } from "vitest";
import { splitSessionArgument } from "../../../src/commands/local/run-session-argument.js";

/** Split `words` as typed after `sentry local run`, with the `--` dropped as the parser does. */
function split(
  words: string[],
  options: { hasApps?: boolean; session?: string } = {},
) {
  const separator = words.indexOf("--");
  const args = words.filter((_, index) => index !== separator);
  const apps = options.hasApps ? ["--app", "api=x"] : [];
  const argv = ["node", "sentry", "local", "run", ...apps, ...words];
  return splitSessionArgument(args, argv, {
    hasApps: options.hasApps ?? false,
    session: options.session,
  });
}

describe("splitSessionArgument", () => {
  test.each([
    [
      ["web", "--", "npm", "run", "dev"],
      ["npm", "run", "dev"],
    ],
    [
      ["web", "--", "npm", "run", "dev", "--", "--port", "3000"],
      ["npm", "run", "dev", "--", "--port", "3000"],
    ],
    [
      ["web", "--", "npm run dev", "npm run api"],
      ["npm run dev", "npm run api"],
    ],
  ])("one word before -- is the session: %j", (words, command) => {
    expect(split(words)).toEqual({ session: "web", command });
  });

  test.each([
    [["web"]],
    [["web", "--"]],
    [["npm", "run", "dev"]],
    [["--", "npm", "run", "dev"]],
    [["npm", "run", "--", "dev"]],
    [["./dev.sh", "--", "--port", "3000"]],
    [["./dev.sh", "--", "build"]],
    [["npm run dev", "--", "npm run api"]],
  ])("stays a command: %j", (words) => {
    const command = words.filter((word) => word !== "--");
    expect(split(words)).toEqual({ session: undefined, command });
    expect(split(words, { session: "app" })).toEqual({
      session: "app",
      command,
    });
  });

  test("with --app, one word that is not after -- is the session", () => {
    const apps = { hasApps: true };
    expect(split(["web"], apps)).toEqual({ session: "web", command: [] });
    for (const words of [
      ["--", "npm"],
      ["web", "--", "npm"],
      ["web", "api"],
      ["npm run dev"],
      ["./web"],
    ]) {
      expect(split(words, apps).session).toBeUndefined();
      expect(split(words, apps).command).not.toEqual([]);
    }
  });

  test("a library call has no argv, so its words are the command", () => {
    const options = { hasApps: false, session: undefined };
    expect(splitSessionArgument(["npm", "start"], undefined, options)).toEqual({
      session: undefined,
      command: ["npm", "start"],
    });
  });

  test("refuses both forms", () => {
    expect(() => split(["npm", "--", "test"], { session: "web" })).toThrow(
      "Name the session once: npm or --session web. If npm is part of the command, put it after --.",
    );
    expect(() => split(["app"], { hasApps: true, session: "web" })).toThrow(
      "Name the session once: app or --session web.",
    );
  });
});
