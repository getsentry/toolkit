/**
 * sentry monitor run
 *
 * Wrap an arbitrary command with cron monitor check-ins. Sends an
 * `in_progress` check-in when the command starts, then `ok`/`error` (with
 * duration) on completion based on the child's exit code.
 *
 * Check-ins are sent via DSN (not an auth token), reusing the envelope
 * transport in `src/lib/envelope/`. The DSN is resolved from `--dsn`, the
 * `SENTRY_DSN` env var, or by auto-detecting it from the project sources.
 *
 * The wrapped command inherits the parent's stdio (with `--json`, its output
 * lines become records instead) and signals (SIGINT/SIGTERM are forwarded),
 * and its exit code is preserved. Check-in send failures are
 * non-fatal — they are logged and the wrapped command still runs and exits
 * with its own code.
 */

import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { constants as osConstants } from "node:os";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import {
  createCheckInEnvelope,
  makeDsn,
  serializeEnvelope,
  uuid4,
} from "@sentry/core";
import type { SentryContext } from "../../context.js";
import { MonitorRunRecordSchema } from "../../generated/output-schemas/monitor.js";
import { getMonitor } from "../../lib/api-client.js";
import { buildCommand, numberParser } from "../../lib/command.js";
import { isAuthenticated } from "../../lib/db/auth.js";
import {
  buildCheckIn,
  buildMonitorConfig,
  type CheckInConfigFlags,
  hasMonitorSettings,
  type MonitorSchedule,
} from "../../lib/envelope/checkin-builder.js";
import {
  resolveIngestDsn,
  sendEnvelopeRequest,
} from "../../lib/envelope/transport.js";
import {
  choiceParser,
  parseDsn,
  parseEnvironment,
  parseMonitorCommand,
  parseText,
  textParser,
} from "../../lib/completion-target.js";
import {
  ApiError,
  CliError,
  ConfigError,
  ValidationError,
} from "../../lib/errors.js";
import { CommandOutput } from "../../lib/formatters/output.js";
import { logger } from "../../lib/logger.js";
import type {
  MonitorRunRecord,
  MonitorRunResultRecord,
} from "../../output-schemas/monitor.js";
import { createRecordStream } from "../../lib/record-stream.js";
import { resolveDsnTarget } from "../../lib/resolve-target.js";
import { spawnFailureError } from "../../lib/spawn-failure.js";
import { spawnUserCommand } from "../../lib/windows-spawn.js";
import { sentry } from "../../lib/app-identity.js";

const log = logger.withTag("monitor.run");

/** Usage hint shown when no command is provided. */
const usageHint = () => sentry`monitor run <monitor-slug> -- <command>`;

type RunFlags = CheckInConfigFlags & {
  dsn?: string;
  environment: string;
  json: boolean;
};

/** Parse a positive integer flag value (minimum 1). */
function parsePositiveInt(value: string): number {
  const num = numberParser(value);
  if (!Number.isInteger(num) || num < 1) {
    throw new ValidationError(
      `Invalid value: ${value}. Must be a positive integer.`,
      "monitor-config",
    );
  }
  return num;
}

/**
 * Resolve the DSN to send check-ins to.
 *
 * Priority: `--dsn` flag → `SENTRY_DSN` env var → auto-detected project DSN.
 * Throws {@link ConfigError} if none can be found.
 */
async function resolveCheckInDsn(
  flags: RunFlags,
  cwd: string,
): Promise<string> {
  const dsn = await resolveIngestDsn(flags, cwd);
  if (dsn) {
    return dsn;
  }

  throw new ConfigError(
    "No DSN found. Provide one via --dsn <dsn>, set the SENTRY_DSN environment variable, or run from a project where a DSN can be detected.",
    usageHint(),
  );
}

/** A schedule as Sentry's monitor API returns it, in check-in form. */
function checkInSchedule(
  schedule: string | (string | number)[] | undefined,
): MonitorSchedule | undefined {
  if (typeof schedule === "string") {
    return { type: "crontab", value: schedule };
  }
  const [value, unit] = schedule ?? [];
  if (typeof value === "number" && typeof unit === "string") {
    return {
      type: "interval",
      value,
      unit: unit as Extract<MonitorSchedule, { type: "interval" }>["unit"],
    };
  }
  return;
}

/**
 * The monitor's current schedule, so settings passed without `--schedule`
 * update the monitor instead of failing. Check-ins authenticate by DSN, so
 * this needs a login; without one, or when `--schedule` is given, it returns
 * `undefined` and nothing changes.
 *
 * @throws {ValidationError} When the DSN's project has no such monitor yet
 */
