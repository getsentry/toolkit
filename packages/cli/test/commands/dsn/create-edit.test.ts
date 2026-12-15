/** `dsn edit` and `dsn create` through the real route, SDK, and HTTP boundary. */

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { run } from "@stricli/core";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { app } from "../../../src/app.js";
import { buildContext } from "../../../src/context.js";
import { setAuthToken } from "../../../src/lib/db/auth.js";
import { setOrgRegions } from "../../../src/lib/db/regions.js";
import { EXIT } from "../../../src/lib/errors.js";
import {
  disableResponseCache,
  resetCacheState,
} from "../../../src/lib/response-cache.js";
import { resetAuthenticatedFetch } from "../../../src/lib/sentry-client.js";
import { mockFetch, useEnvSandbox, useTestConfigDir } from "../../helpers.js";

useEnvSandbox([
  "SENTRY_ORG",
  "SENTRY_PROJECT",
  "SENTRY_DSN",
  "SENTRY_AUTH_TOKEN",
  "SENTRY_TOKEN",
  "SENTRY_URL",
  "SENTRY_HOST",
]);
const configDir = useTestConfigDir("dsn-edit-", { isolateProjectRoot: true });

const KEY_ID = "0123456789abcdef0123456789abcdef";
const PUBLIC_DSN = `https://${KEY_ID}@o1.ingest.us.sentry.io/42`;
const KEYS_PATH = "/api/0/projects/test-org/web/keys/";

/** A client key as Sentry serializes it, secrets included. */
function key(overrides: Record<string, unknown> = {}) {
  return {
    id: KEY_ID,
    name: "Browser",
    label: "Browser",
    public: KEY_ID,
    secret: "fedcba9876543210fedcba9876543210",
    projectId: 42,
    isActive: true,
    rateLimit: null,
    dsn: {
      public: PUBLIC_DSN,
      secret: `https://${KEY_ID}:secret@o1.ingest.us.sentry.io/42`,
      csp: "https://o1.ingest.us.sentry.io/api/42/csp-report/",
    },
    browserSdkVersion: "latest",
    browserSdk: { choices: [["latest", "latest"]] },
    dateCreated: "2026-01-01T00:00:00Z",
    dynamicSdkLoaderOptions: {
      hasReplay: false,
      hasPerformance: true,
      hasDebug: false,
      hasFeedback: false,
      hasLogsAndMetrics: false,
    },
    ...overrides,
  };
}

type Sent = { method: string; path: string; body: unknown };

