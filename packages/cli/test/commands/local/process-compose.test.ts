/** Reading a process-compose file as the named processes of a run. */

import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  findProcessCompose,
  formatProcessCompose,
  hasProcessCompose,
  readProcessCompose,
  writeProcessCompose,
} from "../../../src/commands/local/process-compose.js";
import { ValidationError } from "../../../src/lib/errors.js";

describe("readProcessCompose", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "process-compose-"));
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  /** Read `yaml` as the project's file, with only `env` set. */
  async function read(yaml: string, env: Record<string, string> = {}) {
    await writeFile(join(dir, "process-compose.yaml"), yaml);
    const file = await readProcessCompose(dir, env);
    if (!file) {
      throw new Error("no file was found");
    }
    return file;
  }

  /** The process env of the only process in `yaml`. */
  const envOf = async (yaml: string, env?: Record<string, string>) =>
    (await read(yaml, env)).processes[0]?.env;

  test("reads each process with its directory and env", async () => {
    await mkdir(join(dir, "web"));
    const { processes, warnings } = await read(`
version: "0.5"
environment: ["SHARED=yes", "PORT=1"]
processes:
  web:
    command: |
      npm run dev
    working_dir: web
    environment: ["PORT=3000", "QUERY=a=b"]
  api:
    command: python app.py
`);
    const shell = process.platform === "win32" ? undefined : "bash";
    expect(processes).toEqual([
      {
        name: "web",
        command: "npm run dev",
        cwd: join(dir, "web"),
        env: {
          PC_PROC_NAME: "web",
          PC_REPLICA_NUM: "0",
          SHARED: "yes",
          PORT: "3000",
          QUERY: "a=b",
        },
        shell,
        endsRun: "never",
        dependsOn: [],
        successExitCodes: [],
      },
      {
        name: "api",
        command: "python app.py",
        cwd: dir,
        env: {
          PC_PROC_NAME: "api",
          PC_REPLICA_NUM: "0",
          SHARED: "yes",
          PORT: "1",
        },
        shell,
        endsRun: "never",
        dependsOn: [],
        successExitCodes: [],
      },
    ]);
    expect(warnings).toEqual([]);
  });

  test("prefers process-compose.yml, and leaves Docker's names alone", async () => {
    await writeFile(join(dir, "compose.yaml"), "services: {}\n");
    expect(findProcessCompose(dir, {})).toBeUndefined();
    await writeFile(join(dir, "process-compose.yaml"), "");
    await writeFile(join(dir, "process-compose.yml"), "");
    expect(findProcessCompose(dir, {})).toBe("process-compose.yml");
  });

  test("finds nothing inside a process that a file started", async () => {
    await writeFile(join(dir, "process-compose.yaml"), "");
    expect(findProcessCompose(dir, { PC_PROC_NAME: "api" })).toBeUndefined();
  });

  test("resolves merge keys", async () => {
    const env = await envOf(`
x-base: &base
  environment: ["A=1"]
processes:
  api: { <<: *base, command: x }
`);
    expect(env).toMatchObject({ A: "1" });
  });

  describe("variables", () => {
    test.each([
      ["${NAME}", "set"],
      ["${NAME:-other}", "set"],
      ["${MISSING:-other}", "other"],
      ["${EMPTY:-other}", "other"],
      ["${EMPTY-other}", ""],
      ["${MISSING}", ""],
      ["$$NAME", "$NAME"],
      ["$NAME", "$NAME"],
      ["$${NAME}", "${NAME}"],
    ])("reads %s as %s", async (value, expected) => {
      const env = await envOf(
        `processes: {api: {command: x, environment: ["V=${value}"]}}`,
        { NAME: "set", EMPTY: "" },
      );
      expect(env?.["V"]).toBe(expected);
    });

    test("keeps every form with disable_env_expansion", async () => {
      const { processes } = await read(
        "disable_env_expansion: true\nprocesses:\n  api:\n    command: echo ${A} ${B%.*} $$\n",
        { A: "1" },
      );
      expect(processes[0]?.command).toBe("echo ${A} ${B%.*} $$");
    });
  });

  describe(".env", () => {
    const api = "processes:\n  api:\n    command: x\n";

    test("goes to each process, under the CLI's env and the file's", async () => {
      await writeFile(join(dir, ".env"), 'A=1\nB=1\nC="1"\n');
      expect(
        await envOf(`${api}    environment: ["C=3"]\n`, { B: "2" }),
      ).toEqual({ PC_PROC_NAME: "api", PC_REPLICA_NUM: "0", A: "1", C: "3" });
    });

    test("fills in the file ahead of the CLI's env", async () => {
      await writeFile(join(dir, ".env"), "PORT=1\n");
      const { processes } = await read(
        "processes: {api: {command: 'serve ${PORT}'}}",
        { PORT: "2" },
      );
      expect(processes[0]?.command).toBe("serve 1");
    });

    test("stays out of a process with is_dotenv_disabled", async () => {
      await writeFile(join(dir, ".env"), "A=1\n");
      expect(await envOf(`${api}    is_dotenv_disabled: true\n`)).toEqual({
        PC_PROC_NAME: "api",
        PC_REPLICA_NUM: "0",
      });
    });

    test("warns about a value that refers to another variable", async () => {
      await writeFile(join(dir, ".env"), "HOST=a\nURL=http://${HOST}/\n");
      expect((await read(api)).warnings).toEqual([
        expect.stringContaining("URL in "),
      ]);
    });

    test("reads env_file from the process's directory", async () => {
      await mkdir(join(dir, "api"));
      await writeFile(join(dir, "api", "local.env"), "A=1\nB=1\n");
      expect(
        await envOf(
          `${api}    working_dir: api\n    env_file: local.env\n    environment: ["B=2"]\n`,
        ),
      ).toMatchObject({ A: "1", B: "2" });
    });
  });

  test.each([
    ["{restart: exit_on_failure}", "failure"],
    ["{exit_on_end: true}", "always"],
    ['{restart: "no"}', "never"],
  ])("takes availability %s", async (availability, endsRun) => {
    const { processes, warnings } = await read(
      `processes: {api: {command: x, availability: ${availability}}}`,
    );
    expect(processes[0]?.endsRun).toBe(endsRun);
    expect(warnings).toEqual([]);
  });

  test("reads depends_on, in the file's order", async () => {
    const { processes, warnings } = await read(`
processes:
  web:
    command: x
    working_dir: made-by-setup
    depends_on:
      setup: {condition: process_completed_successfully}
      api: {condition: process_healthy}
      db:
  api: {command: x, readiness_probe: {exec: {command: check}}}
  setup: {command: x, success_exit_codes: [2, 3]}
  db: {command: x}
`);
    expect(warnings).toEqual([]);
    expect(processes[0]).toMatchObject({
      cwd: join(dir, "made-by-setup"),
      dependsOn: [
        { name: "setup", condition: "process_completed_successfully" },
        { name: "api", condition: "process_healthy" },
        { name: "db", condition: "process_started" },
      ],
    });
    expect(processes[2]?.successExitCodes).toEqual([2, 3]);
  });

  test("does not wait for a process that isn't started", async () => {
    const { processes, warnings } = await read(
      "processes: {web: {command: x, depends_on: {db: {}}}, db: {command: x, disabled: true}}",
    );
    expect(processes[0]?.dependsOn).toEqual([]);
    expect(warnings).toEqual([expect.stringContaining("doesn't wait for db")]);
    // So nothing will make its directory first.
    await expect(
      read(
        "processes: {web: {command: x, working_dir: no, depends_on: {db: {}}}, db: {command: x, disabled: true}}",
      ),
    ).rejects.toThrow("is not a directory");
  });

  test("fails when a process waits for one with no readiness_probe", async () => {
    await expect(
      read(
        "processes: {web: {command: x, depends_on: {api: {condition: process_healthy}}}, api: {command: x}}",
      ),
    ).rejects.toThrow("api has no readiness_probe");
  });

  describe("readiness_probe", () => {
    const probeOf = async (probe: string) =>
      (await read(`processes: {api: {command: x, readiness_probe: ${probe}}}`))
        .processes[0]?.readinessProbe;

    test("has process-compose's defaults", async () => {
      expect(await probeOf("{http_get: {port: 8000}}")).toEqual({
        check: { url: "http://127.0.0.1:8000/", headers: {}, status: 200 },
        initialDelaySeconds: 0,
        periodSeconds: 10,
        timeoutSeconds: 1,
        failureThreshold: 3,
      });
    });

    test("reads every field", async () => {
      expect(
        await probeOf(
          '{http_get: {host: localhost, scheme: HTTPS, path: /up, port: "8443", status_code: 204, headers: {X-A: 1}}, initial_delay_seconds: 2, period_seconds: 3, timeout_seconds: 4, failure_threshold: 5}',
        ),
      ).toEqual({
        check: {
          url: "https://localhost:8443/up",
          headers: { "X-A": "1" },
          status: 204,
        },
        initialDelaySeconds: 2,
        periodSeconds: 3,
        timeoutSeconds: 4,
        failureThreshold: 5,
      });
    });

    test("runs a command in the process's directory, or its own", async () => {
      expect((await probeOf("{exec: {command: check}}"))?.check).toEqual({
        command: "check",
        cwd: dir,
      });
      expect(
        (await probeOf("{exec: {command: check, working_dir: sub}}"))?.check,
      ).toEqual({ command: "check", cwd: join(dir, "sub") });
    });
  });

  test("does not start disabled and foreground processes", async () => {
    const { processes, skipped } = await read(`
processes:
  api: {command: x}
  old: {command: x, disabled: true}
  older: {command: x, is_disabled: "true", depends_on: {api: {}}}
  on: {command: x, disabled: true, is_disabled: "false"}
  shell: {command: x, is_foreground: true}
`);
    expect(processes.map(({ name }) => name)).toEqual(["api", "on"]);
    expect(skipped).toEqual(["old", "older", "shell"]);
  });

  test("warns about each field that has no effect", async () => {
    const { warnings } = await read(`
x-note: mine
ordered_shutdown: true
is_strict: false
processes:
  api:
    command: x
    description: The API
    x-owner: me
    is_tty: false
    depends_on: {}
    liveness_probe: {http_get: {port: 80}}
    comand: typo
    availability: {restart: always}
`);
    expect(warnings).toEqual([
      "process-compose.yaml: ordered_shutdown has no effect here.",
      "process-compose.yaml: api: liveness_probe, comand has no effect here.",
      expect.stringContaining("api: availability.restart has no effect here"),
    ]);
  });

  test.each([
    ["a missing dependency", "{command: x, depends_on: {b: {}}}", "names b"],
    [
      "a list of dependencies",
      "{command: x, depends_on: [b]}",
      "must map names",
    ],
    [
      "another condition",
      "{command: x, depends_on: {b: {condition: process_log_ready}}}",
      'condition "process_log_ready" is not supported',
    ],
    ["itself", "{command: x, depends_on: {api: {}}}", "circle: api → api"],
    [
      "an empty probe",
      "{command: x, readiness_probe: {period_seconds: 1}}",
      "must have exec or http_get",
    ],
    [
      "a probe's URL",
      "{command: x, readiness_probe: {http_get: {port: no}}}",
      "no valid URL",
    ],
    ["entrypoint", "{entrypoint: [x]}", "api: entrypoint is"],
    ["replicas", "{command: x, replicas: 2}", "api: replicas above 1"],
    ["a template", '{command: "x {{.A}}"}', "api: {{ }} templates"],
    ["no command", "{working_dir: .}", "api: it has no command"],
    ["no fields", "null", "api: it has no command"],
    ["a missing directory", "{command: x, working_dir: no}", "working_dir"],
    ["a missing env_file", "{command: x, env_file: no}", "env_file no was"],
    ["an env map", "{command: x, environment: {A: 1}}", "must be a list"],
    ["an env entry", "{command: x, environment: [A]}", 'has "A", not NAME'],
    ["another ${} form", '{command: "x ${A%.*}"}', "${A%.*} is not supported"],
    ["only disabled ones", "{command: x, disabled: true}", "no process"],
    ["broken YAML", "{command: x", "process-compose.yaml: "],
  ])("fails on %s", async (_name, process, message) => {
    const error = await read(`processes: {api: ${process}}`).catch(
      (err: unknown) => err,
    );
    expect(error).toBeInstanceOf(ValidationError);
    expect((error as Error).message).toContain(message);
    expect((error as Error).message).toContain("pass its command after --");
  });

  test.each([
    ["extends: base.yaml\n", "extends is not supported yet"],
    ["shell: {shell_command: zsh}\n", "shell is not supported yet"],
  ])("fails on the project field %s", async (field, message) => {
    await expect(
      read(`${field}processes: {api: {command: x}}`),
    ).rejects.toThrow(message);
  });

  test.each(["", "[]", "version: 1"])("fails on the file %j", async (yaml) => {
    await expect(read(yaml)).rejects.toThrow(ValidationError);
  });

  test("fails on a name that a restart could not take", async () => {
    await expect(read('processes: {"my api": {command: x}}')).rejects.toThrow(
      'rename "my api"',
    );
  });

  test("fails on an override file", async () => {
    await writeFile(join(dir, "process-compose.override.yaml"), "");
    await expect(read("processes: {api: {command: x}}")).rejects.toThrow(
      "process-compose.override.yaml is not supported yet",
    );
  });

  test("reads back the file it writes for suggested apps, and keeps it", async () => {
    const directory = "apps/it's #1 $HOME";
    await mkdir(join(dir, directory), { recursive: true });
    const command = "FOO='${BAR} $$ $1' flask --app 'app:f()' # yes: no";
    const text = await formatProcessCompose([
      { name: "123", directory, command },
      { name: "null", directory, command: "true" },
    ]);
    expect(hasProcessCompose(dir)).toBe(false);
    await writeProcessCompose(dir, text);
    expect(hasProcessCompose(dir)).toBe(true);
    const file = await readProcessCompose(dir, { BAR: "x", HOME: "y" });
    expect(file?.warnings).toEqual([]);
    expect(file?.processes).toMatchObject([
      { name: "123", command, cwd: join(dir, directory) },
      { name: "null", command: "true" },
    ]);
    await expect(writeProcessCompose(dir, "x")).rejects.toThrow("EEXIST");
    expect(await readFile(join(dir, "process-compose.yaml"), "utf-8")).toBe(
      text,
    );
  });
});