async function currentSchedule(
  flags: RunFlags,
  dsn: string,
  monitorSlug: string,
): Promise<MonitorSchedule | undefined> {
  if (flags.schedule || !hasMonitorSettings(flags) || !isAuthenticated()) {
    return;
  }
  const target = await resolveDsnTarget(dsn);
  if (!target) {
    return;
  }
  try {
    const monitor = await getMonitor(target.org, target.project, monitorSlug);
    return checkInSchedule(monitor.config?.schedule);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      throw new ValidationError(
        `Monitor '${monitorSlug}' does not exist in ${target.org}/${target.project} yet. Pass --schedule to create it.`,
        "schedule",
      );
    }
    throw error;
  }
}

/** Maximum time (ms) to wait for a check-in envelope to be sent. */
const CHECKIN_SEND_TIMEOUT_MS = 30_000;

/**
 * Send a check-in envelope, swallowing (but logging) any error.
 *
 * Check-in delivery must never abort or stall the wrapped command, so:
 * - Failures are non-fatal (logged, then continues).
 * - A timeout prevents a slow/unreachable ingest endpoint from blocking
 *   the child process spawn or exit.
 */
async function sendCheckInSafely(
  dsn: string,
  dsnComponents: ReturnType<typeof makeDsn>,
  checkIn: ReturnType<typeof buildCheckIn>,
  phase: "in-progress" | "final",
): Promise<void> {
  try {
    const envelope = createCheckInEnvelope(
      checkIn,
      undefined,
      undefined,
      undefined,
      dsnComponents,
    );
    const body = serializeEnvelope(envelope);
    const send = sendEnvelopeRequest(dsn, body);
    // Prevent unhandled rejection if the timeout wins the race but the
    // fetch later rejects (Node 15+ terminates on unhandled rejections).
    // oxlint-disable-next-line sentry-cli/no-silent-catch -- grandfathered silent catch — see #1531; drain by adding log.debug()/log.warn() or re-throwing.
    send.catch(() => {
      // Intentionally empty — prevents unhandled rejection if timeout wins.
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        reject,
        CHECKIN_SEND_TIMEOUT_MS,
        new Error("Check-in send timed out"),
      );
    });
    try {
      await Promise.race([send, timeout]);
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    log.warn(
      `Failed to send ${phase} check-in: ${err instanceof Error ? err.message : String(err)}`,
    );
    log.debug("Continuing despite check-in failure...");
  }
}

/** How the wrapped command ended. */
type ChildOutcome = {
  exitCode: number;
  /** Why the command could not start, if it couldn't. */
  spawnError?: unknown;
};

/** Call `onLine` with each line of `stream`, and settle when it ends. */
async function readLines(
  stream: Readable | null,
  onLine: (text: string) => void,
): Promise<void> {
  if (!stream) {
    return;
  }
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  lines.on("line", onLine);
  await once(lines, "close");
}

/**
 * Run the wrapped command with its signals forwarded. With `onLine`, its
 * stdout and stderr are read line by line instead of reaching the terminal.
 */
async function runChild(
  command: readonly string[],
  cwd: string,
  monitorSlug: string,
  onLine?: (stream: "stdout" | "stderr", text: string) => void,
): Promise<ChildOutcome> {
  const [cmd = "", ...cmdArgs] = command;
  let child: ChildProcess | undefined;

  // Forward signals so the whole process tree shuts down together.
  const onSigint = () => child?.kill("SIGINT");
  const onSigterm = () => child?.kill("SIGTERM");
  // Use `on` (not `once`) so repeated signals are still forwarded to the
  // child instead of letting Node's default handler kill the parent — which
  // would skip the closing check-in and leave the monitor stuck in_progress.
  process.on("SIGINT", onSigint);
  process.on("SIGTERM", onSigterm);

  try {
    // Inside the try: if starting the command throws, the closing check-in
    // still reports an `error` status. No `cwd`: the child inherits this
    // process's directory, which still works when that directory was
    // deleted and `cwd` fell back to a stale PWD.
    const running = spawnUserCommand(cmd, cmdArgs, {
      resolveCwd: cwd,
      env: { ...process.env, SENTRY_MONITOR_SLUG: monitorSlug },
      stdio: onLine ? ["inherit", "pipe", "pipe"] : "inherit",
    });
    child = running;
    const lines = onLine
      ? Promise.all([
          readLines(running.stdout, (text) => onLine("stdout", text)),
          readLines(running.stderr, (text) => onLine("stderr", text)),
        ])
      : Promise.resolve();
    const outcome = await new Promise<ChildOutcome>((resolve) => {
      let settled = false;
      running.on("close", (code, signal) => {
        if (!settled) {
          settled = true;
          if (code !== null) {
            resolve({ exitCode: code });
          } else if (signal) {
            // Map signal kills to 128+N (Unix convention: e.g. 130 for
            // SIGINT, 137 for SIGKILL, 143 for SIGTERM) so CI pipelines
            // and shell scripts inspecting $? see the correct exit code.
            const signals: Partial<Record<NodeJS.Signals, number>> =
              osConstants.signals;
            const sigNum = signals[signal];
            resolve({ exitCode: 128 + (sigNum ?? 1) });
          } else {
            resolve({ exitCode: 1 });
          }
        }
      });
      // If spawn itself fails (e.g. ENOENT), 'close' may never fire.
      // Record the error, treat as a failed run (exit code 1) so the close
      // check-in still reports an `error` status, then surface a CliError.
      running.on("error", (err) => {
        log.debug(`Child process error: ${err.message}`);
        if (!settled) {
          settled = true;
          resolve({ exitCode: 1, spawnError: err });
        }
      });
    });
    if (outcome.spawnError === undefined) {
      // Every line is read before the result record follows them.
      await lines;
    }
    return outcome;
  } catch (err) {
    return { exitCode: 1, spawnError: err };
  } finally {
    process.removeListener("SIGINT", onSigint);
    process.removeListener("SIGTERM", onSigterm);
  }
}

