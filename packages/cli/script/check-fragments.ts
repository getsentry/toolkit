/**
 * Validate doc fragment files.
 *
 * Ensures fragment files stay consistent with the CLI route tree:
 *   1. Every route has a corresponding fragment file (+ index.md)
 *   2. Every fragment file corresponds to an existing route (or is index.md)
 *   3. Fragment files don't accidentally contain frontmatter or the generated marker
 *   4. Top-level fragments (e.g., configuration.md) exist
 *   5. Fragment content covers all subcommands in a route (errors with
 *      --strict, which `pnpm run check:fragments` passes). A command is
 *      covered by its own docs.examples, a workflow example step that runs
 *      it, or a mention in the fragment
 *   6. Fragments don't contain Examples sections (examples belong in docs.examples)
 *   7. Fragment shell code blocks don't run `sentry` commands unless marked
 *      with `<!-- allow-commands: <reason> -->` (see fragment-commands.ts)
 *   8. Fragments don't repeat a command's description, which the page shows
 *
 * Usage:
 *   pnpm ts script/check-fragments.ts            # Warnings for missing subcommands
 *   pnpm ts script/check-fragments.ts --strict   # Errors for missing subcommands
 */

import { readdirSync } from "node:fs";
import { access, readFile } from "node:fs/promises";
import type { RouteInfo, RouteMap } from "../src/lib/introspect.js";
import { findFragmentCommandIssues } from "./fragment-commands.js";
import { writeRouteTreeStubs } from "./lib/route-tree-stubs.js";
import { markdownHeadings } from "./markdown.js";
import { DOCS_FRAGMENTS } from "./paths.js";
import { logger } from "../src/lib/logger.js";
import { mapBounded } from "../src/lib/fan-out.js";
import { CONCURRENCY_LIMIT } from "../src/lib/scan/constants.js";

await writeRouteTreeStubs();

const { routes } = await import("../src/app.js");
const { extractAllRoutes } = await import("../src/lib/introspect.js");
const { commandDescriptions, findRepeatedText } =
  await import("./command-descriptions.js");

const FRAGMENTS_DIR = `${DOCS_FRAGMENTS}/commands`;
const GENERATED_END_MARKER = "<!-- GENERATED:END -->";

/** Routes that don't have doc pages (and therefore no fragments) */
const SKIP_ROUTES = new Set(["help"]);

const MD_EXTENSION_RE = /\.md$/;

const isStrict = process.argv.includes("--strict");

const routeMap = routes as unknown as RouteMap;
const allRoutes = extractAllRoutes(routeMap).filter(
  (r) => !SKIP_ROUTES.has(r.name),
);
const descriptions = commandDescriptions(routeMap);
const routeNames = new Set(allRoutes.map((r) => r.name));

// Expected fragment files: one per route + index
const expectedFragments = new Set([...routeNames, "index"]);

let fragmentFiles: string[];
try {
  fragmentFiles = readdirSync(FRAGMENTS_DIR).filter((f) =>
    MD_EXTENSION_RE.test(f),
  );
} catch {
  logger.error(`Fragment directory not found: ${FRAGMENTS_DIR}`);
  process.exit(1);
}

const actualFragments = new Set(
  fragmentFiles.map((f) => f.replace(MD_EXTENSION_RE, "")),
);

const errors: string[] = [];

// Check 1: Every route has a fragment
for (const name of expectedFragments) {
  if (!actualFragments.has(name)) {
    errors.push(
      `Missing fragment: ${FRAGMENTS_DIR}/${name}.md (route "${name}" exists but has no fragment file)`,
    );
  }
}

// Check 2: Every fragment corresponds to a route
for (const name of actualFragments) {
  if (!expectedFragments.has(name)) {
    errors.push(
      `Stale fragment: ${FRAGMENTS_DIR}/${name}.md (no matching route found — delete it or add the route)`,
    );
  }
}

/** Matches heading text that starts an Examples section. */
const EXAMPLES_HEADING_RE = /^examples?\b/i;

