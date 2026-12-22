/**
 * Local session arguments complete from the snapshot the running daemon
 * keeps in the config directory, since `__complete` cannot ask the daemon.
 */

import { spawnSync } from "node:child_process";
import { describe, expect, test } from "vitest";
import { writeLocalSessionSnapshot } from "../../src/commands/local/session-snapshot.js";
import type { LocalSession } from "../../src/commands/local/session-store.js";
import { getCompletions } from "../../src/lib/complete.js";
import { useTestConfigDir } from "../helpers.js";

useTestConfigDir("test-complete-local-session-");

const WEB = "0190a6e1-0000-7000-8000-00000000000a";
const API = "0190a6e1-0000-7000-8000-00000000000b";
const API_RETRY = "0190a6e1-0000-7000-8000-00000000000c";
const SPACED = "0190a6e1-0000-7000-8000-00000000000d";

function session(
  id: string,
  label: string,
  state: LocalSession["state"] = "open",
): LocalSession {
  return {
    id,
    label,
    state,
    cwd: "/work",
    createdAt: 1000,
    lastActivityAt: 1000,
    maxEnvelopes: 100,
    ...(state === "retained" && { expiresAt: Date.now() + 60_000 }),
  };
}

function writeSessions(pid = process.pid) {
  writeLocalSessionSnapshot(pid, [
    session(WEB, "web"),
    session(API, "api"),
    session(API_RETRY, "api", "retained"),
    session(SPACED, "my app"),
  ]);
}

describe("getCompletions: Local sessions", () => {
  test("session IDs by label and state, then labels only one session has", async () => {
    writeSessions();
    expect(await getCompletions(["local", "session", "view"], "")).toEqual([
      { value: WEB, description: "web (open)" },
      { value: API, description: "api (open)" },
      { value: API_RETRY, description: "api (retained)" },
      { value: SPACED, description: "my app (open)" },
      { value: "web", description: `open session ${WEB}` },
    ]);
    expect(
      (await getCompletions(["local", "event", "list"], "w")).map(
        (c) => c.value,
      ),
    ).toEqual(["web"]);
    expect(
      (await getCompletions(["local", "session", "close"], WEB)).map(
        (c) => c.value,
      ),
    ).toEqual([WEB]);
  });

  test("the telemetry ID after the session completes nothing", async () => {
    writeSessions();
    expect(
      (await getCompletions(["local", "envelope", "view"], "")).length,
    ).toBeGreaterThan(0);
    expect(
      await getCompletions(["local", "envelope", "view", WEB], ""),
    ).toEqual([]);
    expect(await getCompletions(["local", "event", "view", "web"], "")).toEqual(
      [],
    );
  });

  test("@local/ and its sessions as an org/project target", async () => {
    writeSessions();
    const values = async (partial: string, command = ["trace", "list"]) =>
      (await getCompletions(command, partial)).map((c) => c.value);
    expect(await values("@")).toEqual(["@local/"]);
    expect(await values("@local/w")).toEqual(["@local/web"]);
    expect(await values("@local/")).toContain(`@local/${API}`);
    expect(await values("@latest")).toEqual([]);
    expect(await values("local/")).toEqual([]);

    expect(await values("@local/w", ["trace", "view"])).toEqual(["@local/web"]);
    expect(await values("@local/w", ["log", "tail"])).toEqual(["@local/web"]);
    // `event view` takes issue selectors too.
    expect(await values("@l", ["event", "view"])).toEqual([
      "@latest",
      "@local/",
    ]);
    expect(await values("@local/w", ["event", "view"])).toEqual(["@local/web"]);
    const selectors = ["@local/@latest", "@local/@most_frequent"];
    expect(await values("@local/@", ["event", "view"])).toEqual(selectors);
    // A session is a target of `issue list`, but no issue to view.
    expect(await values("@local/", ["issue", "view"])).toEqual(selectors);
    expect(await values("@local/w", ["issue", "view"])).toEqual([]);
    expect(await values("@local/w", ["issue", "list"])).toEqual(["@local/web"]);
    expect(await values("@local/w", ["explore"])).toEqual(["@local/web"]);
    // The daemon doesn't serve what these read.
    expect(await values("@local/", ["issue", "resolve"])).toEqual([]);
    expect(await values("@", ["project", "view"])).toEqual([]);
    expect(await values("@local/w", ["replay", "list"])).toEqual([]);
  });

  test("a session that @local/ can only read by its ID, by its ID", async () => {
    writeLocalSessionSnapshot(process.pid, [session(WEB, "what?")]);
    const completions = await getCompletions(["trace", "list"], "@local/");
    expect(completions.map((c) => c.value)).toEqual([`@local/${WEB}`]);
  });

  test("nothing without a running daemon", async () => {
    expect(await getCompletions(["local", "session", "view"], "")).toEqual([]);
    const { pid } = spawnSync(process.execPath, ["-e", ""]);
    writeSessions(pid);
    expect(await getCompletions(["local", "session", "view"], "")).toEqual([]);
  });
});