/** Answer key requests with `respond`, recording what the command sent. */
function mockKeys(respond: (sent: Sent) => Response) {
  const requests: Sent[] = [];
  globalThis.fetch = mockFetch(async (input, init) => {
    const request = new Request(input, init);
    const text = await request.text();
    const sent = {
      method: request.method,
      path: new URL(request.url).pathname,
      body: text ? JSON.parse(text) : undefined,
    };
    requests.push(sent);
    return respond(sent);
  });
  return requests;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

let originalFetch: typeof fetch;

beforeEach(() => {
  originalFetch = globalThis.fetch;
  resetCacheState();
  disableResponseCache();
  resetAuthenticatedFetch();
  setAuthToken("test-token");
  setOrgRegions([
    {
      slug: "test-org",
      regionUrl: "https://us.sentry.io",
      orgId: "1",
      orgName: "Test Org",
    },
  ]);
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  resetCacheState();
  resetAuthenticatedFetch();
});

/**
 * Run `sentry dsn <args>` in this process, as the CLI does, with `stdin` as
 * standard input.
 */
async function dsnWithStdin(stdin: string | undefined, ...args: string[]) {
  const output = { stdout: "", stderr: "" };
  const cliProcess = {
    env: process.env,
    cwd: () => configDir(),
    stdin: stdin === undefined ? process.stdin : Readable.from([stdin]),
    exitCode: undefined as number | undefined,
    stdout: {
      write: (chunk: string) => {
        output.stdout += chunk;
        return true;
      },
    },
    stderr: {
      write: (chunk: string) => {
        output.stderr += chunk;
        return true;
      },
    },
  };
  await run(
    app,
    ["dsn", ...args],
    buildContext(cliProcess as unknown as NodeJS.Process),
  );
  return { ...output, exitCode: cliProcess.exitCode ?? 0 };
}

/** Run `sentry dsn <args>` in this process, as the CLI does. */
async function dsn(...args: string[]) {
  return await dsnWithStdin(undefined, ...args);
}

/** The JSON a key prints as: its settings and public DSN, no secrets. */
const KEY_OUTPUT = {
  org: "test-org",
  project: "web",
  id: KEY_ID,
  name: "Browser",
  isActive: true,
  rateLimit: null,
  browserSdkVersion: "latest",
  dynamicSdkLoaderOptions: key().dynamicSdkLoaderOptions,
  dateCreated: "2026-01-01T00:00:00Z",
  dsn: PUBLIC_DSN,
};

const OTHER_KEY_ID = "fedcba9876543210fedcba9876543210";

/**
 * Answer the key list with a key named Browser and one named EU/Prod, and
 * every other request with `respond`.
 */
function mockProjectKeys(
  respond: (sent: Sent) => Response = () => json(key()),
) {
  return mockKeys((sent) =>
    sent.method === "GET" && sent.path === KEYS_PATH
      ? json([key(), key({ id: OTHER_KEY_ID, name: "EU/Prod" })])
      : respond(sent),
  );
}

describe("dsn create", () => {
  test.each([
    { form: "<org>/<project>/<name>", args: ["test-org/web/ Production "] },
    { form: "<org>/<project> <name>", args: ["test-org/web", "Production"] },
  ])(
    "creates a key named in $form and prints its public fields only",
    async ({ args }) => {
      const requests = mockKeys(() => json(key({ name: "Production" }), 201));

      const { stdout } = await dsn("create", ...args, "--json");

      expect(requests).toEqual([
        { method: "POST", path: KEYS_PATH, body: { name: "Production" } },
      ]);
      expect(JSON.parse(stdout)).toEqual({
        ...KEY_OUTPUT,
        name: "Production",
      });
    },
  );

  test("takes a name with a slash after the project", async () => {
    const requests = mockKeys(() => json(key({ name: "EU/Prod" }), 201));

    await dsn("create", "test-org/web", "EU/Prod", "--json");

    expect(requests.map((sent) => sent.body)).toEqual([{ name: "EU/Prod" }]);
  });

  test("--dry-run sends nothing", async () => {
    const requests = mockKeys(() => json(key(), 201));

    const { stdout } = await dsn(
      "create",
      "test-org/web/CI",
      "--dry-run",
      "--json",
    );

    expect(requests).toEqual([]);
    expect(JSON.parse(stdout)).toEqual({
      dryRun: true,
      org: "test-org",
      project: "web",
      name: "CI",
    });
  });

  test("needs a name", async () => {
    const requests = mockKeys(() => json(key(), 201));

    const { exitCode } = await dsn("create", "test-org/web/", "--json");

    expect(requests).toEqual([]);
    expect(exitCode).not.toBe(0);
  });
});

describe("dsn edit", () => {
  test("sends only the settings passed, and prints what Sentry saved", async () => {
    const requests = mockKeys(() =>
      json(key({ name: "Prod", isActive: false })),
    );

    const { stdout } = await dsn(
      "edit",
      `test-org/web/${KEY_ID}`,
      "--name",
      "Prod",
      "--status",
      "disabled",
      "--json",
    );

    expect(requests).toEqual([
      {
        method: "PUT",
        path: `${KEYS_PATH}${KEY_ID}/`,
        body: { name: "Prod", isActive: false },
      },
    ]);
    expect(JSON.parse(stdout)).toEqual({
      ...KEY_OUTPUT,
      name: "Prod",
      isActive: false,
    });
  });

  test.each([
    { form: "<org>/<project>/<name>", args: ["test-org/web/Browser"] },
    { form: "<org>/<project> <name>", args: ["test-org/web", "Browser"] },
    { form: "a public DSN", args: [PUBLIC_DSN, "test-org/web"] },
  ])("finds the key by $form", async ({ args }) => {
    const requests = mockProjectKeys();

    await dsn("edit", ...args, "--status", "active");

    expect(requests.filter((sent) => sent.method === "PUT")).toEqual([
      {
        method: "PUT",
        path: `${KEYS_PATH}${KEY_ID}/`,
        body: { isActive: true },
      },
    ]);
  });

  test("finds a key whose name has a slash, after the project", async () => {
    const requests = mockProjectKeys();

    await dsn("edit", "test-org/web", "EU/Prod", "--status", "active");

    expect(requests.at(-1)?.path).toBe(`${KEYS_PATH}${OTHER_KEY_ID}/`);
  });

  test("a name no key has is not found", async () => {
    const requests = mockProjectKeys();

    const { stderr, exitCode } = await dsn(
      "edit",
      "test-org/web/Nope",
      "--status",
      "active",
    );

    expect(requests.filter((sent) => sent.method === "PUT")).toEqual([]);
    expect(stderr).toContain("Client key 'Nope' not found in test-org/web");
    expect(exitCode).toBe(EXIT.RESOLUTION);
  });

  test("a name several keys have asks for an ID", async () => {
    const requests = mockKeys((sent) =>
      sent.method === "GET"
        ? json([key(), key({ id: OTHER_KEY_ID })])
        : json(key()),
    );

    const { stderr, exitCode } = await dsn(
      "edit",
      "test-org/web/Browser",
      "--status",
      "active",
    );

    expect(requests.filter((sent) => sent.method === "PUT")).toEqual([]);
    expect(stderr).toContain(`${KEY_ID}, ${OTHER_KEY_ID}`);
    expect(exitCode).toBe(EXIT.VALIDATION);
  });

  test("sets a rate limit, and removes one", async () => {
    const limit = { count: 1000, window: 3600 };
    const requests = mockKeys((sent) =>
      json(
        key({
          rateLimit:
            (sent.body as { rateLimit: { count: number | null } }).rateLimit
              .count === null
              ? null
              : limit,
        }),
      ),
    );

    const set = await dsn(
      "edit",
      `test-org/web/${KEY_ID}`,
      "--rate-limit",
      "1000/3600",
      "--json",
    );
    await dsn("edit", `test-org/web/${KEY_ID}`, "--rate-limit", "none");

    expect(requests.map((sent) => sent.body)).toEqual([
      { rateLimit: limit },
      // Sentry removes a limit whose count or window is null
      { rateLimit: { count: null, window: null } },
    ]);
    expect(JSON.parse(set.stdout).rateLimit).toEqual(limit);
  });

  test("reports a rate limit Sentry did not save", async () => {
    // Plans without DSN rate limits get a 200 with the limit unchanged
    mockKeys(() => json(key()));
    const args = ["edit", `test-org/web/${KEY_ID}`, "--rate-limit", "10/60"];

    const human = await dsn(...args);
    const machine = await dsn(...args, "--json");

    expect(human.stdout).toContain("Sentry did not save the rate limit change");
    expect(JSON.parse(machine.stdout)).toMatchObject({
      rateLimit: null,
      warnings: [
        expect.stringContaining("Sentry did not save the rate limit change"),
      ],
    });
  });

  test("leaves out warnings when Sentry saved every change", async () => {
    const limit = { count: 10, window: 60 };
    mockKeys(() => json(key({ rateLimit: limit })));

    const { stdout } = await dsn(
      "edit",
      `test-org/web/${KEY_ID}`,
      "--rate-limit",
      "10/60",
      "--json",
    );

    expect(JSON.parse(stdout)).not.toHaveProperty("warnings");
  });

  test("turns Loader Script options on and off, and sets its SDK version", async () => {
    const requests = mockKeys(() => json(key()));

    await dsn(
      "edit",
      `test-org/web/${KEY_ID}`,
      "--loader-replay",
      "--no-loader-debug",
      "--loader-logs-and-metrics",
      "--loader-sdk-version",
      "10.x",
    );

    expect(requests.map((sent) => sent.body)).toEqual([
      {
        browserSdkVersion: "10.x",
        dynamicSdkLoaderOptions: {
          hasReplay: true,
          hasDebug: false,
          hasLogsAndMetrics: true,
        },
      },
    ]);
  });

  test("takes settings from a --settings file, with flags winning", async () => {
    const requests = mockKeys(() => json(key()));
    const file = join(configDir(), "settings.json");
    writeFileSync(
      file,
      JSON.stringify({
        name: "From file",
        status: "disabled",
        "rate-limit": "none",
        "loader-replay": true,
      }),
    );

    await dsn(
      "edit",
      `test-org/web/${KEY_ID}`,
      "--settings",
      file,
      "--status",
      "active",
    );

    expect(requests.map((sent) => sent.body)).toEqual([
      {
        name: "From file",
        isActive: true,
        rateLimit: { count: null, window: null },
        dynamicSdkLoaderOptions: { hasReplay: true },
      },
    ]);
  });

  test("reads --settings - from standard input", async () => {
    const requests = mockKeys(() => json(key()));

    await dsnWithStdin(
      '{"rate-limit": "100/60", "loader-feedback": false}',
      "edit",
      `test-org/web/${KEY_ID}`,
      "--settings",
      "-",
    );

    expect(requests.map((sent) => sent.body)).toEqual([
      {
        rateLimit: { count: 100, window: 60 },
        dynamicSdkLoaderOptions: { hasFeedback: false },
      },
    ]);
  });

  test("prints the saved settings, with the DSN on its own line", async () => {
    mockKeys(() =>
      json(
        key({
          rateLimit: { count: 1000, window: 3600 },
          dynamicSdkLoaderOptions: {
            ...key().dynamicSdkLoaderOptions,
            hasReplay: true,
          },
        }),
      ),
    );

    const { stdout } = await dsn(
      "edit",
      `test-org/web/${KEY_ID}`,
      "--loader-replay",
    );

    expect(stdout).toContain("DSN updated");
    expect(stdout).toContain("1000 events per 1 hour");
    expect(stdout).toContain("Tracing, Session Replay");
    expect(stdout).toContain(`\n${PUBLIC_DSN}`);
    expect(stdout).not.toContain("secret");
  });

  test("a key ID the project doesn't have is not found", async () => {
    mockKeys(() =>
      json({ detail: "The requested resource does not exist" }, 404),
    );

    const { stderr, exitCode } = await dsn(
      "edit",
      `test-org/web/${KEY_ID}`,
      "--status",
      "disabled",
    );

    expect(stderr).toContain(
      `Client key '${KEY_ID}' not found in test-org/web`,
    );
    expect(exitCode).toBe(EXIT.RESOLUTION);
  });

  test.each([
    { name: "no settings", args: [] },
    { name: "a rate limit without a window", args: ["--rate-limit", "10"] },
    { name: "a zero count", args: ["--rate-limit", "0/60"] },
    { name: "a window over a day", args: ["--rate-limit", "10/86401"] },
    { name: "a blank name", args: ["--name", " "] },
  ])("rejects $name before sending anything", async ({ args }) => {
    const requests = mockKeys(() => json(key()));

    const { exitCode } = await dsn("edit", `test-org/web/${KEY_ID}`, ...args);

    expect(requests).toEqual([]);
    expect(exitCode).not.toBe(0);
  });

  test.each([
    { name: "not JSON", content: "status: disabled" },
    { name: "not an object", content: "[]" },
    { name: "an unknown setting", content: '{"rateLimit": "10/60"}' },
    { name: "a value of the wrong type", content: '{"loader-replay": "yes"}' },
    { name: "a value the flag would reject", content: '{"status": "off"}' },
  ])("rejects a --settings file with $name", async ({ content }) => {
    const requests = mockKeys(() => json(key()));

    const { exitCode } = await dsnWithStdin(
      content,
      "edit",
      `test-org/web/${KEY_ID}`,
      "--settings",
      "-",
    );

    expect(requests).toEqual([]);
    expect(exitCode).toBe(EXIT.VALIDATION);
  });
});
