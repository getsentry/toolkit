import { EventEmitter, once } from "node:events";
import { createServer, type Server } from "node:http";
import { type AddressInfo, createServer as createTcpServer } from "node:net";
import { PassThrough } from "node:stream";
import type { ChildProcess } from "node:child_process";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  createPageVisitor,
  findPage,
  type PageVisitor,
} from "../../../src/commands/local/page-visit.js";
import { openBrowser } from "../../../src/lib/browser.js";

vi.mock("../../../src/lib/browser.js", () => ({ openBrowser: vi.fn() }));
// The waits between checks, not those for a connection.
vi.mock("node:timers/promises", () => ({
  setTimeout: async () =>
    await new Promise((resolve) => {
      setTimeout(resolve, 10);
    }),
}));
/** Long enough for several checks. */
const aWhile = async () =>
  await new Promise((resolve) => {
    setTimeout(resolve, 600);
  });

test.each([
  [
    "  ➜ Local: \x1b[36mhttp://localhost:\x1b[1m5173\x1b[22m/\x1b[39m",
    "http://localhost:5173/",
  ],
  ["Starting server at http://127.0.0.1:8000/.", "http://127.0.0.1:8000/"],
  ["Listening on http://0.0.0.0:3000", "http://localhost:3000/"],
  ["on http://[::]:3000 now", "http://localhost:3000/"],
  ["(https://localhost/app/)", "https://localhost/app/"],
  ["http://localhost:3000/&calc?token=1#a", "http://localhost:3000/"],
  [
    "http://localhost:8969/stream http://localhost:4000",
    "http://localhost:4000/",
  ],
])("finds the page in %j", (line, page) => {
  expect(findPage(line, (port) => port === 8969)?.href).toBe(page);
});

test.each([
  "Network: http://192.168.1.4:5173/",
  "docs at https://example.com and http://localhost.example.com",
  "http://user:secret@localhost:3000",
  "http://localhost:99999",
  "localhost:3000",
])("finds no page in %j", (line) => {
  expect(findPage(line)).toBeUndefined();
});

const requests: string[] = [];
let answer: () => Response;
const html = () =>
  new Response("<h1>hi</h1>", {
    headers: { "content-type": "text/html; charset=utf-8" },
  });
let server: Server;
let pages: PageVisitor | undefined;

beforeEach(async () => {
  vi.mocked(openBrowser).mockReset().mockResolvedValue(true);
  requests.length = 0;
  answer = html;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    expect(init?.redirect).toBe("manual");
    requests.push(new URL(url as URL).pathname);
    return answer();
  });
  server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
});
afterEach(() => {
  pages?.stop();
  vi.restoreAllMocks();
  server.close();
});

const urlOf = (from: { address: () => unknown }) =>
  new URL(`http://127.0.0.1:${(from.address() as AddressInfo).port}/`);

function printing(...lines: string[]): ChildProcess {
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: null,
  });
  child.stdout.write(`${lines.join("\n")}\n`);
  return child as unknown as ChildProcess;
}

test("requests the first page an app prints, once", async () => {
  const { href } = urlOf(server);
  const own = "http://127.0.0.1:9/stream";
  pages = createPageVisitor({
    ownUrls: [own, undefined],
    hasSent: () => false,
    useBrowser: false,
  });
  pages.watch("web", printing(own, `${href}first`, `${href}second`));
  await vi.waitFor(() => expect(requests).toEqual(["/first"]));
  pages.watch("web", printing(`${href}third`));
  await aWhile();
  expect(requests).toEqual(["/first"]);
  expect(openBrowser).not.toHaveBeenCalled();
  expect(pages.hint(["web"])).toContain("opens its page");
});

test("opens the browser for a person, and says so when none opens", async () => {
  const page = urlOf(server);
  pages = createPageVisitor({
    ownUrls: [],
    hasSent: () => false,
    useBrowser: true,
  });
  pages.visit("web", page);
  await vi.waitFor(() => expect(openBrowser).toHaveBeenCalledWith(page.href));
  await vi.waitFor(() => expect(pages?.hint(["web"])).toBeUndefined());

  vi.mocked(openBrowser).mockResolvedValue(false);
  pages.visit("api", page);
  await vi.waitFor(() => expect(openBrowser).toHaveBeenCalledTimes(2));
  expect(pages.hint(["web", "api"])).toContain("opens its page");
});

test.each([
  ["a page", html, 1],
  ["a redirect", () => new Response(null, { status: 307 }), 1],
  ["JSON", () => Response.json({}), 0],
  ["plain text", () => new Response("ok"), 0],
])("opens the browser only for a page: %s", async (_, respond, times) => {
  answer = respond;
  pages = createPageVisitor({
    ownUrls: [],
    hasSent: () => false,
    useBrowser: true,
  });
  pages.visit("app", urlOf(server));
  await vi.waitFor(() => expect(requests).toEqual(["/"]));
  await aWhile();
  expect(openBrowser).toHaveBeenCalledTimes(times);
});

test("leaves an app alone that sent something, or doesn't answer", async () => {
  // As Docker does while the app in a container isn't up yet.
  const docker = createTcpServer((socket) => socket.destroy()).listen(
    0,
    "127.0.0.1",
  );
  await once(docker, "listening");
  const hasSent = vi.fn((app: string) => app === "sent");
  pages = createPageVisitor({ ownUrls: [], hasSent, useBrowser: true });
  pages.visit("starting", urlOf(docker));
  pages.visit("sent", urlOf(server));
  await vi.waitFor(() => expect(hasSent).toHaveBeenCalledWith("sent"));
  await aWhile();
  expect(hasSent).not.toHaveBeenCalledWith("starting");
  expect(openBrowser).not.toHaveBeenCalled();
  expect(requests).toEqual([]);
  docker.close();
});
