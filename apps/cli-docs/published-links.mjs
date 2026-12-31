// published-links.txt lists every page and section that the site has had, so that
// test/links.test.mjs fails when a change breaks a link from another site.
// Usage, after a build: node published-links.mjs (adds the new ones to the list)
import { globSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { redirects } from "./redirects.mjs";

const DIST = fileURLToPath(new URL("./dist", import.meta.url));
const LIST = new URL("./published-links.txt", import.meta.url);

export const publishedLinks = readFileSync(LIST, "utf8").split("\n").filter(Boolean);

/** Reads the built documentation pages as a map of path, such as "/features/", to HTML. */
export function readPages() {
  const files = globSync("**/index.html", { cwd: DIST });
  return new Map(
    files
      .map((file) => [`/${file.slice(0, -"index.html".length)}`, readFileSync(`${DIST}/${file}`, "utf8")])
      // Not Astro's redirect pages, or the install scripts' source.
      .filter(([path, html]) => !html.includes('http-equiv="refresh"') && !path.startsWith("/install-source/")),
  );
}

/** The pages and sections that the built site has now. */
export function currentLinks(pages) {
  const sections = [...pages].flatMap(([path, html]) => [
    path,
    ...Array.from(html.matchAll(/<h[2-6] id="([^"]+)"/g), ([, id]) => `${path}#${id}`),
  ]);
  return [...sections, ...Object.keys(redirects).map((path) => `${path}/`)].filter(
    (link) => !link.endsWith("#starlight__on-this-page"),
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const links = new Set([...publishedLinks, ...currentLinks(readPages())]);
  writeFileSync(LIST, `${[...links].sort().join("\n")}\n`);
}
