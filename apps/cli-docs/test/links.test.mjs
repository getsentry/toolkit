import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { currentLinks, publishedLinks, readPages } from "../published-links.mjs";
import { redirects } from "../redirects.mjs";
import { currentAnchor } from "../src/legacy-anchor.mjs";

const SITE = "https://cli.sentry.dev";
const dist = new URL("../dist/", import.meta.url);
// CI builds the site before the tests.
const built = { skip: !process.env.CI && !existsSync(dist) && "site is not built" };

function idsOf(html) {
  return Array.from(html.matchAll(/<[a-z][^>]*? id="([^"]+)"/g), ([, id]) => id);
}

test("an outdated anchor finds the command's section", () => {
  const ids = ["sentry-debug-file-upload", "sentry-issue-list", "sentry-issue-list-events", "important-notes"];
  for (const [anchor, id] of [
    ["sentry-debug-files-upload-path", "sentry-debug-file-upload"],
    ["sentry-debug-file-upload-orgproject-path", "sentry-debug-file-upload"],
    ["sentry-issue-list-orgproject", "sentry-issue-list"],
    // The longest command wins.
    ["sentry-issue-list-events-issue", "sentry-issue-list-events"],
    ["sentry-debug-files-uploads", undefined],
    ["important-notes-on-upload", undefined],
  ]) {
    assert.equal(currentAnchor(anchor, ids), id, anchor);
  }
});

test("links between pages of the site work", built, () => {
  const pages = readPages();
  const broken = [];
  for (const [path, html] of pages) {
    for (const [, href] of html.matchAll(/<a [^>]*?href="([^"]*)"/g)) {
      const url = new URL(href, SITE + path);
      if (url.origin !== SITE) continue;
      const page = pages.get(url.pathname);
      const works = page
        ? !url.hash || idsOf(page).includes(url.hash.slice(1))
        : !url.pathname.endsWith("/") && existsSync(new URL(`.${url.pathname}`, dist));
      if (!works) broken.push(`${path}: ${href}`);
    }
  }
  assert.deepEqual(broken, []);
});

test("links from other sites keep working", built, () => {
  const pages = readPages();
  const broken = publishedLinks.filter((link) => {
    const [path, anchor] = link.split("#");
    const [page, section = anchor] = (redirects[path.replace(/\/$/, "")] ?? path).split("#");
    if (!pages.has(page)) return true;
    const ids = idsOf(pages.get(page));
    return section && !ids.includes(section) && !currentAnchor(section, ids);
  });
  assert.deepEqual(
    broken,
    [],
    `These links broke:
${broken.join("\n")}
- Reworded heading: keep its old id, as in "## New wording {#old-id}".
- Renamed or moved page: add it to redirects.mjs.
- Removed on purpose, or never released: delete the line from published-links.txt.`,
  );
});

test("published-links.txt lists every page and section", built, () => {
  const missing = currentLinks(readPages()).filter((link) => !publishedLinks.includes(link));
  assert.deepEqual(
    missing,
    [],
    `Run "pnpm --filter sentry-cli-docs run record-links" to protect these new links:\n${missing.join("\n")}`,
  );
});
