/**
 * `sentry org list` across stored accounts, against a real test database
 * and a fetch mock that answers per server and per token.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { listCommand } from "../../../src/commands/org/list.js";
import {
  getActiveAccountId,
  getAuthToken,
  selectAccountForOrg,
  setActiveAccount,
  setAuthToken,
} from "../../../src/lib/db/auth.js";
import { resetAccountScopes } from "../../../src/lib/db/account-scope.js";
import { getDatabase } from "../../../src/lib/db/index.js";
import { getEnvTokenHost } from "../../../src/lib/env-token-host.js";
import { setUserInfo } from "../../../src/lib/db/user.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- vi.spyOn needs the module namespace
import * as apiClient from "../../../src/lib/api-client.js";
import {
  AuthError,
  ResolutionError,
  TimeoutError,
} from "../../../src/lib/errors.js";
import {
  mintSntrysToken,
  resetHostScopingState,
  useEnvSandbox,
  useTestConfigDir,
} from "../../helpers.js";
import type { Writer } from "../../../src/types/index.js";

type ListFunc = (
  this: unknown,
  flags: {
    limit: number;
    json: boolean;
    fresh: boolean;
    account?: string;
  },
  filter?: string,
) => Promise<void>;

useTestConfigDir("org-list-");
useEnvSandbox([
  "SENTRY_AUTH_TOKEN",
  "SENTRY_TOKEN",
  "SENTRY_FORCE_ENV_TOKEN",
  "SENTRY_HOST",
  "SENTRY_URL",
]);

const SAAS = "https://sentry.io";
const ACME = "https://sentry.acme.com";

type Org = { id: string; slug: string; name: string; regionUrl: string };

/** Orgs each token can see; a token missing here gets a 401. */
let orgsByToken: Record<string, Org[]>;
/** The `/users/me/` user of each token; a token missing here gets a 401. */
let usersByToken: Record<string, { id: string; email: string; name: string }>;
/** `<origin> <token>` for every org-list request, to check token routing. */
let requests: string[];
let originalFetch: typeof globalThis.fetch;

function org(slug: string, regionUrl = SAAS, id = slug): Org {
  return { id, slug, name: `${slug} name`, regionUrl };
}

