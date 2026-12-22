/** Which processes of a killed run are stopped, and which are left alone. */

import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { afterEach, describe, expect, test } from "vitest";
import {
  describeLeftovers,
  isAlive,
  leftoversOf,
  readStartId,
  type ReportedProcess,
  stopLeftovers,
} from "../../../src/commands/local/leftover-apps.js";
import { createLocalSessionStore } from "../../../src/commands/local/session-store.js";
import { must } from "../../helpers.js";

// Windows has no start ID; the e2e tests cover how it finds the apps.
describe.skipIf(process.platform === "win32")("apps of a killed run", () => {
  const children: ChildProcess[] = [];
  afterEach(() => {
    for (const child of children.splice(0)) child.kill("SIGKILL");
  });

  /** Start an app in its own group, as a background run does. */
  async function startApp(): Promise<{
    app: ReportedProcess & { pid: number };
    exited: Promise<unknown>;
  }> {
    const child = spawn("sleep", ["60"], { detached: true, stdio: "ignore" });
    children.push(child);
    await once(child, "spawn");
    const pid = must(child.pid);
    return {
      app: {
        name: "api",
        command: "sleep 60",
        state: "running",
        restarts: 0,
        pid,
        startedAt: Date.now(),
        startId: readStartId(pid),
        runPid: await deadPid(),
      },
      exited: once(child, "exit"),
    };
  }

  async function deadPid(): Promise<number> {
    const child = spawn("true");
    await once(child, "close");
    return must(child.pid);
  }

  test("stops the app that the run started", async () => {
    const { app, exited } = await startApp();
    expect(await stopLeftovers([app], Date.now())).toEqual([]);
    await exited;
    expect(isAlive(app.pid)).toBe(false);
  });

  test("leaves another process that has the app's PID now", async () => {
    const { app } = await startApp();
    const reported = { ...app, startId: "an earlier start" };
    expect(await stopLeftovers([reported], Date.now())).toEqual([]);
    expect(isAlive(app.pid)).toBe(true);
  });

  test("leaves and lists an app whose start is unknown until it is gone", async () => {
    const { app, exited } = await startApp();
    const store = createLocalSessionStore();
    const { session, leaseId } = store.acquire({ label: "app", cwd: "/app" });
    store.setProcesses(session.id, leaseId, [{ ...app, startId: undefined }]);

    await store.cleanUpKilledRuns("app");
    expect(isAlive(app.pid)).toBe(true);
    const leftovers = leftoversOf(store.listProcesses("app"));
    expect(describeLeftovers(leftovers)).toContain(
      `api (PID ${app.pid}). The run that started it was killed`,
    );
    store.close("app");
    expect(store.listProcesses("app")).toHaveLength(1);

    process.kill(-app.pid, "SIGKILL");
    await exited;
    await store.cleanUpKilledRuns("app");
    expect(store.listProcesses("app")).toEqual([]);
  });

  test("closes the session of a killed run, and leaves one whose run is there", async () => {
    const { app } = await startApp();
    const store = createLocalSessionStore();
    for (const runPid of [must(app.runPid), process.pid]) {
      const label = `run-${runPid}`;
      const { session, leaseId } = store.acquire({ label, cwd: "/app" });
      const startId = runPid === process.pid ? app.startId : "other";
      store.setProcesses(session.id, leaseId, [{ ...app, runPid, startId }]);
      // oxlint-disable-next-line no-await-in-loop -- one session at a time
      await store.cleanUpKilledRuns(label);
    }
    expect(store.resolve(`run-${app.runPid}`).state).toBe("retained");
    expect(store.resolve(`run-${process.pid}`).state).toBe("open");
    expect(isAlive(app.pid)).toBe(true);
  });
});