// Check 3: Fragment content validation
for (const { file, content } of await mapBounded(
  fragmentFiles,
  async (file) => ({
    file,
    content: await readFile(`${FRAGMENTS_DIR}/${file}`, "utf-8"),
  }),
  CONCURRENCY_LIMIT,
)) {
  if (content.includes("---\ntitle:") || content.startsWith("---\n")) {
    errors.push(
      `Fragment contains frontmatter: ${FRAGMENTS_DIR}/${file} (fragments should only contain custom content, not YAML frontmatter)`,
    );
  }

  if (content.includes(GENERATED_END_MARKER)) {
    errors.push(
      `Fragment contains generated marker: ${FRAGMENTS_DIR}/${file} (the "${GENERATED_END_MARKER}" marker should not appear in fragment files)`,
    );
  }

  if (
    markdownHeadings(content).some(({ text }) =>
      EXAMPLES_HEADING_RE.test(text.trim()),
    )
  ) {
    errors.push(
      `Fragment contains an Examples section: ${FRAGMENTS_DIR}/${file} (move command examples to the command's docs.examples metadata so they appear in help, generated docs, and skills)`,
    );
  }

  for (const { line, message } of findFragmentCommandIssues(content)) {
    errors.push(`${FRAGMENTS_DIR}/${file}:${line}: ${message}`);
  }

  const route = allRoutes.find(({ name }) => `${name}.md` === file);
  for (const cmd of route?.commands ?? []) {
    const description = descriptions.get(cmd.path) ?? "";
    for (const repeated of findRepeatedText(content, description)) {
      errors.push(
        `${FRAGMENTS_DIR}/${file}: "${repeated}" repeats the fullDescription of \`${cmd.path}\`, which the page shows; keep it in one place`,
      );
    }
  }
}

// ---------------------------------------------------------------------------
// Check 4: Top-level fragments (non-command generated pages)
// ---------------------------------------------------------------------------

const TOP_LEVEL_FRAGMENTS_DIR = DOCS_FRAGMENTS;

/** Top-level fragment files that must exist (for generated doc pages) */
const REQUIRED_TOP_LEVEL_FRAGMENTS = ["configuration"];

const requiredFragmentsExist = await Promise.all(
  REQUIRED_TOP_LEVEL_FRAGMENTS.map((name) =>
    access(`${TOP_LEVEL_FRAGMENTS_DIR}/${name}.md`).then(
      () => true,
      () => false,
    ),
  ),
);
for (const [index, name] of REQUIRED_TOP_LEVEL_FRAGMENTS.entries()) {
  const path = `${TOP_LEVEL_FRAGMENTS_DIR}/${name}.md`;
  if (!requiredFragmentsExist[index]) {
    errors.push(
      `Missing top-level fragment: ${path} (required for generated ${name}.md page)`,
    );
  }
}

// ---------------------------------------------------------------------------
// Check 5: Subcommand coverage in fragment content
// ---------------------------------------------------------------------------

const warnings: string[] = [];

/**
 * Check whether a fragment mentions a specific subcommand.
 *
 * Looks for either:
 *   1. A full CLI reference: `sentry <route> <subcommand>` anywhere in the text
 *   2. A markdown heading containing the leaf subcommand name (outside code blocks)
 *
 * For default commands (e.g., `sentry local serve` where `serve` is the
 * default), also accepts `sentry <route>` without the subcommand — since
 * users invoke the default command that way.
 */
function fragmentMentionsSubcommand(
  content: string,
  routeName: string,
  command: { path: string },
  isDefaultCommand: boolean,
): boolean {
  // Extract the subcommand portion after "sentry <route>"
  const subPath = command.path.slice(`sentry ${routeName} `.length);
  const leaf = subPath.split(" ").at(-1) ?? subPath;
  const fullCliRef = command.path; // e.g. "sentry dashboard revisions"

  const lower = content.toLowerCase();

  // Check 1: Full CLI reference anywhere (code blocks, backticks, prose)
  if (lower.includes(fullCliRef.toLowerCase())) {
    return true;
  }

  // Check 2: For default commands, bare `sentry <route>` (not followed by a subcommand) counts.
  // Use a regex with word boundary to avoid matching `sentry issue events` as `sentry issue`.
  if (isDefaultCommand) {
    const bareRouteRe = new RegExp(
      `sentry\\s+${routeName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:\\s*$|[^\\w-])`,
      "im",
    );
    if (bareRouteRe.test(lower)) {
      return true;
    }
  }

  // Check 3: Heading (levels 1-4, outside code blocks) that mentions the leaf name
  const escapedLeaf = leaf.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const leafRe = new RegExp(`\\b${escapedLeaf}\\b`, "i");
  return markdownHeadings(content).some(
    ({ depth, text }) => depth <= 4 && leafRe.test(text),
  );
}

