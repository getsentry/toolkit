import { readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  clearAuth,
  getAuthConfig,
  getCredentialContext,
  refreshToken,
  setAuthToken,
} from "../../../src/lib/db/auth.js";
import {
  authRefreshLockPath,
  STALE_LOCK_MS,
} from "../../../src/lib/db/auth-refresh-lock.js";
import { hashIdentity } from "../../../src/lib/db/identity-hash.js";
import { getDatabase } from "../../../src/lib/db/index.js";
import { ConfigError } from "../../../src/lib/errors.js";
import { useEnvSandbox, useTestConfigDir, must } from "../../helpers.js";

useTestConfigDir("auth-refresh-cas-");
useEnvSandbox([
  "SENTRY_CLIENT_ID",
  "SENTRY_AUTH_TOKEN",
  "SENTRY_TOKEN",
  "SENTRY_FORCE_ENV_TOKEN",
]);
const originalFetch = globalThis.fetch;

function deferred<T>() {
  const state: { resolve?: (value: T) => void } = {};
  const promise = new Promise<T>((resolve) => {
    state.resolve = resolve;
  });
  return { promise, resolve: (value: T) => state.resolve?.(value) };
}

beforeEach(async () => {
  process.env["SENTRY_CLIENT_ID"] = "test-client-id";
  delete process.env["SENTRY_AUTH_TOKEN"];
  delete process.env["SENTRY_TOKEN"];
  delete process.env["SENTRY_FORCE_ENV_TOKEN"];
  await clearAuth();
});
afterEach(async () => {
  globalThis.fetch = originalFetch;
  await clearAuth();
});

function startPausedRefresh(response: ReturnType<typeof deferred<Response>>) {
  const started = deferred<URL>();
  globalThis.fetch = async (input) => {
    started.resolve(new URL(new Request(input).url));
    return await response.promise;
  };
  setAuthToken("old-access", 3600, "old-refresh", {
    host: "https://old.example.com",
  });
  return { pending: refreshToken({ force: true }), started: started.promise };
}

