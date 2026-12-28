/**
 * Test Helpers
 *
 * Shared utilities for test setup and teardown.
 */

import { execFileSync } from "node:child_process";
import {
  chmodSync,
  closeSync,
  mkdirSync,
  openSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  ArgumentParseError,
  type BaseArgs,
  type BaseFlags,
  type Command,
  type CommandContext,
} from "@stricli/core";
import { afterEach, beforeEach, expect } from "vitest";
import {
  resetAccountSelection,
  resetAuthRowCache,
  resetAuthTokenCache,
  resetHasStoredCredsCache,
  resetIdentityFingerprintCache,
} from "../src/lib/db/auth.js";
import { CONFIG_DIR_ENV_VAR, closeDatabase } from "../src/lib/db/index.js";
import { ENV_VAR_AGENTS } from "../src/lib/detect-agent.js";
import { resetTipsCache } from "../src/lib/tips.js";
import type { withProgress } from "../src/lib/polling.js";
import type { SentryIssue } from "../src/types/index.js";

// re-exporting a single constant, not a barrel
export { TEST_TMP_DIR } from "./constants.js";

import { TEST_TMP_DIR } from "./constants.js";

/** First parameter of `fetch`, without relying on the DOM `RequestInfo` type. */
type FetchInput = Parameters<typeof fetch>[0];

mkdirSync(TEST_TMP_DIR, { recursive: true });

type TestConfigDirOptions = {
  /**
   * Creates a .git directory to make this an isolated "project root".
   * This prevents DSN detection from walking up to the actual project root,
   * which would find real DSNs and cause fingerprint mismatches in tests.
   */
  isolateProjectRoot?: boolean;
};

/**
 * Creates a unique temporary directory for test isolation.
 * Uses a namespaced subdirectory under the OS temp directory.
 *
 * @param prefix - Directory name prefix (default: "sentry-test-")
 * @param options - Configuration options
 * @returns Full path to the created temporary directory
 */
export async function createTestConfigDir(
  prefix = "sentry-test-",
  options?: TestConfigDirOptions,
): Promise<string> {
  const dir = await mkdtemp(join(TEST_TMP_DIR, prefix));

  if (options?.isolateProjectRoot) {
    mkdirSync(join(dir, ".git"));
  }

  return dir;
}

/**
 * Safely removes a test directory.
 *
 * @param dir - Directory path to remove
 */
export async function cleanupTestDir(dir: string): Promise<void> {
  try {
    await rm(dir, { recursive: true, force: true });
  } catch {
    // Ignore cleanup errors
  }
}

/**
 * Helper type for fetch mock functions.
 * Bun's fetch type includes extra properties like `preconnect` that our mocks don't have.
 * Supports both full signature and simpler forms for tests that don't need input/init.
 */
type FetchMockFn =
  | ((input: FetchInput, init?: RequestInit) => Promise<Response>)
  | (() => Promise<Response>);

/**
 * Create a properly typed fetch mock for tests.
 * This casts the mock function to handle Bun's extended fetch type.
 *
 * @param fn - Fetch mock implementation
 * @returns Properly typed fetch function
 */
export function mockFetch(fn: FetchMockFn): typeof fetch {
  return fn;
}

/**
 * Sets up an isolated test config directory with proper env var lifecycle.
 *
 * Registers beforeEach/afterEach hooks that create a unique config directory,
 * point SENTRY_CONFIG_DIR at it, and restore the original value on teardown.
 * This eliminates the fragile pattern of manually managing process.env in
 * each test file, which caused cross-file pollution when afterEach hooks
 * deleted the env var while other files were still loading.
 *
 * Must be called at module scope or inside a describe() block.
 *
 * @param prefix - Directory name prefix for the temp directory
 * @param options - Configuration options (e.g., isolateProjectRoot)
 * @returns Getter function for the current test's config directory path
 */
export function useTestConfigDir(
  prefix = "sentry-test-",
  options?: TestConfigDirOptions,
): () => string {
  let dir: string;
  let savedConfigDir: string | undefined;

  beforeEach(async () => {
    savedConfigDir = process.env[CONFIG_DIR_ENV_VAR];
    closeDatabase();
    // Fresh DB — drop module-scoped auth caches from the previous test.
    resetAuthTokenCache();
    resetAuthRowCache();
    resetHasStoredCredsCache();
    resetIdentityFingerprintCache();
    resetTipsCache();
    resetAccountSelection();
    dir = await createTestConfigDir(prefix, options);
    process.env[CONFIG_DIR_ENV_VAR] = dir;
  });

  afterEach(async () => {
    closeDatabase();
    resetAuthTokenCache();
    resetAuthRowCache();
    resetHasStoredCredsCache();
    resetIdentityFingerprintCache();
    resetTipsCache();
    resetAccountSelection();
    // Always restore the previous value — never delete.
    // Deleting process.env.SENTRY_CONFIG_DIR causes failures in test files
    // that load after this afterEach runs, because their module-level code
    // (or beforeEach hooks) may read the env var and get undefined.
    // Note: preload.ts always sets SENTRY_CONFIG_DIR, so savedConfigDir is
    // always defined in practice. The else branch is intentionally omitted
    // to avoid the "delete process.env" anti-pattern.
    if (savedConfigDir !== undefined) {
      process.env[CONFIG_DIR_ENV_VAR] = savedConfigDir;
    }
    await cleanupTestDir(dir);
  });

  return () => dir;
}