beforeEach(async () => {
  // Each case boots afresh: the env token's server is snapshotted once.
  await resetHostScopingState();
  orgsByToken = {};
  usersByToken = {};
  requests = [];
  originalFetch = globalThis.fetch;
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    const token = req.headers.get("Authorization")?.replace(/^Bearer /, "");
    if (url.pathname === "/api/0/users/me/") {
      requests.push(`${url.origin} ${token} /users/me/`);
      const user = token ? usersByToken[token] : undefined;
      return user
        ? Response.json(user)
        : Response.json({ detail: "Invalid token" }, { status: 401 });
    }
    if (!url.pathname.startsWith("/api/0/organizations/")) {
      return Response.json({ detail: "Not found" }, { status: 404 });
    }
    requests.push(`${url.origin} ${token}`);
    const orgs = token ? orgsByToken[token] : undefined;
    if (!orgs) {
      return Response.json({ detail: "Invalid token" }, { status: 401 });
    }
    return Response.json(
      orgs.map((o) => ({
        id: o.id,
        slug: o.slug,
        name: o.name,
        links: { organizationUrl: o.regionUrl, regionUrl: o.regionUrl },
      })),
    );
  };
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

function addAccount(token: string, host: string, email: string): string {
  const id = setAuthToken(token, undefined, undefined, {
    host,
    newAccount: true,
  });
  setUserInfo({ userId: email, email });
  return id;
}

function createContext() {
  const chunks: string[] = [];
  return {
    context: {
      stdout: { write: vi.fn((s: string) => chunks.push(s)), isTTY: true },
      stderr: { write: vi.fn<Writer["write"]>(() => true) },
      cwd: "/tmp",
    },
    getOutput: () => chunks.join(""),
  };
}

async function runList(
  flags: { account?: string; limit?: number } = {},
  filter?: string,
): Promise<Record<string, unknown>[]> {
  const func = (await listCommand.loader()) as unknown as ListFunc;
  const { context, getOutput } = createContext();
  await func.call(
    context,
    {
      limit: flags.limit ?? 100,
      json: true,
      fresh: true,
      ...(flags.account ? { account: flags.account } : {}),
    },
    filter,
  );
  return JSON.parse(getOutput()) as Record<string, unknown>[];
}

async function runListHuman(filter?: string): Promise<string> {
  const func = (await listCommand.loader()) as unknown as ListFunc;
  const { context, getOutput } = createContext();
  await func.call(context, { limit: 100, json: false, fresh: true }, filter);
  return getOutput();
}

function slugsWithAccount(entries: Record<string, unknown>[]): string[][] {
  return entries.map((e) => [
    e["slug"] as string,
    (e["account"] as { email?: string } | undefined)?.email ?? "",
  ]);
}

describe("org list with one stored account", () => {
  test("lists that account's orgs without account info", async () => {
    addAccount("saas-token", SAAS, "jane@example.com");
    orgsByToken["saas-token"] = [org("alpha"), org("beta")];

    const entries = await runList();

    expect(entries.map((e) => e["slug"])).toEqual(["alpha", "beta"]);
    expect(entries.every((e) => e["account"] === undefined)).toBe(true);
    expect(requests).toEqual([`${SAAS} saas-token`]);
  });
});

describe("org list across stored accounts", () => {
  test("lists every account's orgs, each fetched with its own token on its own server", async () => {
    addAccount("acme-token", ACME, "jane@acme.com");
    addAccount("saas-token", SAAS, "jane@example.com");
    orgsByToken["saas-token"] = [org("alpha")];
    orgsByToken["acme-token"] = [org("acme-internal", ACME)];

    const entries = await runList();

    expect(slugsWithAccount(entries)).toEqual([
      ["alpha", "jane@example.com"],
      ["acme-internal", "jane@acme.com"],
    ]);
    expect(entries[1]?.["account"]).toEqual({
      name: "jane@acme.com:sentry.acme.com",
      id: expect.any(String),
      email: "jane@acme.com",
      server: "sentry.acme.com",
      host: ACME,
      label: "jane@acme.com on sentry.acme.com",
    });
    expect(requests.sort()).toEqual(
      [`${SAAS} saas-token`, `${ACME} acme-token`].sort(),
    );
  });

  test("caches each account's orgs, so later commands route to the right account", async () => {
    addAccount("acme-token", ACME, "jane@acme.com");
    addAccount("saas-token", SAAS, "jane@example.com");
    orgsByToken["saas-token"] = [org("alpha")];
    orgsByToken["acme-token"] = [org("acme-internal", ACME)];

    await runList();
    resetAccountScopes();
    selectAccountForOrg("acme-internal");

    expect(getAuthToken()).toBe("acme-token");
  });

  test("never changes the stored active account", async () => {
    addAccount("acme-token", ACME, "jane@acme.com");
    const saas = addAccount("saas-token", SAAS, "jane@example.com");
    orgsByToken["saas-token"] = [org("alpha")];
    orgsByToken["acme-token"] = [org("acme-internal", ACME)];

    await runList();

    expect(getActiveAccountId()).toBe(saas);
  });

  test("an org reachable from two accounts on the same server is listed once, under the active account", async () => {
    const work = addAccount("work-token", SAAS, "jane@work.com");
    addAccount("personal-token", SAAS, "jane@example.com");
    setActiveAccount(work);
    orgsByToken["work-token"] = [org("shared"), org("work-only")];
    orgsByToken["personal-token"] = [org("shared"), org("personal-only")];

    const entries = await runList();

    expect(slugsWithAccount(entries)).toEqual([
      ["shared", "jane@work.com"],
      ["work-only", "jane@work.com"],
      ["personal-only", "jane@example.com"],
    ]);
  });

  test("the same slug on different servers is listed for each", async () => {
    addAccount("acme-token", ACME, "jane@acme.com");
    addAccount("saas-token", SAAS, "jane@example.com");
    orgsByToken["saas-token"] = [org("acme")];
    orgsByToken["acme-token"] = [org("acme", ACME)];

    const entries = await runList();

    expect(slugsWithAccount(entries)).toEqual([
      ["acme", "jane@example.com"],
      ["acme", "jane@acme.com"],
    ]);
  });

  test("an account whose login is rejected is skipped; the others are still listed", async () => {
    addAccount("revoked-token", ACME, "jane@acme.com");
    addAccount("saas-token", SAAS, "jane@example.com");
    orgsByToken["saas-token"] = [org("alpha")];

    const entries = await runList();

    expect(slugsWithAccount(entries)).toEqual([["alpha", "jane@example.com"]]);
    // Only the rejected account's credentials are touched.
    expect(getAuthToken()).toBe("saas-token");
  });

  test("an account whose server times out is skipped; the others are still listed", async () => {
    addAccount("slow-token", ACME, "jane@acme.com");
    addAccount("saas-token", SAAS, "jane@example.com");
    orgsByToken["saas-token"] = [org("alpha")];
    const listOrgs = apiClient.listOrganizationsUncached;
    vi.spyOn(apiClient, "listOrganizationsUncached").mockImplementation(
      (...args) => {
        if (getAuthToken() === "slow-token") {
          throw new TimeoutError("Request timed out after 30s.");
        }
        return listOrgs(...args);
      },
    );

    const entries = await runList();

    expect(slugsWithAccount(entries)).toEqual([["alpha", "jane@example.com"]]);
  });

  test("fails when every account fails", async () => {
    addAccount("revoked-a", ACME, "jane@acme.com");
    addAccount("revoked-b", SAAS, "jane@example.com");

    await expect(runList()).rejects.toThrow();
  });

  test("an explicit server limits the list to accounts on it", async () => {
    addAccount("acme-token", ACME, "jane@acme.com");
    addAccount("saas-token", SAAS, "jane@example.com");
    orgsByToken["saas-token"] = [org("alpha")];
    orgsByToken["acme-token"] = [org("acme-internal", ACME)];
    process.env["SENTRY_URL"] = ACME;

    const entries = await runList();

    expect(entries.map((e) => e["slug"])).toEqual(["acme-internal"]);
    expect(requests).toEqual([`${ACME} acme-token`]);
  });

  test("skips accounts that are logged out", async () => {
    const acme = addAccount("acme-token", ACME, "jane@acme.com");
    addAccount("saas-token", SAAS, "jane@example.com");
    getDatabase()
      .query("UPDATE accounts SET token = NULL WHERE account_id = ?")
      .run(acme);
    orgsByToken["saas-token"] = [org("alpha")];

    const entries = await runList();

    expect(entries.map((e) => e["slug"])).toEqual(["alpha"]);
    expect(requests).toEqual([`${SAAS} saas-token`]);
  });

  test("lists the one usable account when the active login is logged out", async () => {
    addAccount("acme-token", ACME, "jane@acme.com");
    const saas = addAccount("saas-token", SAAS, "jane@example.com");
    getDatabase()
      .query("UPDATE accounts SET token = NULL WHERE account_id = ?")
      .run(saas);
    orgsByToken["acme-token"] = [org("acme-internal", ACME)];

    const entries = await runList();

    expect(entries.map((e) => e["slug"])).toEqual(["acme-internal"]);
    expect(requests).toEqual([`${ACME} acme-token`]);
    expect(getActiveAccountId()).toBe(saas);
  });

  test("--limit applies to the merged list", async () => {
    addAccount("acme-token", ACME, "jane@acme.com");
    addAccount("saas-token", SAAS, "jane@example.com");
    orgsByToken["saas-token"] = [org("alpha"), org("beta")];
    orgsByToken["acme-token"] = [org("acme-internal", ACME)];

    const entries = await runList({ limit: 2 });

    expect(entries.map((e) => e["slug"])).toEqual(["alpha", "beta"]);
  });

  test("human output adds an ACCOUNT column", async () => {
    addAccount("acme-token", ACME, "jane@acme.com");
    addAccount("saas-token", SAAS, "jane@example.com");
    orgsByToken["saas-token"] = [org("alpha")];
    orgsByToken["acme-token"] = [org("acme-internal", ACME)];

    const out = await runListHuman();

    expect(out).toContain("ACCOUNT");
    // The notation --account and `sentry auth login` accept.
    expect(out).toContain("jane@acme.com:sentry.acme.com");
    expect(out).toContain("jane@example.com:sentry.io");
    expect(out).not.toContain("REGION");
  });
});

describe("org list filter", () => {
  beforeEach(() => {
    addAccount("saas-token", SAAS, "jane@example.com");
    orgsByToken["saas-token"] = [
      { id: "1", slug: "acme-prod", name: "Acme Production", regionUrl: SAAS },
      { id: "2", slug: "acme-dev", name: "Acme Dev", regionUrl: SAAS },
      { id: "3", slug: "globex", name: "Globex Corp", regionUrl: SAAS },
    ];
  });

  async function slugsFor(
    filter: string,
    flags: { limit?: number } = {},
  ): Promise<string[]> {
    return (await runList(flags, filter)).map((e) => e["slug"] as string);
  }

  test("matches the slug or name, ignoring case", async () => {
    expect(await slugsFor("PROD")).toEqual(["acme-prod"]);
    expect(await slugsFor("corp")).toEqual(["globex"]);
  });

  test("uses the CLI's fuzzy matching, so small typos still match", async () => {
    expect(await slugsFor("globx")).toEqual(["globex"]);
    // The closest match leads; other near matches follow it.
    expect((await slugsFor("acme-prd"))[0]).toBe("acme-prod");
    expect(await slugsFor("initech")).toEqual([]);
  });

  test("lists the best matches first: exact, prefix, substring, then typos", async () => {
    orgsByToken["saas-token"] = [
      org("my-sentry"),
      org("sentry-eu"),
      org("sentri"),
      org("sentry"),
    ];

    expect(await slugsFor("sentry")).toEqual([
      "sentry",
      "sentry-eu",
      "my-sentry",
      "sentri",
    ]);
  });

  test("a glob must match the whole slug or name", async () => {
    expect(await slugsFor("acme-*")).toEqual(["acme-prod", "acme-dev"]);
    expect(await slugsFor("*corp")).toEqual(["globex"]);
    expect(await slugsFor("acme?")).toEqual([]);
  });

  test("--limit applies after filtering", async () => {
    expect(await slugsFor("acme", { limit: 1 })).toHaveLength(1);
    expect(await slugsFor("acme-dev", { limit: 1 })).toEqual(["acme-dev"]);
  });

  test("help that matches no organization fails, so the command shows its help", async () => {
    await expect(runList({}, "help")).rejects.toThrow("Nothing matches 'help'");

    orgsByToken["saas-token"]?.push(org("help-center"));
    expect(await slugsFor("help")).toEqual(["help-center"]);
  });

  test("no match says how many organizations were filtered out", async () => {
    const out = await runListHuman("initech");

    expect(out).toContain("No organizations found.");
    expect(out).toContain("None of your 3 organizations match 'initech'");
  });
});

describe("org list --account", () => {
  test("lists only that account's orgs, with its own token", async () => {
    addAccount("acme-token", ACME, "jane@acme.com");
    addAccount("saas-token", SAAS, "jane@example.com");
    orgsByToken["saas-token"] = [org("alpha")];
    orgsByToken["acme-token"] = [org("acme-internal", ACME)];

    const entries = await runList({ account: "jane@acme.com" });

    expect(entries.map((e) => e["slug"])).toEqual(["acme-internal"]);
    expect(entries[0]?.["account"]).toBeUndefined();
    expect(requests).toEqual([`${ACME} acme-token`]);
  });

  test("uses the account's own token even when an env token is forced", async () => {
    addAccount("acme-token", ACME, "jane@acme.com");
    addAccount("saas-token", SAAS, "jane@example.com");
    process.env["SENTRY_AUTH_TOKEN"] = "env-token";
    process.env["SENTRY_FORCE_ENV_TOKEN"] = "1";
    orgsByToken["acme-token"] = [org("acme-internal", ACME)];
    orgsByToken["env-token"] = [org("env-org")];

    const entries = await runList({ account: "jane@acme.com" });

    expect(entries.map((e) => e["slug"])).toEqual(["acme-internal"]);
    expect(requests).toEqual([`${ACME} acme-token`]);
  });

  test("<email>:<server> picks one of the same email's accounts", async () => {
    addAccount("acme-token", ACME, "jane@example.com");
    addAccount("saas-token", SAAS, "jane@example.com");
    orgsByToken["saas-token"] = [org("alpha")];
    orgsByToken["acme-token"] = [org("acme-internal", ACME)];

    await expect(runList({ account: "jane@example.com" })).rejects.toThrow(
      ResolutionError,
    );
    const entries = await runList({
      account: "jane@example.com:sentry.acme.com",
    });

    expect(entries.map((e) => e["slug"])).toEqual(["acme-internal"]);
    expect(requests).toEqual([`${ACME} acme-token`]);
  });

  test("an unknown account is an error", async () => {
    addAccount("saas-token", SAAS, "jane@example.com");

    await expect(runList({ account: "nobody@nowhere.dev" })).rejects.toThrow(
      ResolutionError,
    );
  });

  test("a logged-out account is an auth error naming how to log back in", async () => {
    const acme = addAccount("acme-token", ACME, "jane@acme.com");
    addAccount("saas-token", SAAS, "jane@example.com");
    getDatabase()
      .query("UPDATE accounts SET token = NULL WHERE account_id = ?")
      .run(acme);

    const error = await runList({ account: "jane@acme.com" }).catch(
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(AuthError);
    // `<email>:<server>` logs in to that account's server.
    expect((error as AuthError).message).toContain(
      "sentry auth login jane@acme.com:sentry.acme.com",
    );
    expect(requests).toEqual([]);
  });

  test("the log-in-again hint for an HTTP server keeps the scheme", async () => {
    const local = addAccount(
      "local-token",
      "http://localhost:8000",
      "jane@local.dev",
    );
    addAccount("saas-token", SAAS, "jane@example.com");
    getDatabase()
      .query("UPDATE accounts SET token = NULL WHERE account_id = ?")
      .run(local);

    const error = await runList({
      account: "jane@local.dev:http://localhost:8000",
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(AuthError);
    expect((error as AuthError).message).toContain(
      "sentry auth login jane@local.dev:http://localhost:8000",
    );
  });
});

describe("org list with an env token", () => {
  test("lists it as one more account, first, fetched only on its own server", async () => {
    process.env["SENTRY_AUTH_TOKEN"] = "env-token";
    addAccount("acme-token", ACME, "jane@acme.com");
    addAccount("saas-token", SAAS, "jane@example.com");
    orgsByToken["env-token"] = [org("ci-org")];
    orgsByToken["saas-token"] = [org("alpha")];
    orgsByToken["acme-token"] = [org("acme-internal", ACME)];
    usersByToken["env-token"] = {
      id: "7",
      email: "ci@example.com",
      name: "CI Bot",
    };

    const entries = await runList();

    expect(entries.map((e) => e["slug"])).toEqual([
      "ci-org",
      "alpha",
      "acme-internal",
    ]);
    expect(entries[0]?.["account"]).toEqual({
      name: "env:SENTRY_AUTH_TOKEN",
      id: "env:SENTRY_AUTH_TOKEN",
      email: "ci@example.com",
      server: "sentry.io",
      host: SAAS,
      label: "CI Bot <ci@example.com> via SENTRY_AUTH_TOKEN on sentry.io",
      envVar: "SENTRY_AUTH_TOKEN",
    });
    // Never sent to a stored account's server, nor stored tokens to SaaS
    // on its behalf.
    expect(requests.filter((r) => r.includes("env-token")).sort()).toEqual(
      [`${SAAS} env-token`, `${SAAS} env-token /users/me/`].sort(),
    );
    expect(requests).toContain(`${ACME} acme-token`);
  });

  test("an org it shares with a login is listed under it, and commands then use it", async () => {
    process.env["SENTRY_AUTH_TOKEN"] = "env-token";
    addAccount("saas-token", SAAS, "jane@example.com");
    orgsByToken["env-token"] = [org("shared")];
    orgsByToken["saas-token"] = [org("shared"), org("alpha")];

    const entries = await runList();
    resetAccountScopes();
    selectAccountForOrg("shared");

    expect(slugsWithAccount(entries)).toEqual([
      ["shared", ""],
      ["alpha", "jane@example.com"],
    ]);
    expect(entries[0]?.["account"]).toMatchObject({
      name: "env:SENTRY_AUTH_TOKEN",
    });
    expect(getAuthToken()).toBe("env-token");
  });

  test("is labeled by its variable when the server doesn't say whose it is", async () => {
    process.env["SENTRY_TOKEN"] = "env-token";
    addAccount("saas-token", SAAS, "jane@example.com");
    orgsByToken["env-token"] = [org("ci-org")];
    orgsByToken["saas-token"] = [org("alpha")];

    const out = await runListHuman();

    expect(out).toContain("env:SENTRY_TOKEN");
  });

  test("uses its org auth token's server", async () => {
    const token = mintSntrysToken({ iat: 1, url: ACME, org: "ci-org" });
    process.env["SENTRY_AUTH_TOKEN"] = token;
    process.env["SENTRY_URL"] = ACME;
    addAccount("acme-token", ACME, "jane@acme.com");
    orgsByToken[token] = [org("ci-org", ACME)];
    orgsByToken["acme-token"] = [org("acme-internal", ACME)];

    const entries = await runList();

    expect(entries.map((e) => e["slug"])).toEqual(["ci-org", "acme-internal"]);
    expect(requests).toContain(`${ACME} ${token}`);
    expect(requests.some((r) => r.startsWith(`${SAAS} `))).toBe(false);
  });

  test("leaves out a token on a self-hosted server only the env names", async () => {
    process.env["SENTRY_AUTH_TOKEN"] = "env-token";
    process.env["SENTRY_URL"] = ACME;
    addAccount("acme-token", ACME, "jane@acme.com");
    orgsByToken["env-token"] = [org("ci-org", ACME)];
    orgsByToken["acme-token"] = [org("acme-internal", ACME)];

    const entries = await runList();

    expect(entries.map((e) => e["slug"])).toEqual(["acme-internal"]);
    expect(requests.some((r) => r.includes("env-token"))).toBe(false);
  });

  test("an explicit server set after boot on another server leaves it out", async () => {
    process.env["SENTRY_AUTH_TOKEN"] = "env-token";
    getEnvTokenHost();
    addAccount("acme-token", ACME, "jane@acme.com");
    addAccount("saas-token", SAAS, "jane@example.com");
    process.env["SENTRY_URL"] = ACME;
    orgsByToken["env-token"] = [org("ci-org")];
    orgsByToken["acme-token"] = [org("acme-internal", ACME)];

    const entries = await runList();

    expect(entries.map((e) => e["slug"])).toEqual(["acme-internal"]);
    expect(requests.some((r) => r.includes("env-token"))).toBe(false);
  });

  test("alone, keeps the single-account output", async () => {
    process.env["SENTRY_AUTH_TOKEN"] = "env-token";
    orgsByToken["env-token"] = [org("ci-org")];

    const entries = await runList();

    expect(entries.map((e) => e["slug"])).toEqual(["ci-org"]);
    expect(entries[0]?.["account"]).toBeUndefined();
  });

  test("forced, it is the only account listed", async () => {
    process.env["SENTRY_AUTH_TOKEN"] = "env-token";
    process.env["SENTRY_FORCE_ENV_TOKEN"] = "1";
    addAccount("saas-token", SAAS, "jane@example.com");
    orgsByToken["env-token"] = [org("ci-org")];
    orgsByToken["saas-token"] = [org("alpha")];

    const entries = await runList();

    expect(entries.map((e) => e["slug"])).toEqual(["ci-org"]);
    expect(requests).toEqual([`${SAAS} env-token`]);
  });

  test("--account env:SENTRY_AUTH_TOKEN lists only its orgs", async () => {
    process.env["SENTRY_AUTH_TOKEN"] = "env-token";
    addAccount("saas-token", SAAS, "jane@example.com");
    orgsByToken["env-token"] = [org("ci-org")];
    orgsByToken["saas-token"] = [org("alpha")];

    const entries = await runList({ account: "env:SENTRY_AUTH_TOKEN" });

    expect(entries.map((e) => e["slug"])).toEqual(["ci-org"]);
    expect(requests.some((r) => r.includes("saas-token"))).toBe(false);
  });

  test("is not an account when it came from .sentryclirc after boot", async () => {
    getEnvTokenHost();
    process.env["SENTRY_AUTH_TOKEN"] = "rc-token";
    addAccount("acme-token", ACME, "jane@acme.com");
    addAccount("saas-token", SAAS, "jane@example.com");
    orgsByToken["rc-token"] = [org("rc-org")];
    orgsByToken["saas-token"] = [org("alpha")];
    orgsByToken["acme-token"] = [org("acme-internal", ACME)];

    const entries = await runList();

    expect(entries.map((e) => e["slug"])).toEqual(["alpha", "acme-internal"]);
    expect(requests.some((r) => r.includes("rc-token"))).toBe(false);
  });
});