describe("OAuth refresh compare-and-swap", () => {
  test("refresh-token rotation keeps a pinned request in its session without accepting a new login", async () => {
    setAuthToken("first-access", 3600, "first-refresh", {
      host: "https://control.example.com",
    });
    const pinned = must(getCredentialContext(), "the credential context");
    const requests = { count: 0 };
    globalThis.fetch = async () => {
      requests.count += 1;
      return Response.json({
        access_token: `rotated-access-${requests.count}`,
        refresh_token: `rotated-refresh-${requests.count}`,
        expires_in: 3600,
        token_type: "bearer",
      });
    };

    await refreshToken({ force: true, expectedCredential: pinned });
    // The pinned credential is already rotated: refreshing it again would
    // revoke the access token that replaced it.
    await expect(
      refreshToken({ force: true, expectedCredential: pinned }),
    ).resolves.toMatchObject({
      token: "rotated-access-1",
      refreshed: true,
    });
    expect(requests.count).toBe(1);

    setAuthToken("other-access", 3600, "other-refresh", {
      host: "https://control.example.com",
    });
    await expect(
      refreshToken({ force: true, expectedCredential: pinned }),
    ).rejects.toThrow("Active credentials changed");
    expect(requests.count).toBe(1);
  });

  test("a late successful refresh never overwrites a newer login", async () => {
    const response = deferred<Response>();
    const { pending, started } = startPausedRefresh(response);
    expect((await started).origin).toBe("https://old.example.com");
    // A newer login replaces the same server's account in place (a login
    // to another server would add its own account instead).
    setAuthToken("new-access", 3600, "new-refresh", {
      host: "https://old.example.com",
    });
    response.resolve(
      Response.json({
        access_token: "late-access",
        refresh_token: "late-refresh",
        expires_in: 3600,
        token_type: "bearer",
      }),
    );
    await expect(pending).rejects.toThrow("Active credentials changed");
    expect(getAuthConfig()).toMatchObject({
      token: "new-access",
      refreshToken: "new-refresh",
    });
    expect(getCredentialContext()?.host).toBe("https://old.example.com");
  });

  test("a late invalid_grant never clears a newer login", async () => {
    const response = deferred<Response>();
    const { pending, started } = startPausedRefresh(response);
    await started;
    // A newer login replaces the same server's account in place (a login
    // to another server would add its own account instead).
    setAuthToken("new-access", 3600, "new-refresh", {
      host: "https://old.example.com",
    });
    response.resolve(
      Response.json(
        { error: "invalid_grant", error_description: "Refresh rejected" },
        { status: 400 },
      ),
    );
    await expect(pending).rejects.toThrow("refresh credential was rejected");
    expect(getAuthConfig()).toMatchObject({
      token: "new-access",
      refreshToken: "new-refresh",
    });
    expect(getCredentialContext()?.host).toBe("https://old.example.com");
  });

  test("an unexpected refresh failure retains the stored credential", async () => {
    setAuthToken("current-access", 3600, "current-refresh", {
      host: "https://control.example.com",
    });
    globalThis.fetch = async (input, init) => {
      expect(new Request(input).url).toBe(
        "https://control.example.com/oauth/token/",
      );
      expect(init?.redirect).toBe("error");
      return new Response("temporary server failure", { status: 503 });
    };

    await expect(refreshToken({ force: true })).rejects.toThrow(
      "Token refresh failed",
    );
    expect(getAuthConfig()).toMatchObject({
      token: "current-access",
      refreshToken: "current-refresh",
    });
  });

  test("an invalid explicit credential host never falls back to SaaS", () => {
    setAuthToken("current-access", undefined, undefined, {
      host: "https://control.example.com",
    });
    expect(() =>
      setAuthToken("replacement-access", undefined, undefined, {
        host: "https://user:password@evil.example.net",
      }),
    ).toThrow(ConfigError);
    expect(getAuthConfig()?.token).toBe("current-access");
    expect(getCredentialContext()?.host).toBe("https://control.example.com");
  });
});

function activeLockPath(): string {
  const row = getDatabase()
    .query("SELECT account_id FROM accounts WHERE is_active = 1")
    .get() as { account_id: string };
  return authRefreshLockPath(row.account_id);
}

