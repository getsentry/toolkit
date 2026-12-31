/**
 * Visit the page of an app that `local run --verify` waits for. Most apps send
 * nothing until someone opens their page or sends them a request.
 */

import type { ChildProcess } from "node:child_process";
import { connect } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { isatty } from "node:tty";
import { openBrowser } from "../../lib/browser.js";
import { isCi } from "../../lib/ci.js";
import { detectAgent } from "../../lib/detect-agent.js";
import { logger } from "../../lib/logger.js";
import { parseHttpUrl } from "../../lib/utils.js";
import { isLoopbackHost, normalizeLocalHostname } from "./loopback.js";
import { cleanLine, createLineSplitter } from "./output-capture.js";

/** How often to look whether an app answers. */
const POLL_MS = 500;
/** How long an open connection must last to count as an answer. */
const HOLD_MS = 250;
/** How long an app has to send something by itself, or open its own tab. */
const GRACE_MS = 3000;

const OPEN_PAGE_HINT =
  "A server sends nothing until it handles a request, and a browser app until someone opens its page. Do that while --verify waits.";

const portOf = (url: URL) =>
  Number(url.port || (url.protocol === "https:" ? 443 : 80));

/** The first page on this machine that a line of output names. */
export function findPage(
  line: string,
  isOwn: (port: number) => boolean = () => false,
): URL | undefined {
  for (const [match] of cleanLine(line).matchAll(
    /https?:\/\/[^\s"'`<>()]+/gi,
  )) {
    const url = parseHttpUrl(match.replace(/[\].,;:]+$/, ""));
    if (url && ["0.0.0.0", "[::]"].includes(url.hostname)) {
      url.hostname = "localhost";
    }
    if (url && isLoopbackHost(url.hostname) && !isOwn(portOf(url))) {
      // The URL becomes an argument of the command that opens the browser.
      return new URL(
        /^[\w./~-]*$/.test(url.pathname) ? url.pathname : "/",
        url,
      );
    }
  }
  return undefined;
}

/**
 * Whether an app answers at a URL. It sends no request, as that would be the
 * visit. Docker accepts a connection to a container's port before the app
 * listens, but drops it at once.
 */
async function answers(url: URL): Promise<boolean> {
  return await new Promise((resolve) => {
    const socket = connect(portOf(url), normalizeLocalHostname(url.hostname));
    const finish = (answered: boolean) => {
      socket.destroy();
      resolve(answered);
    };
    socket.once("connect", () => setTimeout(finish, HOLD_MS, true));
    socket.once("end", () => finish(false));
    socket.once("error", () => finish(false));
    socket.resume();
  });
}

export type PageVisitor = ReturnType<typeof createPageVisitor>;

export function createPageVisitor({
  ownUrls,
  hasSent,
  useBrowser = isatty(1) && !isCi() && !detectAgent(),
}: {
  /** Where the apps send to. An app can print that too. */
  ownUrls: readonly (string | undefined)[];
  hasSent: (app: string) => boolean;
  /** Whether someone is there to see a browser open. */
  useBrowser?: boolean;
}) {
  const ownPorts = new Set(
    ownUrls.flatMap((url) => (url ? [portOf(new URL(url))] : [])),
  );
  const found = new Set<string>();
  const opened = new Set<string>();
  const stopped = new AbortController();
  const { signal } = stopped;
  let turn: Promise<unknown> = Promise.resolve();

  const visitOnce = async (app: string, page: URL) => {
    // oxlint-disable-next-line no-await-in-loop -- waits between checks until the app answers
    while (!(await answers(page))) {
      // oxlint-disable-next-line no-await-in-loop -- see above
      await sleep(POLL_MS, undefined, { signal });
    }
    // One at a time: a page can make the other apps send something too.
    turn = turn.then(() => sleep(GRACE_MS, undefined, { signal }));
    await turn;
    if (hasSent(app)) return;
    logger.info(`Requesting ${page.href} so your app sends something`);
    const response = await fetch(page, {
      headers: { accept: "text/html,*/*" },
      // A redirect can lead away from this machine.
      redirect: "manual",
      signal,
    });
    await response.arrayBuffer();
    // A browser follows a redirect to the page, such as the one to log in.
    const isPage =
      response.headers.get("content-type")?.startsWith("text/html") ||
      (response.status >= 300 && response.status < 400);
    if (useBrowser && isPage && (await openBrowser(page.href))) {
      opened.add(app);
      logger.info(`Opening ${page.href} as only a browser runs its code`);
    }
  };
  /** Visit an app's page once it answers, unless the app sends something. */
  const visit = (app: string, page: URL) => {
    if (found.has(app)) return;
    found.add(app);
    visitOnce(app, page).catch((error: unknown) => {
      logger.debug(`Could not visit ${page.href}`, error);
    });
  };
  return {
    /** Visit the first page that an app names in its output. */
    watch(app: string, child: ChildProcess) {
      for (const stream of [child.stdout, child.stderr]) {
        const lines = createLineSplitter((line) => {
          const page = findPage(line, (port) => ownPorts.has(port));
          if (page) visit(app, page);
        });
        stream?.on("data", lines.push);
      }
    },
    visit,
    /** What to do for apps that sent nothing, unless their pages are open. */
    hint: (apps: readonly string[]) =>
      apps.every((app) => opened.has(app)) ? undefined : OPEN_PAGE_HINT,
    stop: () => stopped.abort(),
  };
}
