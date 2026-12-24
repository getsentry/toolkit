import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

const SOURCE_BIN = fileURLToPath(
  new URL("../bin/spotlight.js", import.meta.url),
);
const SOURCE_DIR = fileURLToPath(new URL("..", import.meta.url));
const MIGRATION_URL = "https://cli.sentry.dev/migrating-from-spotlight/";
const NOTICE = `\`spotlight\` is deprecated. Use \`sentry local\` instead: ${MIGRATION_URL}\n`;

// A stand-in for the `sentry` package's bin. It prints its arguments, then
// behaves as FAKE_SENTRY says: exit with a code, die from a signal, or wait
// and report the signals it gets.
const FAKE_SENTRY_BIN = `
const [mode, value] = (process.env.FAKE_SENTRY ?? "exit:0").split(":");
process.stdout.write(JSON.stringify({ args: process.argv.slice(2) }) + "\\n");
if (mode === "exit") process.exit(Number(value));
if (mode === "kill") process.kill(process.pid, value);
if (mode === "wait") {
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(signal, () => {
      process.stdout.write(signal + "\\n");
      process.exit(Number(value));
    });
  }
  process.stdout.write("ready\\n");
  setInterval(() => {}, 1000);
}
`;

/** Install the forwarder, and the fake `sentry` unless `withSentry` is false. */
function install(dir: string, withSentry = true): string {
  const spotlightDir = join(dir, "node_modules", "@spotlightjs", "spotlight");
  const bin = join(spotlightDir, "bin", "spotlight.js");
  mkdirSync(dirname(bin), { recursive: true });
  for (const file of ["package.json", "index.js", "index.d.ts"]) {
    copyFileSync(join(SOURCE_DIR, file), join(spotlightDir, file));
  }
  copyFileSync(SOURCE_BIN, bin);
  if (withSentry) {
    const sentryDir = join(dir, "node_modules", "sentry");
    mkdirSync(join(sentryDir, "dist"), { recursive: true });
    writeFileSync(
      join(sentryDir, "package.json"),
      // Like the real package, its `exports` don't include package.json.
      JSON.stringify({
        name: "sentry",
        main: "./dist/index.cjs",
        exports: { ".": { require: "./dist/index.cjs" } },
        bin: { sentry: "./dist/bin.cjs" },
      }),
    );
    writeFileSync(join(sentryDir, "dist", "index.cjs"), "");
    writeFileSync(join(sentryDir, "dist", "bin.cjs"), FAKE_SENTRY_BIN);
  }
  return bin;
}

type Run = {
  child: ChildProcess;
  stdout: () => string;
  stderr: () => string;
  done: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
};