/**
 * Build a map of route name → RouteInfo for routes with multiple subcommands.
 * Standalone commands (single command matching `sentry <name>`) are skipped
 * since there's nothing to check — the fragment covers the whole command.
 */
function getMultiCommandRoutes(): Map<string, RouteInfo> {
  const result = new Map<string, RouteInfo>();
  for (const route of allRoutes) {
    // Skip standalone commands (only one command, path = "sentry <name>")
    if (
      route.commands.length <= 1 &&
      route.commands[0]?.path === `sentry ${route.name}`
    ) {
      continue;
    }
    result.set(route.name, route);
  }
  return result;
}

/**
 * Given a route map target, find the name of its default command (if any).
 * Compares the default command object reference against all subcommand entries.
 */
function findDefaultInRouteMap(target: RouteMap): string | undefined {
  if (!target.getDefaultCommand) {
    return;
  }
  const defaultCmd = target.getDefaultCommand();
  if (!defaultCmd) {
    return;
  }
  for (const sub of target.getAllEntries()) {
    if (sub.target === defaultCmd) {
      return sub.name.original;
    }
  }
  return;
}

/**
 * Extract the default command name for a route by inspecting the Stricli route map.
 * Returns the default command name (e.g., "serve" for `local`) or undefined.
 */
function getDefaultCommandName(routeName: string): string | undefined {
  for (const entry of routeMap.getAllEntries()) {
    if (entry.name.original !== routeName) {
      continue;
    }
    return findDefaultInRouteMap(entry.target as RouteMap);
  }
  return;
}

const multiCommandRoutes = getMultiCommandRoutes();

const multiCommandFragments = await mapBounded(
  multiCommandRoutes,
  async ([routeName, route]) => ({
    routeName,
    route,
    fragmentPath: `${FRAGMENTS_DIR}/${routeName}.md`,
    // A missing fragment is already caught by Check 1.
    content: await readFile(`${FRAGMENTS_DIR}/${routeName}.md`, "utf-8").catch(
      () => undefined,
    ),
  }),
  CONCURRENCY_LIMIT,
);

for (const {
  routeName,
  route,
  fragmentPath,
  content,
} of multiCommandFragments) {
  if (content === undefined) {
    continue;
  }

  const defaultCmd = getDefaultCommandName(routeName);

  // Workflow examples (multi-step `docs.examples`) document every command
  // they run, not only the command that owns them.
  const exampleSteps = route.commands.flatMap((cmd) =>
    cmd.examples.flatMap((example) =>
      example.split("\n").filter((line) => !line.startsWith("#")),
    ),
  );
  const runByExample = (path: string) =>
    exampleSteps.some((step) => step === path || step.startsWith(`${path} `));

  const missing: string[] = [];
  for (const cmd of route.commands) {
    if (cmd.examples.length > 0 || runByExample(cmd.path)) {
      continue;
    }
    const sub = cmd.path.slice(`sentry ${routeName} `.length);
    const leaf = sub.split(" ").at(-1) ?? sub;
    const isDefault = leaf === defaultCmd;
    if (!fragmentMentionsSubcommand(content, routeName, cmd, isDefault)) {
      missing.push(sub);
    }
  }

  if (missing.length > 0) {
    const msg =
      `Fragment missing subcommand coverage: ${fragmentPath}\n` +
      `    Not documented: ${missing.join(", ")}\n` +
      `    Hint: add docs.examples to each command, or mention it in a heading or prose (e.g., "sentry ${routeName} ${missing[0]}")`;
    if (isStrict) {
      errors.push(msg);
    } else {
      warnings.push(msg);
    }
  }
}

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

if (warnings.length > 0) {
  logger.warn(
    [
      `${warnings.length} subcommand coverage warning(s)${isStrict ? " (treated as errors with --strict)" : ""}:\n`,
      ...warnings.map((w) => `  ⚠ ${w}`),
    ].join("\n"),
  );
}

if (errors.length > 0) {
  logger.error(
    [
      `Found ${errors.length} fragment validation error(s):\n`,
      ...errors.map((err) => `  ✗ ${err}`),
    ].join("\n"),
  );
  process.exit(1);
}

logger.success(
  `All ${actualFragments.size} command fragment files valid (${routeNames.size} routes + index)`,
);
logger.success(
  `All ${REQUIRED_TOP_LEVEL_FRAGMENTS.length} top-level fragment(s) valid`,
);
