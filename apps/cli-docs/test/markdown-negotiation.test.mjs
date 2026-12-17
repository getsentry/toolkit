import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildOutput } from "../vercel/build-output.mjs";

const BROWSER_ACCEPT = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";

function packagedRoutes() {
  const dir = mkdtempSync(join(tmpdir(), "cli-docs-vercel-"));
  try {
    const dist = join(dir, "dist");
    mkdirSync(dist);
    writeFileSync(join(dist, "install"), "#!/bin/bash\n");
    writeFileSync(join(dist, "install.ps1"), "\n");
    buildOutput(dist, join(dir, "output"));
    return JSON.parse(readFileSync(join(dir, "output", "config.json"), "utf8")).routes;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Applies the routes the way Vercel does before the filesystem lookup:
// returns the rewritten path, the headers that the matched routes add, and the
// status of a redirect.
function route(routes, path, accept) {
  const headers = {};
  for (const r of routes) {
    const match = path.match(new RegExp(r.src));
    if (!match) continue;
    const hasAll = (r.has ?? []).every(
      ({ key, value }) => key === "accept" && accept !== undefined && new RegExp(value.re).test(accept),
    );
    const missingAll = (r.missing ?? []).every(
      ({ key, value }) => key !== "accept" || accept === undefined || !new RegExp(value.re).test(accept),
    );
    if (!hasAll || !missingAll) continue;
    Object.assign(headers, r.headers);
    if (r.dest) {
      return { path: r.dest.replace(/\$(\d)/g, (_, i) => match[i]), headers };
    }
    if (r.status) return { path, headers, status: r.status };
    if (!r.continue) break;
  }
  return { path, headers };
}

test("Accept: text/markdown rewrites pages to their .md files", () => {
  const routes = packagedRoutes();
  for (const [path, md] of [
    ["/", "/index.md"],
    ["/getting-started", "/getting-started.md"],
    ["/getting-started/", "/getting-started.md"],
    ["/commands/issue/", "/commands/issue.md"],
    ["/does-not-exist/", "/does-not-exist.md"],
  ]) {
    for (const accept of ["text/markdown", "text/markdown, text/html;q=0.9"]) {
      assert.deepEqual(route(routes, path, accept), { path: md, headers: { Vary: "Accept" } }, path);
    }
  }
});

test("Accept: text/markdown follows moved pages with a redirect", () => {
  const routes = packagedRoutes();
  for (const path of ["/commands/proguard", "/commands/proguard/"]) {
    assert.deepEqual(route(routes, path, "text/markdown"), {
      path,
      headers: {
        Vary: "Accept",
        Location: "/commands/debug-files/#sentry-debug-files-proguard-upload-path",
      },
      status: 308,
    });
    assert.deepEqual(route(routes, path, BROWSER_ACCEPT), { path, headers: { Vary: "Accept" } });
    // Vercel applies the .md rewrite ahead of the redirect, so it must not match.
    assert.equal(
      routes.some((r) => r.dest?.endsWith(".md") && new RegExp(r.src).test(path)),
      false,
    );
  }
});

test("browsers and clients without a Markdown Accept still get HTML", () => {
  const routes = packagedRoutes();
  for (const path of ["/", "/getting-started/", "/commands/issue/"]) {
    for (const accept of [undefined, "*/*", BROWSER_ACCEPT]) {
      assert.deepEqual(route(routes, path, accept), { path, headers: { Vary: "Accept" } }, `${path} ${accept}`);
    }
  }
});

test("files and the install scripts are not rewritten", () => {
  const routes = packagedRoutes();
  for (const path of ["/index.md", "/getting-started.md", "/favicon.svg", "/_astro/page.js"]) {
    assert.deepEqual(route(routes, path, "text/markdown"), { path, headers: {} }, path);
  }
  assert.equal(route(routes, "/install", "text/markdown").path, "/install");
  assert.equal(route(routes, "/install.ps1", "text/markdown").path, "/install.ps1");
});