export const runCommand = buildCommand({
  docs: {
    brief: "Wrap a command with cron monitor check-ins",
    fullDescription: `\
Run a command and report its execution to a Sentry cron monitor.

An \`in_progress\` check-in is sent when the command starts, then an \`ok\` or
\`error\` check-in (with duration) is sent when it finishes, based on the exit
code. The wrapped command's stdio and signals are forwarded and its exit code
is preserved.

Check-ins are sent via DSN — no \`sentry auth login\` required. The DSN is
resolved from \`--dsn\`, the \`SENTRY_DSN\` environment variable, or by
auto-detecting it from your project sources.

## Usage

\`\`\`
sentry monitor run <monitor-slug> -- <command>
\`\`\`

The \`--\` separator is recommended so flags belonging to your command are not
interpreted by \`monitor run\`. It is optional when your command has no flags:

\`\`\`
sentry monitor run nightly-job -- python manage.py cron
sentry monitor run nightly-job npm run task        # -- optional here
\`\`\`

## Creating/updating the monitor

Pass \`--schedule\` (crontab format) to upsert the monitor on the first
check-in, along with the other monitor settings. When you are logged in
(\`sentry auth login\`), the settings also work without \`--schedule\`: the
CLI reads the monitor's current schedule from Sentry and keeps it. Without a
login, they need \`--schedule\`.

\`\`\`
sentry monitor run nightly-job -s "0 0 * * *" --max-runtime 30 --timezone UTC -- ./backup.sh
\`\`\`

The wrapped command receives the \`SENTRY_MONITOR_SLUG\` environment variable.

With \`--json\`, the command's output becomes records instead of reaching
the terminal: an \`output\` record for each line it writes, with its stream
(\`stdout\` or \`stderr\`) and text, then a \`result\` record (status, exit
code, duration, check-in ID) after it exits. They're written one per line
when piped. Nothing the command writes is sent to Sentry.`,
    examples: [
      {
        description: "Wrap a command with cron monitor check-ins (DSN-based)",
        run: {
          prefix: "SENTRY_DSN=https://examplePublicKey@o0.ingest.sentry.io/0 ",
          args: "monitor run nightly-job -- python manage.py cron",
        },
      },
      {
        description:
          "The -- separator is optional when the command has no flags",
        run: "monitor run nightly-job npm run task",
      },
      {
        description: "Create or update the monitor on the first check-in",
        run: 'monitor run nightly-job -s "0 0 * * *" --max-runtime 30 --timezone UTC -- ./backup.sh',
      },
      {
        description:
          "Change a monitor's settings and keep its schedule (needs a login)",
        run: "monitor run nightly-job --max-runtime 60 -- ./backup.sh",
      },
      {
        description: "Write the command's output and its result as records",
        run: "monitor run nightly-job --json -- ./backup.sh",
      },
    ],
  },
  auth: "dsn",
  output: {
    // Only --json yields: a human run's output is the command's own.
    human: (_record: MonitorRunRecord) => "",
    schema: MonitorRunRecordSchema,
  },
  streams: true,
  parameters: {
    positional: {
      kind: "array",
      parameter: {
        brief: "Monitor slug followed by the command to run",
        parse: parseMonitorCommand,
        placeholder: "monitor-slug command",
      },
    },
    flags: {
      dsn: {
        kind: "parsed",
        parse: parseDsn,
        brief: "DSN to send check-ins to (overrides SENTRY_DSN env var)",
        optional: true,
      },
      environment: {
        kind: "parsed",
        parse: parseEnvironment,
        brief: "Environment of the monitor",
        default: "production",
      },
      schedule: {
        kind: "parsed",
        parse: parseText,
        brief:
          "Upsert the monitor with this crontab schedule (e.g. '0 * * * *')",
        optional: true,
      },
      "check-in-margin": {
        kind: "parsed",
        parse: textParser(parsePositiveInt),
        brief: "Minutes after the expected check-in before it is missed",
        optional: true,
      },
      "max-runtime": {
        kind: "parsed",
        parse: textParser(parsePositiveInt),
        brief: "Minutes a check-in may run before timing out",
        optional: true,
      },
      timezone: {
        kind: "parsed",
        parse: choiceParser(Intl.supportedValuesOf("timeZone")),
        brief: "Timezone of the schedule, tz database string",
        optional: true,
      },
      "failure-issue-threshold": {
        kind: "parsed",
        parse: textParser(parsePositiveInt),
        brief: "Consecutive failures before an issue is created",
        optional: true,
      },
      "recovery-threshold": {
        kind: "parsed",
        parse: textParser(parsePositiveInt),
        brief: "Consecutive successes before an issue is resolved",
        optional: true,
      },
    },
    aliases: {
      e: "environment",
      s: "schedule",
    },
  },
  async *func(this: SentryContext, flags: RunFlags, ...rawArgs: string[]) {
    const { cwd } = this;

    // The scanner consumes the "--" escape token (allowArgumentEscapeSequence
    // is enabled in app.ts), but strip a leading one defensively in case it is
    // ever passed through (e.g. via a wrapping shell).
    const args = rawArgs[0] === "--" ? rawArgs.slice(1) : rawArgs;
    const monitorSlug = args[0];
    const command = args.slice(1);

    if (!monitorSlug) {
      throw new ValidationError(
        `No monitor slug provided. Usage: ${usageHint()}`,
        "monitor-slug",
      );
    }
    if (command.length === 0) {
      throw new ValidationError(
        `No command provided. Usage: ${usageHint()}`,
        "command",
      );
    }

    const dsn = await resolveCheckInDsn(flags, cwd);
    let dsnComponents: ReturnType<typeof makeDsn>;
    try {
      dsnComponents = makeDsn(dsn);
    } catch (err) {
      log.debug("makeDsn threw for DSN input", err);
      dsnComponents = undefined;
    }
    if (!dsnComponents) {
      throw new ValidationError(`Invalid DSN: ${dsn}`, "dsn");
    }

    const monitorConfig = buildMonitorConfig(
      flags,
      await currentSchedule(flags, dsn, monitorSlug),
    );

    const checkInId = uuid4();
    const { environment } = flags;

    // Opening check-in carries the upsert config (if any).
    await sendCheckInSafely(
      dsn,
      dsnComponents,
      buildCheckIn({
        checkInId,
        monitorSlug,
        status: "in_progress",
        environment,
        monitorConfig,
      }),
      "in-progress",
    );

    const startedAt = Date.now();
    /** Run the command and send the closing check-in. */
    const execute = async (
      onLine?: (stream: "stdout" | "stderr", text: string) => void,
    ): Promise<ChildOutcome & { result: MonitorRunResultRecord }> => {
      const outcome = await runChild(command, cwd, monitorSlug, onLine);
      const durationSeconds = (Date.now() - startedAt) / 1000;
      const status = outcome.exitCode === 0 ? "ok" : "error";

      // Closing check-in: status from exit code, with duration. No config.
      await sendCheckInSafely(
        dsn,
        dsnComponents,
        buildCheckIn({
          checkInId,
          monitorSlug,
          status,
          environment,
          duration: durationSeconds,
        }),
        "final",
      );
      return {
        ...outcome,
        result: {
          type: "result",
          monitorSlug,
          checkInId,
          environment,
          status,
          exitCode: outcome.exitCode,
          duration: durationSeconds,
        },
      };
    };

    let outcome: ChildOutcome;
    if (flags.json) {
      const records = createRecordStream<MonitorRunRecord>();
      const done = yield* records.until(
        execute((stream, text) =>
          records.push({ type: "output", stream, text }),
        ),
      );
      yield new CommandOutput<MonitorRunRecord>(done.result);
      outcome = done;
    } else {
      outcome = await execute();
    }
    const { exitCode, spawnError } = outcome;

    if (spawnError) {
      throw spawnFailureError(command[0] ?? "", spawnError);
    }

    if (exitCode !== 0) {
      throw new CliError(`Process exited with code ${exitCode}`, exitCode);
    }
  },
});