describe("OAuth refresh across processes", () => {
  const host = "https://control.example.com";
  const requests = { count: 0 };

  /** Store tokens as another process's refresh would, behind this process' caches. */
  function rotateInOtherProcess(previousRefresh: string): void {
    getDatabase()
      .query(
        "UPDATE accounts SET token = 'other-access', refresh_token = 'other-refresh', previous_refresh_identity = ?, expires_at = ?, issued_at = ?, updated_at = ? WHERE is_active = 1",
      )
      .run(
        hashIdentity("oauth", previousRefresh),
        Date.now() + 3_600_000,
        Date.now(),
        Date.now(),
      );
  }

  beforeEach(() => {
    requests.count = 0;
    globalThis.fetch = async () => {
      requests.count += 1;
      return Response.json({
        access_token: "own-access",
        refresh_token: "own-refresh",
        expires_in: 3600,
        token_type: "bearer",
      });
    };
    setAuthToken("first-access", 3600, "first-refresh", { host });
  });

  test("a refresh records the refresh token it rotated", async () => {
    await refreshToken({ force: true });
    expect(
      getDatabase()
        .query("SELECT previous_refresh_identity FROM accounts")
        .get(),
    ).toEqual({
      previous_refresh_identity: hashIdentity("oauth", "first-refresh"),
    });
  });

  test("uses another process's rotation instead of sending the rotated refresh token", async () => {
    const pinned = must(getCredentialContext(), "the credential context");
    rotateInOtherProcess("first-refresh");

    await expect(
      refreshToken({ force: true, expectedCredential: pinned }),
    ).resolves.toMatchObject({ token: "other-access", refreshed: true });
    await expect(
      refreshToken({ expectedCredential: pinned }),
    ).resolves.toMatchObject({ token: "other-access" });
    expect(requests.count).toBe(0);
  });

  test("a new login in another process is not taken for a rotation", async () => {
    const pinned = must(getCredentialContext(), "the credential context");
    getDatabase()
      .query(
        "UPDATE accounts SET token = 'login-access', refresh_token = 'login-refresh', updated_at = ? WHERE is_active = 1",
      )
      .run(Date.now());

    await expect(
      refreshToken({ force: true, expectedCredential: pinned }),
    ).rejects.toThrow(ConfigError);
    expect(requests.count).toBe(0);
  });

  test("another account's refresh lock does not hold up this one", async () => {
    const otherLock = authRefreshLockPath("other-account");
    writeFileSync(otherLock, `${process.pid}:other`);

    await expect(refreshToken({ force: true })).resolves.toMatchObject({
      token: "own-access",
    });
    expect(requests.count).toBe(1);
    expect(readFileSync(otherLock, "utf-8")).toBe(`${process.pid}:other`);
  });

  test("waits for the holder's tokens instead of taking the lock", async () => {
    const pinned = must(getCredentialContext(), "the credential context");
    const lockPath = activeLockPath();
    writeFileSync(lockPath, `${process.pid}:other`);

    const pending = refreshToken({ force: true, expectedCredential: pinned });
    await new Promise((resolve) => setTimeout(resolve, 200));
    rotateInOtherProcess("first-refresh");

    await expect(pending).resolves.toMatchObject({
      token: "other-access",
      refreshed: true,
    });
    expect(requests.count).toBe(0);
    expect(readFileSync(lockPath, "utf-8")).toBe(`${process.pid}:other`);
  });

  test("takes over a lock left by a crashed process", async () => {
    const lockPath = activeLockPath();
    writeFileSync(lockPath, String(process.ppid));
    const past = (Date.now() - STALE_LOCK_MS - 1000) / 1000;
    utimesSync(lockPath, past, past);

    await expect(refreshToken({ force: true })).resolves.toMatchObject({
      token: "own-access",
    });
    expect(requests.count).toBe(1);
  });

  /** Hold the refresh lock until the returned release runs. */
  function holdRefresh(): { done: Promise<unknown>; release: () => void } {
    const response = deferred<Response>();
    const started = deferred<undefined>();
    globalThis.fetch = async () => {
      requests.count += 1;
      started.resolve(undefined);
      return await response.promise;
    };
    const done = refreshToken({ force: true });
    return {
      done: started.promise.then(() => done),
      release: () =>
        response.resolve(
          Response.json({
            access_token: "own-access",
            refresh_token: "own-refresh",
            expires_in: 3600,
            token_type: "bearer",
          }),
        ),
    };
  }

  test("a slow refresh keeps its lock fresh", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const lockPath = activeLockPath();
      const { done, release } = holdRefresh();
      await vi.waitUntil(() => requests.count === 1);
      const past = (Date.now() - STALE_LOCK_MS - 1000) / 1000;
      utimesSync(lockPath, past, past);

      vi.advanceTimersByTime(STALE_LOCK_MS);

      expect(Date.now() - statSync(lockPath).mtimeMs).toBeLessThan(
        STALE_LOCK_MS,
      );
      release();
      await done;
    } finally {
      vi.useRealTimers();
    }
  });

  test("leaves a lock that another process took over", async () => {
    const lockPath = activeLockPath();
    const { done, release } = holdRefresh();
    await vi.waitUntil(() => requests.count === 1);
    writeFileSync(lockPath, `${process.ppid}:other`);

    release();
    await done;

    expect(readFileSync(lockPath, "utf-8")).toBe(`${process.ppid}:other`);
  });
});