/**
 * Save/restore a set of `process.env` keys around each test in a `describe`
 * block. Saved values are restored verbatim in `afterEach`; missing keys are
 * deleted on restore. Each test starts with all listed keys cleared.
 *
 * Use for security/host-scoping tests where env vars influence the code path
 * being tested. Keeps the boilerplate `Object.fromEntries(KEYS.map(...))`
 * out of every test file.
 *
 * Must be called at module scope or inside a `describe()` block.
 */
export function useEnvSandbox(keys: readonly string[]): void {
  let saved: Record<string, string | undefined>;

  beforeEach(() => {
    saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
    for (const k of keys) {
      delete process.env[k];
    }
  });

  afterEach(() => {
    for (const k of keys) {
      const v = saved[k];
      if (v !== undefined) {
        process.env[k] = v;
      } else {
        delete process.env[k];
      }
    }
  });
}

/**
 * Reset the in-process host-scoping state (env-token snapshot, login trust
 * anchor, region-URL trust extension). Tests that mutate any of these
 * should call this in `beforeEach` and `afterEach` to avoid bleeding state
 * between cases.
 */
export async function resetHostScopingState(): Promise<void> {
  const [
    { resetEnvTokenHostForTesting },
    regions,
    { resetLoginTrustAnchorForTesting },
  ] = await Promise.all([
    import("../src/lib/env-token-host.js"),
    import("../src/lib/db/regions.js"),
    import("../src/lib/token-host.js"),
  ]);
  resetEnvTokenHostForTesting();
  regions.resetTrustedRegionUrlsForTesting();
  resetLoginTrustAnchorForTesting();
}

/**
 * Mint a `sntrys_<base64-payload>_<secret>` token shape for tests, matching
 * the server's `generate_token` format
 * (`getsentry/sentry/src/sentry/utils/security/orgauthtoken_token.py`).
 *
 * The secret tail is a fixed placeholder — its content is irrelevant to
 * parsing. Padding `=` is stripped to match the server's `b64encode().rstrip("=")`.
 */
export function mintSntrysToken(payload: Record<string, unknown>): string {
  const json = JSON.stringify(payload);
  const b64 = Buffer.from(json, "utf8").toString("base64").replace(/=+$/, "");
  return `sntrys_${b64}_test-secret-tail`;
}

const LOOPBACK_HOSTNAMES = new Set(["127.0.0.1", "localhost", "[::1]"]);

/**
 * Make loopback `/health` probes fail the way Node's fetch does when nothing
 * listens there, so Sentry Local's port probe sees a free port. Every other
 * fetch still reaches the preload mock, which rejects unmocked calls loudly.
 */
export function refuseLocalHealthProbes(): void {
  let saved: typeof fetch;
  beforeEach(() => {
    saved = globalThis.fetch;
    const fallback = saved;
    globalThis.fetch = async (input: FetchInput, init?: RequestInit) => {
      const url = new URL(extractFetchUrl(input));
      if (url.pathname === "/health" && LOOPBACK_HOSTNAMES.has(url.hostname)) {
        throw new TypeError("fetch failed", {
          cause: Object.assign(new Error(`connect ECONNREFUSED ${url.host}`), {
            code: "ECONNREFUSED",
          }),
        });
      }
      return await fallback(input, init);
    };
  });
  afterEach(() => {
    globalThis.fetch = saved;
  });
}

/**
 * Extract the URL string from a fetch input (`string | URL | Request`).
 * Used by tests that intercept `globalThis.fetch` and assert on the
 * destination URLs of captured calls.
 */
export function extractFetchUrl(input: FetchInput): string {
  if (typeof input === "string") {
    return input;
  }
  if (input instanceof URL) {
    return input.href;
  }
  return input.url;
}

// ---------------------------------------------------------------------------
// Route-based fetch mock
// ---------------------------------------------------------------------------

