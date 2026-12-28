import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import test from "node:test";

const component = readFileSync(fileURLToPath(new URL("../src/components/RedirectBanner.astro", import.meta.url)), "utf8");
const script = component.match(/<script is:inline>([\s\S]*?)<\/script>/)?.[1];
assert.ok(script, "RedirectBanner must include its inline script");

function load(href) {
  const inserted = [];
  const replaced = [];
  const banner = { content: "banner" };
  const document = {
    querySelector: (selector) => (selector === "main" ? { before: (node) => inserted.push(node) } : null),
    getElementById: (id) => (id === "redirect-banner" ? banner : null),
  };
  const history = { state: { page: 1 }, replaceState: (...args) => replaced.push(args) };
  runInNewContext(script, { URL, document, history, window: { location: { href } } });
  return { inserted, replaced };
}

test("a docs.sentry.io redirect shows the banner and drops only its param from the address", () => {
  const { inserted, replaced } = load("https://cli.sentry.dev/getting-started/?from=sentry-docs&x=1#install-script");

  assert.deepEqual(inserted, ["banner"]);
  assert.deepEqual(replaced, [[{ page: 1 }, "", "/getting-started/?x=1#install-script"]]);
});

test("other visits leave the page and the address alone", () => {
  for (const href of ["https://cli.sentry.dev/getting-started/", "https://cli.sentry.dev/?from=elsewhere"]) {
    const { inserted, replaced } = load(href);

    assert.deepEqual(inserted, [], href);
    assert.deepEqual(replaced, [], href);
  }
});
