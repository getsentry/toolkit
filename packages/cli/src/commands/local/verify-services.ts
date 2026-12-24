/**
 * What `local run --verify` waits for when it runs Docker Compose: an event
 * from each service that runs the project's code and mentions Sentry or
 * OpenTelemetry in it.
 */

import { existsSync } from "node:fs";
import { relative, resolve } from "node:path";
import {
  envelopeHasTelemetry,
  type FilterValue,
  sanitize,
} from "../../lib/formatters/local.js";
import { logger } from "../../lib/logger.js";
import { collectGrep } from "../../lib/scan/index.js";
import type { ComposeProject } from "./docker-compose.js";
import type { TraceLinkEnvelope } from "./trace-links.js";

const SEARCH_BUDGET_MS = 2000;

/**
 * Whether the code in a folder mentions Sentry or OpenTelemetry. True when
 * that can't be known: the folder is a Git URL, or too big to search in time.
 */
async function mentionsSentry(folder: string): Promise<boolean> {
  if (!existsSync(folder)) return true;
  const startedAt = performance.now();
  try {
    const { matches } = await collectGrep({
      cwd: folder,
      pattern: "sentry|opentelemetry",
      caseSensitive: false,
      stopOnFirst: true,
      timeBudgetMs: SEARCH_BUDGET_MS,
    });
    return (
      matches.length > 0 || performance.now() - startedAt >= SEARCH_BUDGET_MS
    );
  } catch (error) {
    logger.debug(`Could not search ${folder} for Sentry`, error);
    return true;
  }
}

/** Add the types of an envelope's items to those that a message names. */
export function addItemTypes(
  types: Set<string>,
  items: Iterable<readonly [{ type?: unknown }, unknown]>,
): void {
  for (const [{ type }] of items) {
    // Item types are untrusted input that ends up in the terminal.
    const safeType = typeof type === "string" ? sanitize(type).trim() : "";
    if (safeType) {
      types.add(safeType);
    }
  }
}

const list = new Intl.ListFormat("en");

function shortPath(cwd: string, folder: string): string {
  const path = relative(cwd, folder);
  return path.startsWith("..") ? path : `./${path}`;
}

export type ServiceWait = {
  /** The services that must send something. With none, any event counts. */
  names: string[];
  /** Take what a service sent. */
  observe: (service: string, envelope: TraceLinkEnvelope) => void;
  /** The services that sent nothing that counts yet. */
  missing: () => string[];
  /** Settles when each of them has sent telemetry. */
  done: Promise<void>;
  /** What arrived and what didn't, such as `nothing arrived from api`. */
  progress: () => string;
  /** The services with the project's code that it doesn't wait for. */
  skippedNote: string | undefined;
};

/** Find the services that `--verify` waits for, and follow what they send. */
export async function waitForServices(
  project: ComposeProject,
  filters: ReadonlySet<FilterValue>,
  cwd: string,
): Promise<ServiceWait> {
  const started = await project.startedServices();
  const apps = project.services.filter(
    ({ name, sources }) => started.has(name) && sources.length > 0,
  );
  const folders = new Set(apps.flatMap(({ sources }) => sources));
  const mentions = new Map(
    await Promise.all(
      [...folders].map(
        async (folder) =>
          [folder, await mentionsSentry(resolve(cwd, folder))] as const,
      ),
    ),
  );
  const awaited = apps.filter(
    ({ namesSentry, sources }) =>
      namesSentry || sources.some((folder) => mentions.get(folder)),
  );
  const names = awaited.map(({ name }) => name);
  const skipped = apps
    .filter((app) => !awaited.includes(app))
    .map(
      ({ name, sources }) =>
        `${name} (${list.format(sources.map((folder) => shortPath(cwd, folder)))})`,
    );

  // Each service still to hear from, and the types it sent that don't count.
  const missing = new Map(names.map((name) => [name, new Set<string>()]));
  let finish = () => {};
  const done = new Promise<void>((resolveDone) => {
    finish = resolveDone;
  });
  return {
    names,
    observe(service, envelope) {
      const uncounted = missing.get(service);
      if (!uncounted) return;
      const container = {
        getParsedEnvelope: () => ({ envelope: envelope as never }),
      };
      if (!envelopeHasTelemetry(container, filters)) {
        addItemTypes(uncounted, envelope[1]);
        return;
      }
      missing.delete(service);
      if (missing.size === 0) finish();
    },
    missing: () => [...missing.keys()],
    done,
    progress() {
      const sent = names.filter((name) => !missing.has(name));
      const silent: string[] = [];
      const parts: string[] = [];
      for (const [name, types] of missing) {
        if (types.size > 0) {
          parts.push(
            `${name} connected but sent only ${[...types].join(", ")}`,
          );
        } else {
          silent.push(name);
        }
      }
      if (silent.length > 0) {
        parts.push(`nothing arrived from ${list.format(silent)}`);
      }
      const problems = parts.join(", and ");
      const success = sent.length > 0 ? `${list.format(sent)} sent events` : "";
      return [success, problems].filter(Boolean).join(", but ");
    },
    skippedNote:
      skipped.length > 0
        ? `Didn't wait for ${list.format(skipped)}: no mention of Sentry or OpenTelemetry there.`
        : undefined,
  };
}
