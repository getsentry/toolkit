import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { redirects } from "../redirects.mjs";
import { currentAnchor } from "../src/legacy-anchor.mjs";

const dist = new URL("../dist/", import.meta.url);

test("anchors from before a rename or a new argument find the command's heading", () => {
  const headings = [
    ["sentry-debug-file-upload-orgproject-path", "sentry debug-file upload [<org>/<project>] <path...>"],
    ["sentry-debug-file-bundle-jvm-path", "sentry debug-file bundle-jvm <path>"],
    ["sentry-snapshot-download-snapshot-idapp-id", "sentry snapshot download <snapshot-id|app-id>"],
    ["sentry-sourcemap-upload-orgproject-directory", "sentry sourcemap upload [<org>/<project>] <directory>"],
    ["sentry-issue-list-orgproject", "sentry issue list <org/project>"],
    ["sentry-issue-list-events-issue", "sentry issue list events <issue>"],
  ].map(([id, textContent]) => ({ id, textContent }));

  for (const [anchor, id] of [
    ["sentry-debug-files-upload-path", "sentry-debug-file-upload-orgproject-path"],
    ["sentry-debug-files-bundle-jvm-path", "sentry-debug-file-bundle-jvm-path"],
    ["sentry-snapshots-download", "sentry-snapshot-download-snapshot-idapp-id"],
    ["sentry-sourcemap-upload-directory", "sentry-sourcemap-upload-orgproject-directory"],
    // The longest command wins.
    ["sentry-issue-list-events-id", "sentry-issue-list-events-issue"],
    ["sentry-debug-files-removed-path", undefined],
    ["important-notes", undefined],
  ]) {
    assert.equal(currentAnchor(anchor, headings), id, anchor);
  }
});

// CI builds the site before the tests.
test("redirects point to sections that exist", { skip: !process.env.CI && !existsSync(dist) && "site is not built" }, () => {
  for (const [from, to] of Object.entries(redirects)) {
    const [page, anchor] = to.split("#");
    const html = readFileSync(new URL(`.${page}index.html`, dist), "utf8");
    if (anchor) assert.ok(html.includes(`id="${anchor}"`), `${from} -> ${to}`);
  }
});