/** A single route handler for the fetch mock. */
export type FetchRoute = {
  /** URL pattern — string for `includes()` match, or RegExp */
  match: string | RegExp;
  /** HTTP method filter (default: any) */
  method?: string;
  /* oxlint-disable typescript/no-redundant-type-constituents -- documents the accepted shapes */
  /** Response body (JSON-serialized) or a handler function */
  response:
    | unknown
    | ((url: string, init?: RequestInit) => unknown | Promise<unknown>);
  /* oxlint-enable typescript/no-redundant-type-constituents */
  /** HTTP status code (default: 200) */
  status?: number;
  /** Response headers */
  headers?: Record<string, string>;
};

/** Recorded fetch call for assertions. */
export type FetchCall = {
  url: string;
  method: string;
  body?: string;
};

/**
 * Create a route-based fetch mock that replaces `globalThis.fetch`.
 *
 * Matches requests against a list of routes and returns configured responses.
 * Unmatched requests return 404 by default. All requests are recorded for
 * assertion.
 *
 * Usage:
 * ```typescript
 * const { calls, restore } = installFetchMock([
 *   { match: "/organizations/", response: [{ slug: "acme" }] },
 *   { match: "/projects/", response: sampleProject, status: 201 },
 * ]);
 * afterEach(restore);
 * ```
 *
 * @param routes - Route handlers (matched in order, first match wins)
 * @param fallback - Response for unmatched requests (default: 404)
 * @returns Object with `calls` array and `restore` function
 */
export function installFetchMock(
  routes: FetchRoute[],
  fallback?: { status?: number; body?: unknown },
): { calls: FetchCall[]; restore: () => void } {
  const calls: FetchCall[] = [];
  const originalFetch = globalThis.fetch;
  const fallbackStatus = fallback?.status ?? 404;
  const fallbackBody = fallback?.body ?? { detail: "Not found" };

  globalThis.fetch = async (
    input: FetchInput,
    init?: RequestInit,
    // test mock router requires branching for method/URL/body matching
  ): Promise<Response> => {
    const url = extractFetchUrl(input);
    const method = init?.method ?? "GET";
    const body =
      init?.body && typeof init.body === "string" ? init.body : undefined;

    calls.push(body === undefined ? { url, method } : { url, method, body });

    for (const route of routes) {
      // Method filter
      if (route.method && route.method.toUpperCase() !== method.toUpperCase()) {
        continue;
      }

      // URL match
      const matched =
        typeof route.match === "string"
          ? url.includes(route.match)
          : route.match.test(url);

      if (!matched) {
        continue;
      }

      const status = route.status ?? 200;
      const responseBody =
        typeof route.response === "function"
          ? // oxlint-disable-next-line no-await-in-loop -- the first matching route answers
            await route.response(url, init)
          : route.response;

      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        // oxlint-disable-next-line unicorn/no-useless-fallback-in-spread -- Retain the existing fallback while migrating lint tools.
        ...(route.headers ?? {}),
      };

      return new Response(
        responseBody !== undefined ? JSON.stringify(responseBody) : undefined,
        { status, headers },
      );
    }

    // Fallback for unmatched routes
    return new Response(JSON.stringify(fallbackBody), {
      status: fallbackStatus,
      headers: { "Content-Type": "application/json" },
    });
  };

  return {
    calls,
    restore: () => {
      globalThis.fetch = originalFetch;
    },
  };
}

/** Env vars `detectAgent()` reads besides the {@link ENV_VAR_AGENTS} table. */
const AGENT_ENV_VARS = [
  "AI_AGENT",
  "AGENT",
  "CLAUDECODE",
  "CLAUDE_CODE",
  "CURSOR_EXTENSION_HOST_ROLE",
];

/**
 * A copy of `process.env` without any variable that `detectAgent()` reads, so
 * code under test behaves as if a human ran it even inside an agent session.
 */
export function envWithoutAgent(): NodeJS.ProcessEnv {
  const agentKeys = new Set([...AGENT_ENV_VARS, ...ENV_VAR_AGENTS.keys()]);
  return Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !agentKeys.has(key)),
  );
}

let bypassesFilePermissions: boolean | undefined;

/**
 * Whether this process reads files that its mode bits deny, so a test that
 * chmods a file to provoke EACCES or EPERM cannot fail the way it expects:
 * root, a process with CAP_DAC_OVERRIDE (some sandboxes grant it to every
 * command), or Windows, which ignores these bits. For `test.skipIf`.
 */
export function canBypassFilePermissions(): boolean {
  if (bypassesFilePermissions === undefined) {
    const probe = join(TEST_TMP_DIR, `permission-probe-${process.pid}`);
    writeFileSync(probe, "");
    chmodSync(probe, 0o000);
    try {
      closeSync(openSync(probe, "r"));
      bypassesFilePermissions = true;
    } catch {
      bypassesFilePermissions = false;
    } finally {
      rmSync(probe, { force: true });
    }
  }
  return bypassesFilePermissions;
}