function run(
  bin: string,
  args: string[],
  fake = "exit:0",
  extraEnv: Record<string, string> = {},
): Run {
  // `pnpm run` sets NODE_PATH to its store, where Node would find the
  // workspace CLI instead of the fake.
  const {
    NODE_PATH: _nodePath,
    SPOTLIGHT_DEBUG: _spotlightDebug,
    ...env
  } = process.env;
  const child = spawn(process.execPath, [bin, ...args], {
    env: { ...env, ...extraEnv, FAKE_SENTRY: fake },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
  child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
  const done = once(child, "close").then(([code, signal]) => ({
    code: code as number | null,
    signal: signal as NodeJS.Signals | null,
  }));
  return { child, stdout: () => stdout, stderr: () => stderr, done };
}

async function waitFor(check: () => boolean): Promise<void> {
  while (!check()) {
    // oxlint-disable-next-line no-await-in-loop -- sequential by design (poll/retry/stream/cursor)
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

let root: string;
let bin: string;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "spotlight-test-"));
  bin = install(join(root, "project"));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("spotlight", () => {
  test.each<[string[], string[]]>([
    [[], ["local", "serve"]],
    [["server"], ["local", "serve"]],
    [["3000"], ["local", "serve", "-p", "3000"]],
    [
      ["-p", "3000", "-o"],
      ["local", "serve", "-p", "3000", "-o"],
    ],
    [
      ["--port=3000", "--open"],
      ["local", "serve", "-p", "3000", "-o"],
    ],
    [["-p3000"], ["local", "serve", "-p", "3000"]],
    [["-d"], ["local", "serve", "--log-level", "debug"]],
    [
      ["server", "--debug"],
      ["local", "serve", "--log-level", "debug"],
    ],
    [["-od"], ["local", "serve", "-o", "--log-level", "debug"]],
    [
      ["-f", "json"],
      ["local", "serve", "-F", "json"],
    ],
    [["--format=human"], ["local", "serve", "-F", "human"]],
    [
      ["-A", "https://myapp.local", "--allowed-origin", "a.local, b.local"],
      [
        "local",
        "serve",
        "--allowed-origin",
        "https://myapp.local",
        "--allowed-origin",
        "a.local",
        "--allowed-origin",
        "b.local",
      ],
    ],
  ])(
    "translates spotlight %j, with only the notice",
    async (args, expected) => {
      const result = run(bin, args);

      expect(await result.done).toEqual({ code: 0, signal: null });
      expect(result.stderr()).toBe(NOTICE);
      expect(JSON.parse(result.stdout())).toEqual({ args: expected });
    },
  );

  test.each<[string[], string[]]>([
    [["tail"], ["local", "serve"]],
    [
      ["tail", "errors"],
      ["local", "serve", "-f", "error"],
    ],
    [
      ["tail", "traces"],
      ["local", "serve", "-f", "transaction"],
    ],
    [
      ["tail", "errors", "LOGS", "-f", "json"],
      ["local", "serve", "-F", "json", "-f", "error", "-f", "log"],
    ],
    [
      ["tail", "errors", "all"],
      ["local", "serve"],
    ],
    [
      ["tail", "everything"],
      ["local", "serve"],
    ],
    [
      ["tail", "*"],
      ["local", "serve"],
    ],
    [
      ["tail", "logs", "-p", "3000"],
      ["local", "serve", "-p", "3000", "-f", "log"],
    ],
  ])("translates spotlight %j to filters", async (args, expected) => {
    const result = run(bin, args);

    expect(await result.done).toEqual({ code: 0, signal: null });
    expect(result.stderr()).toBe(NOTICE);
    expect(JSON.parse(result.stdout())).toEqual({ args: expected });
  });

  test("ignores the attachments type, which has no filter", async () => {
    const result = run(bin, ["tail", "attachments", "errors"]);

    expect(await result.done).toEqual({ code: 0, signal: null });
    expect(result.stderr()).toBe(
      NOTICE +
        "Ignoring the attachments type: `sentry local` has no attachments filter.\n",
    );
    expect(JSON.parse(result.stdout())).toEqual({
      args: ["local", "serve", "-f", "error"],
    });
  });

  test("passes an unknown tail type through as a filter, with a notice", async () => {
    const result = run(bin, ["tail", "ai"]);

    expect(await result.done).toEqual({ code: 0, signal: null });
    expect(result.stderr()).toBe(
      NOTICE +
        "Passing the ai type to `sentry local` as -f ai: `spotlight tail` had no such type.\n",
    );
    expect(JSON.parse(result.stdout())).toEqual({
      args: ["local", "serve", "-f", "ai"],
    });
  });

  test.each<[string[], string[]]>([
    [["run"], ["local", "run"]],
    [
      ["run", "npm", "start"],
      ["local", "run", "--", "npm", "start"],
    ],
    [
      ["run", "-p", "3000", "-d", "node", "--watch", "server.js", "-p", "1"],
      [
        "local",
        "run",
        "-p",
        "3000",
        "--log-level",
        "debug",
        "--",
        "node",
        "--watch",
        "server.js",
        "-p",
        "1",
      ],
    ],
    [
      ["-o", "run", "--", "npm", "run", "dev"],
      ["local", "run", "-o", "--", "npm", "run", "dev"],
    ],
    [
      ["run", "-f", "json", "npm", "--help"],
      ["local", "run", "-F", "json", "--", "npm", "--help"],
    ],
  ])("translates spotlight %j", async (args, expected) => {
    const result = run(bin, args);

    expect(await result.done).toEqual({ code: 0, signal: null });
    expect(result.stderr()).toBe(NOTICE);
    expect(JSON.parse(result.stdout())).toEqual({ args: expected });
  });

  test.each<[string[], string[]]>([
    [["--help"], ["local", "--help"]],
    [["help"], ["local", "--help"]],
    [["-h"], ["local", "--help"]],
    [
      ["help", "run"],
      ["local", "run", "--help"],
    ],
    [
      ["run", "--help"],
      ["local", "run", "--help"],
    ],
    [
      ["help", "tail"],
      ["local", "serve", "--help"],
    ],
    [
      ["server", "-h"],
      ["local", "serve", "--help"],
    ],
  ])("translates spotlight %j to help", async (args, expected) => {
    const result = run(bin, args);

    expect(await result.done).toEqual({ code: 0, signal: null });
    expect(JSON.parse(result.stdout())).toEqual({ args: expected });
  });

  test.each([
    ["md", "human"],
    ["logfmt", "json"],
    ["LOGFMT", "json"],
  ])("turns -f %s into -F %s, with a notice", async (format, fallback) => {
    const result = run(bin, ["tail", "--format", format]);

    expect(await result.done).toEqual({ code: 0, signal: null });
    expect(result.stderr()).toBe(
      `${NOTICE}\`sentry local\` has no ${format.toLowerCase()} format; using -F ${fallback} instead.\n`,
    );
    expect(JSON.parse(result.stdout())).toEqual({
      args: ["local", "serve", "-F", fallback],
    });
  });

  test("turns SPOTLIGHT_DEBUG on into --log-level debug", async () => {
    const result = run(bin, [], "exit:0", { SPOTLIGHT_DEBUG: "1" });

    expect(await result.done).toEqual({ code: 0, signal: null });
    expect(JSON.parse(result.stdout())).toEqual({
      args: ["local", "serve", "--log-level", "debug"],
    });
  });

  test("passes unknown flags through unchanged, with a notice", async () => {
    const result = run(bin, ["--host=0.0.0.0", "-q"]);

    expect(await result.done).toEqual({ code: 0, signal: null });
    expect(result.stderr()).toBe(
      NOTICE +
        "Passing --host to `sentry local` unchanged: `spotlight` had no such option.\n" +
        "Passing -q to `sentry local` unchanged: `spotlight` had no such option.\n",
    );
    expect(JSON.parse(result.stdout())).toEqual({
      args: ["local", "serve", "--host=0.0.0.0", "-q"],
    });
  });

  test("passes unknown commands through unchanged, with a notice", async () => {
    const result = run(bin, ["event", "list", "web", "--json"]);

    expect(await result.done).toEqual({ code: 0, signal: null });
    expect(result.stderr()).toBe(
      NOTICE +
        "Passing --json to `sentry local` unchanged: `spotlight` had no such option.\n" +
        "Passing event to `sentry local` unchanged: `spotlight` had no such command.\n",
    );
    expect(JSON.parse(result.stdout())).toEqual({
      args: ["local", "event", "list", "web", "--json"],
    });
  });

  test("passes extra server arguments through, with a notice", async () => {
    const result = run(bin, ["server", "extra"]);

    expect(await result.done).toEqual({ code: 0, signal: null });
    expect(result.stderr()).toBe(
      NOTICE +
        "Passing extra to `sentry local` unchanged: `spotlight server` takes no arguments.\n",
    );
    expect(JSON.parse(result.stdout())).toEqual({
      args: ["local", "serve", "extra"],
    });
  });

  test("ignores a flag that is missing its value, with a notice", async () => {
    const result = run(bin, ["-p"]);

    expect(await result.done).toEqual({ code: 0, signal: null });
    expect(result.stderr()).toBe(NOTICE + "Ignoring -p: it needs a value.\n");
    expect(JSON.parse(result.stdout())).toEqual({ args: ["local", "serve"] });
  });

  test.each([[["mcp"]], [["--stdio-mcp"]], [["help", "mcp"]]])(
    "prints guidance for spotlight %j and exits with 1",
    async (args) => {
      const result = run(bin, args);

      expect(await result.done).toEqual({ code: 1, signal: null });
      expect(result.stdout()).toBe("");
      expect(result.stderr()).toBe(
        NOTICE +
          "`spotlight mcp` has no replacement: `sentry local` has no MCP server. Agents use the CLI instead:\n" +
          "  sentry local run --session <name> -- <command>\n" +
          "  sentry issue list @local/<name> --json\n" +
          "  sentry log list @local/<name> --json\n" +
          "  sentry trace list @local/<name> --json\n" +
          "To keep using `spotlight mcp`, pin Spotlight 4: npx -y @spotlightjs/spotlight@4 mcp\n" +
          `See ${MIGRATION_URL}#agents-instead-of-spotlight-mcp\n`,
      );
    },
  );

  test("exits with the CLI's exit code", async () => {
    const result = run(bin, [], "exit:21");

    expect(await result.done).toEqual({ code: 21, signal: null });
  });

  test.skipIf(process.platform === "win32")(
    "ends with the signal that killed the CLI",
    async () => {
      const result = run(bin, [], "kill:SIGTERM");

      expect(await result.done).toEqual({ code: null, signal: "SIGTERM" });
    },
  );

  test.skipIf(process.platform === "win32")(
    "passes SIGTERM on to the CLI",
    async () => {
      const result = run(bin, [], "wait:7");
      await waitFor(() => result.stdout().includes("ready"));

      result.child.kill("SIGTERM");

      expect(await result.done).toEqual({ code: 7, signal: null });
      expect(result.stdout()).toContain("SIGTERM\n");
    },
  );

  test.skipIf(process.platform === "win32")(
    "passes SIGHUP on to the CLI",
    async () => {
      const result = run(bin, [], "wait:7");
      await waitFor(() => result.stdout().includes("ready"));

      result.child.kill("SIGHUP");

      expect(await result.done).toEqual({ code: 7, signal: null });
      expect(result.stdout()).toContain("SIGHUP\n");
    },
  );

  test.skipIf(process.platform === "win32")(
    "passes a second SIGINT on to the CLI right away",
    async () => {
      const result = run(bin, [], "wait:130");
      await waitFor(() => result.stdout().includes("ready"));

      // The first one stands for Ctrl-C, which the terminal sends the CLI too.
      result.child.kill("SIGINT");
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(result.stdout()).not.toContain("SIGINT");
      result.child.kill("SIGINT");

      expect(await result.done).toEqual({ code: 130, signal: null });
      expect(result.stdout()).toContain("SIGINT\n");
    },
  );

  test("fails when the `sentry` package is missing", async () => {
    const result = run(install(join(root, "no-sentry"), false), []);

    expect(await result.done).toEqual({ code: 1, signal: null });
    expect(result.stderr()).toBe(
      `${NOTICE}Could not find the \`sentry\` package. Run \`npx sentry local\` instead.\n`,
    );
  });
});

describe("the Node API", () => {
  test.each(["@spotlightjs/spotlight", "@spotlightjs/spotlight/sdk"])(
    "importing %s throws an error that names the migration guide",
    async (specifier) => {
      const project = join(root, "project");
      const child = spawn(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `await import(${JSON.stringify(specifier)});`,
        ],
        { cwd: project, stdio: ["ignore", "pipe", "pipe"] },
      );
      let stderr = "";
      child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
      const [code] = await once(child, "close");

      expect(code).toBe(1);
      expect(stderr).toContain(
        `Error: @spotlightjs/spotlight 5 has no Node API: \`setupSpotlight\`, \`startServer\` and \`@spotlightjs/spotlight/sdk\` were removed with Spotlight. Pin @spotlightjs/spotlight@4, or run \`sentry local\` instead: ${MIGRATION_URL}\n`,
      );
    },
  );
});