/**
 * Run git in a test repository and return its trimmed output. The run ignores
 * the environment's git setup: every inherited `GIT_*` variable (an exported
 * `GIT_AUTHOR_NAME` beats `-c user.name`), the system and global config, and
 * hooks, which can rewrite commit messages. Only `env` adds `GIT_*` variables.
 */
export function runGit(
  cwd: string,
  args: readonly string[],
  env: Record<string, string> = {},
): string {
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
  );
  return execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], {
    cwd,
    encoding: "utf8",
    env: {
      ...inherited,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      ...env,
    },
  }).trim();
}

/**
 * The error a command's positionals failed to parse with: arguments parse
 * before `func` runs, so it reaches the caller wrapped in Stricli's
 * ArgumentParseError. For `.catch()` on a command call.
 */
export function parseFailure(error: unknown): Error {
  expect(error).toBeInstanceOf(ArgumentParseError);
  return (error as ArgumentParseError).exception as Error;
}

/**
 * The context a test passes to a command: only the fields, and the parts of
 * them, that the command reads.
 */
export type TestCommandContext<CONTEXT extends CommandContext> = {
  readonly [K in keyof CONTEXT]?: Partial<CONTEXT[K]>;
};

/** A loaded command function as tests call it. */
export type TestCommandFunction<CONTEXT extends CommandContext> = (
  this: TestCommandContext<CONTEXT>,
  flags: BaseFlags,
  ...args: BaseArgs
) => Promise<void | Error>;

/**
 * Load the function behind a lazily loaded command. Stricli's loader
 * resolves to either the function or a module whose default export is the
 * function (`CommandModule`); this returns the function in both cases,
 * always as an async function.
 */
export async function loadCommand<CONTEXT extends CommandContext>(
  command: Command<CONTEXT>,
): Promise<TestCommandFunction<CONTEXT>> {
  const loaded = await command.loader();
  const func = typeof loaded === "function" ? loaded : loaded.default;
  return async function (this: TestCommandContext<CONTEXT>, flags, ...args) {
    // The command reads only the context fields each test supplies.
    return await func.call(this as CONTEXT, flags, ...args);
  };
}

/**
 * The element of `items` at `index`, failing the test when there is none.
 * A negative index counts back from the end, as with `Array.prototype.at`.
 */
export function at<T>(items: ArrayLike<T>, index: number): T {
  const position = index < 0 ? items.length + index : index;
  if (position < 0 || position >= items.length) {
    throw new Error(
      `Expected an element at index ${index}, but there are ${items.length}`,
    );
  }
  return items[position] as T;
}

/** `value`, failing the test when it is `null` or `undefined`. */
export function must<T>(value: T | null | undefined, what = "a value"): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${what}, but got ${String(value)}`);
  }
  return value;
}

/**
 * The error `promise` rejects with, failing the test when it resolves or
 * rejects with something other than an Error.
 */
export async function rejection(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof Error) {
      return error;
    }
    throw new Error(`Expected an Error rejection, but got ${String(error)}`);
  }
  throw new Error("Expected the promise to reject, but it resolved");
}

/** Keys of `T` whose properties are optional. */
type OptionalKeys<T> = {
  [K in keyof T]-?: object extends Pick<T, K> ? K : never;
}[keyof T];

/**
 * A copy of `value` without the optional `keys`, for fixtures that need a
 * field to be absent rather than set to a default.
 */
export function without<T extends object>(
  value: T,
  ...keys: OptionalKeys<T>[]
): T {
  const copy = { ...value };
  for (const key of keys) {
    delete copy[key];
  }
  return copy;
}

declare global {
  /** The real `fetch`, saved by test/preload.ts before it stubs the global. */
  var __originalFetch: typeof fetch | undefined;
}

/** The real `fetch` saved by test/preload.ts, for tests that need the network stack. */
export function originalFetch(): typeof fetch {
  const fetchImpl = globalThis.__originalFetch;
  if (fetchImpl === undefined) {
    throw new Error("test/preload.ts did not save the original fetch");
  }
  return fetchImpl;
}

/** The project summary embedded in an issue response. */
export type IssueProject = NonNullable<SentryIssue["project"]>;

/**
 * Build the project summary embedded in an issue response, for fixtures that
 * only care about the slug.
 */
export function issueProject(
  slug: string,
  overrides: Partial<IssueProject> = {},
): IssueProject {
  return { id: "1", name: slug, slug, platform: null, ...overrides };
}

/** Passthrough for `withProgress` that skips the spinner and runs `fn` directly. */
export const passthroughWithProgress: typeof withProgress = (_options, fn) =>
  fn(() => {
    // Progress messages are not rendered in tests.
  });
