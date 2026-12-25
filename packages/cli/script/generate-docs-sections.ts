/**
 * Generate Documentation Sections (Marker-Based)
 *
 * Injects auto-generated content into hand-written documentation files
 * between <!-- GENERATED:START name --> and <!-- GENERATED:END name --> markers.
 *
 * Sections:
 *   - contributing.md:  project structure tree, dev prerequisites
 *   - DEVELOPMENT.md:   OAuth scopes, env var table
 *   - self-hosted.md:   OAuth scopes, env var table
 *   - README.md:        dev prerequisites, library prerequisites, dev scripts
 *   - getting-started.mdx: platform support table
 *   - agent-guidance.md: destructive commands (from `destructive` commands)
 *   - agentic-usage.md: detected agents (from AGENT_DISPLAY_NAMES)
 *   - commands/index.md fragment, CONTRIBUTING.md: target syntax (from the
 *     `@form` lines in grammar/org-project-target.pegjs)
 *   - plugins/README.md: skill file layout (paths checked on disk)
 *   - features.md: DSN-scanned extensions (from TEXT_EXTENSIONS), project
 *     alias examples (computed by buildOrgAwareAliases), and issue ID formats
 *     (from the `@form` lines in grammar/issue-argument.pegjs)
 *   - library-usage.md: `sdk.run()` sample (translated from command
 *     `docs.examples`)
 *   - commands/wizard.md fragment: every wizard question, by id (from
 *     `src/generated/wizard-questions.ts`)
 *
 * Unlike generate-command-docs.ts (which produces gitignored files from scratch),
 * this script edits committed files in-place between marker pairs.
 *
 * Usage:
 *   pnpm ts script/generate.ts docs-sections           # Generate (write)
 *   pnpm ts script/generate.ts docs-sections --check   # Dry-run, exit 1 if stale
 */

import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import peggy from "peggy";
import { DOCS_CONTENT, DOCS_FRAGMENTS } from "./paths.js";
import { shellCommands } from "./shell-words.js";

import { routes } from "../src/app.js";
import { parse as parseIssueSyntax } from "../src/generated/issue-argument-grammar.js";
import { buildOrgAwareAliases } from "../src/lib/alias.js";
import { parseSelector } from "../src/lib/arg-parsing.js";
import { exampleSteps } from "../src/lib/command-example.js";
import { WIZARD_QUESTIONS } from "../src/generated/wizard-questions.js";
import { AGENT_DISPLAY_NAMES } from "../src/lib/detect-agent.js";
import { ENV_VAR_REGISTRY, type EnvVarEntry } from "../src/lib/env-registry.js";
import {
  type Command,
  extractAllRoutes,
  isCommand,
  isRouteMap,
  type RouteInfo,
  type RouteMap,
} from "../src/lib/introspect.js";
import { parseIssueArgument } from "../src/lib/issue-arguments.js";
import { OAUTH_SCOPES } from "../src/lib/oauth.js";
import { TEXT_EXTENSIONS } from "../src/lib/scan/constants.js";
import { logger } from "../src/lib/logger.js";

const pkg = JSON.parse(await readFile("package.json", "utf-8"));
const TARGET_GRAMMAR = "grammar/org-project-target.pegjs";
const targetGrammar = await readFile(TARGET_GRAMMAR, "utf-8");
const ISSUE_GRAMMAR = "grammar/issue-argument.pegjs";
const issueGrammar = await readFile(ISSUE_GRAMMAR, "utf-8");
const workspace = JSON.parse(await readFile("../../package.json", "utf-8"));

const routeMap = routes as unknown as RouteMap;

// ---------------------------------------------------------------------------
// Marker Replacement
// ---------------------------------------------------------------------------

/**
 * Supported marker comment styles.
 * HTML: `&lt;!-- GENERATED:START name --&gt;` (for .md files)
 * MDX:  JSX comment `GENERATED:START name` (for .mdx files)
 */
type MarkerStyle = "html" | "mdx";

function markerTags(
  sectionName: string,
  style: MarkerStyle,
): { startTag: string; endTag: string } {
  if (style === "mdx") {
    return {
      startTag: `{/* GENERATED:START ${sectionName} */}`,
      endTag: `{/* GENERATED:END ${sectionName} */}`,
    };
  }
  return {
    startTag: `<!-- GENERATED:START ${sectionName} -->`,
    endTag: `<!-- GENERATED:END ${sectionName} -->`,
  };
}

/**
 * Replace content between named marker pairs in a string.
 *
 * Expects exactly one pair of markers:
 *   <!-- GENERATED:START sectionName -->
 *   ...content to replace...
 *   <!-- GENERATED:END sectionName -->
 *
 * Returns the string with the content between markers replaced by `generated`.
 * Throws if markers are missing or out of order.
 */
function replaceMarkerSection(
  content: string,
  sectionName: string,
  generated: string,
  style: MarkerStyle = "html",
): string {
  const { startTag, endTag } = markerTags(sectionName, style);

  const startIdx = content.indexOf(startTag);
  const endIdx = content.indexOf(endTag);

  if (startIdx === -1 || endIdx === -1) {
    throw new Error(
      `Missing markers for section "${sectionName}": ` +
        `start=${startIdx !== -1}, end=${endIdx !== -1}`,
    );
  }
  if (startIdx > endIdx) {
    throw new Error(`Markers out of order for section "${sectionName}"`);
  }

  const before = content.slice(0, startIdx + startTag.length);
  const after = content.slice(endIdx);
  const sep = style === "mdx" ? "\n\n" : "\n";
  return `${before}${sep}${generated}${sep}${after}`;
}

// ---------------------------------------------------------------------------
// Section: Project Structure (contributing.md)
// ---------------------------------------------------------------------------

/** Routes that are excluded from documentation pages and the project tree */
const SKIP_ROUTES = new Set(["help"]);

/**
 * Determine if a route is a standalone command (not a group with subcommands).
 * Standalone commands live as .ts files directly in src/commands/,
 * while groups are subdirectories.
 */
function isStandaloneCommand(route: RouteInfo): boolean {
  return (
    route.commands.length === 1 &&
    route.commands[0]?.path === `sentry ${route.name}`
  );
}

/**
 * Get subcommand names for a route group (e.g., "list, view, create").
 * Extracts the last path segment from each command's path, deduplicated
 * and sorted (nested routes like `issues` / `metrics` would otherwise repeat
 * the same subcommand list twice, e.g. for `alert/`).
 */
function getSubcommandLabel(route: RouteInfo): string {
  const raw = route.commands.map((cmd) => {
    const parts = cmd.path.split(" ");
    return parts.at(-1) ?? route.name;
  });
  return [...new Set(raw)].sort((a, b) => a.localeCompare(b)).join(", ");
}

/**
 * Generate the project structure tree for contributing.md.
 *
 * Combines static entries (bin.ts, app.ts, etc.) with dynamic
 * command directories/files extracted from the route tree.
 */
function generateProjectStructure(allRoutes: RouteInfo[]): string {
  const lines: string[] = [];
  lines.push("```");
  lines.push("toolkit/");
  lines.push("├── packages/");
  lines.push("│   └── cli/");
  lines.push("│       ├── src/");
  lines.push("│       │   ├── bin.ts          # Entry point");
  lines.push("│       │   ├── app.ts          # Stricli application setup");
  lines.push("│       │   ├── context.ts      # Dependency injection context");
  lines.push("│       │   ├── commands/       # CLI commands");

  // Separate routes into groups (directories) and standalone (files)
  const groups: RouteInfo[] = [];
  const standalones: RouteInfo[] = [];
  for (const route of allRoutes) {
    if (SKIP_ROUTES.has(route.name)) {
      continue;
    }
    if (isStandaloneCommand(route)) {
      standalones.push(route);
    } else {
      groups.push(route);
    }
  }

  // Sort both alphabetically
  groups.sort((a, b) => a.name.localeCompare(b.name));
  standalones.sort((a, b) => a.name.localeCompare(b.name));

  // Render group directories (always use ├── since standalones follow)
  for (const route of groups) {
    const subcmds = getSubcommandLabel(route);
    lines.push(
      `│       │   │   ├── ${`${route.name}/`.padEnd(13)}# ${subcmds}`,
    );
  }

  // Combine standalone commands with help.ts (which is in SKIP_ROUTES
  // for doc generation but still exists in the filesystem).
  // Add help before sorting so it lands in correct alphabetical position.
  const allStandaloneEntries: { name: string; brief: string }[] =
    standalones.map((r) => ({
      name: r.name,
      brief: r.commands[0]?.brief ?? "",
    }));
  allStandaloneEntries.push({ name: "help", brief: "Help command" });
  allStandaloneEntries.sort((a, b) => a.name.localeCompare(b.name));

  // Render standalone command files
  for (const [i, entry] of allStandaloneEntries.entries()) {
    const isLast = i === allStandaloneEntries.length - 1;
    const prefix = isLast ? "└──" : "├──";
    lines.push(
      `│       │   │   ${prefix} ${`${entry.name}.ts`.padEnd(13)}# ${entry.brief}`,
    );
  }

  lines.push("│       │   ├── lib/            # Shared utilities");
  lines.push(
    "│       │   └── types/          # TypeScript types and Valibot schemas",
  );
  lines.push(
    "│       ├── test/               # Test files (mirrors src/ structure)",
  );
  lines.push("│       ├── script/             # Build and utility scripts");
  lines.push("│       └── plugins/            # Agent skill files");
  lines.push("└── apps/");
  lines.push(
    "    └── cli-docs/             # Documentation site (Astro + Starlight)",
  );
  lines.push("```");

  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Section: OAuth Scopes (DEVELOPMENT.md, self-hosted.md)
// ---------------------------------------------------------------------------

/**
 * Group OAuth scopes by resource prefix (the part before the colon).
 * Returns groups in insertion order.
 */
function groupScopesByResource(
  scopes: readonly string[],
): Map<string, string[]> {
  const groups = new Map<string, string[]>();
  for (const scope of scopes) {
    const [resource = scope] = scope.split(":");
    const existing = groups.get(resource);
    if (existing) {
      existing.push(scope);
    } else {
      groups.set(resource, [scope]);
    }
  }
  return groups;
}

/**
 * Generate scopes as a bullet list for DEVELOPMENT.md.
 * Groups by resource prefix, each group on one line.
 */
function generateScopesBulletList(scopes: readonly string[]): string {
  const grouped = groupScopesByResource(scopes);
  const lines: string[] = [];
  for (const scopeGroup of grouped.values()) {
    const formatted = scopeGroup.map((s) => `\`${s}\``).join(", ");
    lines.push(`  - ${formatted}`);
  }
  return lines.join("\n");
}

/**
 * Generate scopes as an inline comma-separated list for self-hosted.md.
 */
function generateScopesInline(scopes: readonly string[]): string {
  return scopes.map((s) => `\`${s}\``).join(", ");
}

// ---------------------------------------------------------------------------
// Section: Prerequisites (README.md, contributing.md)
// ---------------------------------------------------------------------------

const PNPM_VERSION_RE = /pnpm@(\d+\.\d+)/;
const SEMVER_RE = /(\d+\.\d+)/;

/**
 * Extract the pnpm major.minor version from the `packageManager` field.
 * `pnpm@10.11.0` → `10.11`
 *
 * Throws if `packageManager` doesn't match the expected format —
 * silent fallbacks caused stale Bun prerequisites after the Bun→Node migration.
 */
function extractPnpmVersion(): string {
  const pm: string = workspace.packageManager ?? "";
  const [, captured] = pm.match(PNPM_VERSION_RE) ?? [];
  if (captured === undefined) {
    throw new Error(
      `Cannot extract pnpm version from packageManager: "${pm}". ` +
        "Expected format: pnpm@X.Y.Z",
    );
  }
  return captured;
}

/**
 * Extract the Node.js minimum version from `engines.node`.
 * `>=22.15` → `22.15`
 *
 * Throws if `engines.node` is missing or doesn't contain a semver-like version.
 */
function extractNodeVersion(): string {
  const constraint: string | undefined = pkg.engines?.node;
  if (!constraint) {
    throw new Error("Missing engines.node in package.json");
  }
  const [, captured] = constraint.match(SEMVER_RE) ?? [];
  if (captured === undefined) {
    throw new Error(
      `Cannot extract Node.js version from engines.node: "${constraint}". ` +
        "Expected a semver-like version (e.g., >=22.15)",
    );
  }
  return captured;
}

/**
 * Extract the Node.js minimum version for *development* from
 * `devEngines.runtime.version`, falling back to `engines.node`.
 *
 * The published package supports a lower Node.js floor than local
 * development: consumers on older Node.js use a WASM SQLite driver,
 * but contributors run the sources directly (Node type stripping) against `node:sqlite`,
 * which requires Node.js 22.15+. This keeps the two floors independent.
 */
function extractDevNodeVersion(): string {
  const constraint: string | undefined =
    pkg.devEngines?.runtime?.version ?? pkg.engines?.node;
  if (!constraint) {
    throw new Error("Missing devEngines.runtime.version and engines.node");
  }
  const [, captured] = constraint.match(SEMVER_RE) ?? [];
  if (captured === undefined) {
    throw new Error(
      `Cannot extract dev Node.js version from "${constraint}". ` +
        "Expected a semver-like version (e.g., >=22.15)",
    );
  }
  return captured;
}

/** Generate dev prerequisite line for README.md. */
function generateDevPrereq(): string {
  return `- [Node.js](https://nodejs.org) v${extractDevNodeVersion()}+ and [pnpm](https://pnpm.io) v${extractPnpmVersion()}+`;
}

/** Generate dev prerequisite lines for contributing.md. */
function generateDevPrereqContributing(): string {
  return [
    `- [Node.js](https://nodejs.org) (v${extractDevNodeVersion()} or later)`,
    `- [pnpm](https://pnpm.io) (v${extractPnpmVersion()} or later)`,
  ].join("\n");
}

/** Generate the library-usage prerequisite line for README.md. */
function generateLibraryPrereq(): string {
  return `Use Sentry CLI programmatically in Node.js (≥${extractNodeVersion()}) without spawning a subprocess:`;
}

/** Generate dev prerequisite lines for DEVELOPMENT.md. */
function generateDevPrereqDevelopment(): string {
  return [
    `- [Node.js](https://nodejs.org/) v${extractDevNodeVersion()}+ installed`,
    `- [pnpm](https://pnpm.io/) v${extractPnpmVersion()}+ installed`,
  ].join("\n");
}

/** Generate build toolchain description for DEVELOPMENT.md. */
function generateBuildToolchain(): string {
  return [
    "Build the native binary (uses esbuild for bundling and fossilize for Node SEA packaging):",
    "",
    "```bash",
    "pnpm run build",
    "```",
  ].join("\n");
}

/** Generate build commands section for contributing.md. */
function generateBuildCommands(): string {
  return [
    "```bash",
    "# Build for current platform (uses esbuild + fossilize for Node SEA packaging)",
    "pnpm run build",
    "",
    "# Build for all platforms",
    "pnpm run build:all",
    "",
    "# Create npm bundle",
    "pnpm run bundle",
    "```",
  ].join("\n");
}

// ---------------------------------------------------------------------------
// Section: Dev Scripts (README.md)
// ---------------------------------------------------------------------------

/**
 * Generate the development scripts block for README.md.
 *
 * These are a curated subset of package.json scripts — not all scripts
 * are user-facing. The list is hardcoded because script descriptions
 * aren't machine-readable from package.json.
 */
function generateDevScripts(): string {
  const scripts: [string, string][] = [
    ["pnpm run build", "Build for current platform"],
    ["pnpm run typecheck", "Type checking"],
    ["pnpm run lint", "Check for issues"],
    ["pnpm run lint:fix", "Auto-fix issues"],
    ["pnpm run test:unit", "Run unit tests"],
    ["pnpm run test:e2e", "Run end-to-end tests"],
    ["pnpm run generate:docs", "Regenerate command docs and skills"],
  ];
  const maxCmd = Math.max(...scripts.map(([cmd]) => cmd.length));
  const lines = scripts.map(([cmd, desc]) => `${cmd.padEnd(maxCmd)} # ${desc}`);
  return `\`\`\`bash\n${lines.join("\n")}\n\`\`\``;
}

// ---------------------------------------------------------------------------
// Section: Env Var Tables (DEVELOPMENT.md, self-hosted.md)
// ---------------------------------------------------------------------------

/**
 * Generate the DEVELOPMENT.md env var table from registry entries
 * tagged with `devGuide`.
 */
function generateDevEnvVarsTable(): string {
  const entries = ENV_VAR_REGISTRY.filter(
    (e: EnvVarEntry) => e.devGuide !== undefined,
  );
  const lines: string[] = [
    "| Variable | Description | Default |",
    "|----------|-------------|---------|",
  ];
  for (const entry of entries) {
    const name = `\`${entry.name}\``;
    const desc = entry.devGuide ?? "";
    let defaultCol = "—";
    if (entry.name === "SENTRY_CLIENT_ID") {
      defaultCol = "Public sentry.io client ID";
    } else if (entry.defaultValue) {
      defaultCol = `\`${entry.defaultValue}\``;
    }
    lines.push(`| ${name} | ${desc} | ${defaultCol} |`);
  }
  return lines.join("\n");
}

/** Short descriptions for the self-hosted env var table, ordered for self-hosted context. */
const SELF_HOSTED_TABLE_ENTRIES: readonly [string, string][] = [
  [
    "SENTRY_HOST",
    "Base URL of your Sentry instance (takes precedence over `SENTRY_URL`)",
  ],
  ["SENTRY_URL", "Alias for `SENTRY_HOST`"],
  ["SENTRY_CLIENT_ID", "Client ID of your public OAuth application"],
  [
    "SENTRY_CUSTOM_HEADERS",
    "Custom HTTP headers for proxy/IAP (semicolon-separated `Name: Value` pairs)",
  ],
  ["SENTRY_FORCE_ENV_TOKEN", "Force env token over stored OAuth token"],
  ["SENTRY_ORG", "Default organization slug"],
  ["SENTRY_PROJECT", "Default project slug (supports `org/project` format)"],
  [
    "NODE_EXTRA_CA_CERTS",
    "Path to PEM file with additional CA certificates (for corporate proxies)",
  ],
];

/**
 * Generate the self-hosted.md env var table.
 *
 * Uses a curated order (URL vars first) rather than registry order,
 * but validates at generation time that every entry in the table
 * has `selfHosted: true` in the registry.
 */
function generateSelfHostedEnvVarsTable(): string {
  const selfHostedNames = new Set(
    ENV_VAR_REGISTRY.filter((e: EnvVarEntry) => e.selfHosted === true).map(
      (e: EnvVarEntry) => e.name,
    ),
  );
  for (const [name] of SELF_HOSTED_TABLE_ENTRIES) {
    if (!selfHostedNames.has(name)) {
      throw new Error(
        `Self-hosted table entry "${name}" is not tagged selfHosted in env-registry.ts`,
      );
    }
  }
  if (selfHostedNames.size !== SELF_HOSTED_TABLE_ENTRIES.length) {
    const missing = [...selfHostedNames].filter(
      (n) => !SELF_HOSTED_TABLE_ENTRIES.some(([name]) => name === n),
    );
    throw new Error(
      `Registry entries tagged selfHosted but missing from self-hosted table: ${missing.join(", ")}`,
    );
  }

  const lines: string[] = [
    "| Variable | Description |",
    "|----------|-------------|",
  ];
  for (const [name, desc] of SELF_HOSTED_TABLE_ENTRIES) {
    lines.push(`| \`${name}\` | ${desc} |`);
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Section: Platform Support (getting-started.mdx)
// ---------------------------------------------------------------------------

/**
 * Platform support table rows.
 *
 * Derived from ALL_TARGETS in script/build.ts. Update this when
 * adding or removing build targets.
 */
const PLATFORM_ROWS: readonly [string, string, string][] = [
  [
    "macOS",
    "x64, arm64 (Apple Silicon)",
    "macOS 13.5 or later. On older macOS, use <code>npm install -g sentry</code> with Node.js 22",
  ],
  [
    "Linux (glibc)",
    "x64, arm64",
    "glibc 2.28 or later: Debian 10, Ubuntu 20.04, RHEL 8, and most others. Older systems get the newest v3 (<code>sentry-cli</code> 3.x)",
  ],
  [
    "Linux (musl)",
    "x64, arm64",
    "Alpine: needs <code>bash</code> and <code>libstdc++</code>; the installer prints the exact <code>apk add</code> line",
  ],
  ["Windows", "x64, arm64", "Via PowerShell, Git Bash, MSYS2, or WSL"],
];

/** Generate the platform support table for getting-started.mdx. */
function generatePlatformSupport(): string {
  const lines: string[] = [
    "<table>",
    "  <thead>",
    "    <tr>",
    "      <th>OS</th>",
    "      <th>Architectures</th>",
    "      <th>Notes</th>",
    "    </tr>",
    "  </thead>",
    "  <tbody>",
  ];
  for (const [os, archs, notes] of PLATFORM_ROWS) {
    lines.push("    <tr>");
    lines.push(`      <td><strong>${os}</strong></td>`);
    lines.push(`      <td>${archs}</td>`);
    lines.push(`      <td>${notes}</td>`);
    lines.push("    </tr>");
  }
  lines.push("  </tbody>");
  lines.push("</table>");
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Section: Destructive Commands (agent-guidance.md)
// ---------------------------------------------------------------------------

const SENTRY_PREFIX_RE = /^sentry /;

/**
 * Generate the Safety Rules bullet that lists destructive commands.
 *
 * Commands opt in with `buildCommand({ destructive: true })`;
 * `buildDeleteCommand` sets it automatically, so new delete commands are
 * listed without touching the docs.
 */
function generateDestructiveCommands(allRoutes: RouteInfo[]): string {
  const names = allRoutes
    .flatMap((route) => route.commands)
    .filter((cmd) => cmd.destructive)
    .map((cmd) => cmd.path.replace(SENTRY_PREFIX_RE, ""))
    .sort((a, b) => a.localeCompare(b));
  if (names.length === 0) {
    throw new Error("No destructive commands found in the route tree");
  }
  const list = names.map((name) => `\`${name}\``).join(", ");
  return `- Always confirm with the user before running destructive commands: ${list}`;
}

// ---------------------------------------------------------------------------
// Section: Detected Agents (agentic-usage.md)
// ---------------------------------------------------------------------------

/** Generate the list of agents the CLI detects, from AGENT_DISPLAY_NAMES. */
function generateDetectedAgents(): string {
  const names: string[] = Object.values(AGENT_DISPLAY_NAMES);
  const last = names.pop();
  return `The CLI detects ${names.join(", ")}, and ${last}.`;
}

// ---------------------------------------------------------------------------
// Section: Wizard Questions (commands/wizard.md fragment)
// ---------------------------------------------------------------------------

/** What an answer of each kind looks like in `--answers`. */
const WIZARD_ANSWER_LABELS = {
  boolean: "`true` or `false`",
  choice: "one option",
  choices: "a list of options",
  text: "text",
} as const;

/**
 * Generate the table of every question the wizards ask, by id, with the
 * answer `--answers` takes, from the prompts' ids.
 */
function generateWizardQuestions(): string {
  const cell = (text: string) => text.replaceAll("|", "\\|");
  const rows = Object.entries(WIZARD_QUESTIONS).map(([id, spec]) => {
    const question: {
      answer: keyof typeof WIZARD_ANSWER_LABELS;
      question: string;
      values?: readonly (string | number | boolean)[];
    } = spec;
    const answer = question.values
      ? `${WIZARD_ANSWER_LABELS[question.answer]}: ${question.values.map((value) => `\`${JSON.stringify(value)}\``).join(", ")}`
      : WIZARD_ANSWER_LABELS[question.answer];
    return `| \`${id}\` | ${answer} | ${cell(question.question)} |`;
  });
  return ["| Id | Answer | Question |", "| --- | --- | --- |", ...rows].join(
    "\n",
  );
}

// ---------------------------------------------------------------------------
// Section: Target Syntax (commands/index.md fragment, CONTRIBUTING.md)
// ---------------------------------------------------------------------------

/** `// @form <text>` or `// @invalid`, in a grammar the docs are generated from. */
const GRAMMAR_ANNOTATION_RE = /^\s*\/\/ @(form|invalid)\b ?(.*)$/;
/** An indented `//` line continuing the annotation above it. */
const GRAMMAR_CONTINUATION_RE = /^\s*\/\/ {3}(\S.*)$/;
const COMMENT_LINE_RE = /^\s*\/\//;

/** One annotation; `start` and `end` are 1-based line numbers. */
type GrammarAnnotation = {
  start: number;
  end: number;
  kind: string;
  text: string;
};

/** Collect the `@form` and `@invalid` annotations of a grammar. */
function readGrammarAnnotations(lines: string[]): GrammarAnnotation[] {
  const annotations: GrammarAnnotation[] = [];
  for (const [index, line] of lines.entries()) {
    const annotation = GRAMMAR_ANNOTATION_RE.exec(line);
    const continuation = GRAMMAR_CONTINUATION_RE.exec(line);
    const previous = annotations.at(-1);
    if (annotation) {
      annotations.push({
        start: index + 1,
        end: index + 1,
        kind: annotation.at(1) ?? "",
        text: annotation.at(2) ?? "",
      });
    } else if (continuation && previous?.end === index) {
      previous.text += ` ${continuation[1]}`;
      previous.end = index + 1;
    }
  }
  return annotations;
}

/**
 * Generate the target syntax table from the `@form` lines in the target
 * grammar. Generation fails when an alternative of the `target` rule has no
 * `@form` or `@invalid` line in the comments right above it, so a new form
 * cannot ship undocumented.
 */
function generateTargetSyntax(): string {
  // Checkouts with CRLF line endings (Windows) must parse the same.
  const lines = targetGrammar.split(/\r?\n/);
  const annotations = readGrammarAnnotations(lines);

  const target = peggy.parser
    .parse(targetGrammar, {
      grammarSource: TARGET_GRAMMAR,
      reservedWords: peggy.RESERVED_WORDS,
    })
    .rules.find((rule) => rule.name === "target");
  if (target?.expression.type !== "choice") {
    throw new Error(
      `${TARGET_GRAMMAR}: expected a "target" rule with alternatives`,
    );
  }
  for (const alternative of target.expression.alternatives) {
    const line = alternative.location.start.line;
    let first = line;
    while (first > 1 && COMMENT_LINE_RE.test(lines[first - 2] ?? "")) {
      first -= 1;
    }
    if (!annotations.some((a) => a.start >= first && a.start < line)) {
      throw new Error(
        `${TARGET_GRAMMAR}:${line}: target alternative has no @form or @invalid line`,
      );
    }
  }

  const rows = ["| Target | Meaning |", "|--------|---------|"];
  for (const { start, kind, text } of annotations) {
    if (kind !== "form") {
      continue;
    }
    const [syntax, meaning] = text.split(" — ");
    if (!(syntax && meaning)) {
      throw new Error(
        `${TARGET_GRAMMAR}:${start}: expected "@form <syntax> — <meaning>"`,
      );
    }
    rows.push(`| ${syntax} | ${meaning} |`);
  }
  return rows.join("\n");
}

// ---------------------------------------------------------------------------
// Section: Issue ID Formats (features.md)
// ---------------------------------------------------------------------------

/** `<form> <syntax> <example> — <meaning>`, the text of an issue `@form`. */
const ISSUE_FORM_RE = /^([a-z-]+) (`[^`]+`) (`[^`]+`) — (.+)$/;
/** A `form` the issue grammar returns. */
const ISSUE_GRAMMAR_FORM_RE = /\bform: "([a-z-]+)"/g;

/**
 * The `form` of an issue argument: the grammar's, or `url` or `search` for
 * the arguments taken apart before the grammar.
 *
 * @throws {ValidationError} When the argument is malformed
 */
function issueFormOf(argument: string): string {
  const { parsed, baseUrl } = parseIssueArgument(argument);
  if (baseUrl) {
    return "url";
  }
  if (parsed.type === "search") {
    return "search";
  }
  return parseIssueSyntax(argument, {
    isSelector: (value) => parseSelector(value) !== undefined,
  }).form;
}

/**
 * Generate the issue ID formats table from the `@form` lines in the issue
 * grammar. Generation fails when an example does not parse to the form its
 * line names, or a form the grammar returns has no `@form` line, so the
 * table cannot drift from the parser.
 */
function generateIssueIdFormats(): string {
  const rows = [
    "| Format | Example | Meaning |",
    "|--------|---------|---------|",
  ];
  const documented = new Set<string>();
  for (const { start, kind, text } of readGrammarAnnotations(
    issueGrammar.split(/\r?\n/),
  )) {
    if (kind !== "form") {
      continue;
    }
    const [, form = "", syntax, example = "", meaning] =
      ISSUE_FORM_RE.exec(text) ?? [];
    if (!(syntax && meaning)) {
      throw new Error(
        `${ISSUE_GRAMMAR}:${start}: expected "@form <form> \`<syntax>\` \`<example>\` — <meaning>"`,
      );
    }
    let parsedForm: string;
    try {
      parsedForm = issueFormOf(example.slice(1, -1));
    } catch (error) {
      throw new Error(`${ISSUE_GRAMMAR}:${start}: ${example} does not parse`, {
        cause: error,
      });
    }
    if (parsedForm !== form) {
      throw new Error(
        `${ISSUE_GRAMMAR}:${start}: ${example} parses as "${parsedForm}", not "${form}"`,
      );
    }
    documented.add(form);
    rows.push(`| ${syntax} | ${example} | ${meaning} |`);
  }
  for (const [, form = ""] of issueGrammar.matchAll(ISSUE_GRAMMAR_FORM_RE)) {
    if (form !== "invalid" && !documented.has(form)) {
      throw new Error(`${ISSUE_GRAMMAR}: form "${form}" has no @form line`);
    }
  }
  return rows.join("\n");
}

// ---------------------------------------------------------------------------
// Section: Skill File Layout (plugins/README.md)
// ---------------------------------------------------------------------------

/**
 * Skill-related paths under `packages/cli/`, in tree order. Generation fails
 * when one no longer exists, so the README cannot describe a stale layout.
 */
const SKILL_LAYOUT: readonly [path: string, note: string][] = [
  [".claude-plugin/marketplace.json", "Marketplace manifest"],
  [".cursor/skills/sentry-cli/SKILL.md", "Symlink to the plugin skill"],
  [".cursor/skills/sentry-cli/references", "Symlink to the plugin references"],
  ["plugins/README.md", "This file"],
  ["plugins/sentry-cli/.claude-plugin/plugin.json", "Plugin manifest"],
  ["plugins/sentry-cli/README.md", "Plugin directory listing"],
  [
    "plugins/sentry-cli/skills/sentry-cli/SKILL.md",
    "CLI usage skill (generated)",
  ],
  [
    "plugins/sentry-cli/skills/sentry-cli/references",
    "One file per command group (generated)",
  ],
  ["script/generate-skill.ts", "Generates SKILL.md and references/"],
];

/** Render {@link SKILL_LAYOUT} as an annotated path list. */
function generateSkillLayout(): string {
  const missing = SKILL_LAYOUT.filter(([path]) => !existsSync(path));
  if (missing.length > 0) {
    throw new Error(
      `plugins/README.md layout lists missing paths: ${missing.map(([p]) => p).join(", ")}`,
    );
  }
  const paths = SKILL_LAYOUT.map(([path]) => `packages/cli/${path}`);
  const width = Math.max(...paths.map((p) => p.length));
  const rows = SKILL_LAYOUT.map(
    ([, note], i) => `${paths[i]?.padEnd(width)}  # ${note}`,
  );
  return ["```", ...rows, "```"].join("\n");
}

// ---------------------------------------------------------------------------
// Section: DSN-Scanned Extensions (features.md)
// ---------------------------------------------------------------------------

/**
 * Language family labels for {@link TEXT_EXTENSIONS}. Generation fails when an
 * extension is scanned but unlisted here, or listed here but not scanned, so
 * the features page can't drift from the scanner.
 */
const DSN_EXTENSION_FAMILIES: [string, string[]][] = [
  [
    "JavaScript/TypeScript",
    [".js", ".ts", ".jsx", ".tsx", ".mjs", ".cjs", ".astro", ".vue", ".svelte"],
  ],
  ["Python", [".py"]],
  ["Go", [".go"]],
  [
    "JVM (Java, Kotlin, Scala, Groovy)",
    [".java", ".kt", ".kts", ".scala", ".groovy"],
  ],
  [".NET (C#, F#, VB)", [".cs", ".fs", ".vb"]],
  ["Ruby", [".rb", ".erb"]],
  ["PHP", [".php"]],
  ["Swift/Objective-C", [".swift", ".m", ".mm"]],
  ["Rust", [".rs"]],
  ["Dart/Flutter", [".dart"]],
  ["Elixir/Erlang", [".ex", ".exs", ".erl"]],
  ["Lua", [".lua"]],
  [
    "Config files",
    [".json", ".yaml", ".yml", ".toml", ".xml", ".properties", ".config"],
  ],
];

/** Generate the scanned-extension table, checked against TEXT_EXTENSIONS. */
function generateDsnExtensions(): string {
  const listed = DSN_EXTENSION_FAMILIES.flatMap(([, exts]) => exts);
  const unlisted = [...TEXT_EXTENSIONS].filter((ext) => !listed.includes(ext));
  const unscanned = listed.filter((ext) => !TEXT_EXTENSIONS.has(ext));
  if (unlisted.length > 0 || unscanned.length > 0) {
    throw new Error(
      "DSN_EXTENSION_FAMILIES is out of sync with TEXT_EXTENSIONS: " +
        `unlisted ${unlisted.join(", ") || "none"}; ` +
        `not scanned ${unscanned.join(", ") || "none"}`,
    );
  }
  const rows = DSN_EXTENSION_FAMILIES.map(
    ([family, exts]) =>
      `| ${family} | ${exts.map((ext) => `\`${ext}\``).join(", ")} |`,
  );
  return [
    "| Language Family | File Extensions |",
    "|----------------|-----------------|",
    ...rows,
  ].join("\n");
}

// ---------------------------------------------------------------------------
// Section: Project Alias Examples (features.md)
// ---------------------------------------------------------------------------

type AliasPair = { org: string; project: string };

/** Render the aliases the CLI generates for `pairs` as a Markdown table. */
function generateAliasTable(
  header: string,
  pairs: AliasPair[],
  label: (pair: AliasPair) => string,
): string {
  const { aliasMap } = buildOrgAwareAliases(pairs);
  const rows = pairs.map((pair) => {
    const alias = aliasMap.get(`${pair.org}/${pair.project}`);
    if (!alias) {
      throw new Error(`No alias generated for ${pair.org}/${pair.project}`);
    }
    return `| \`${label(pair)}\` | \`${alias}\` |`;
  });
  return [`| ${header} | Alias |`, "|---|---|", ...rows].join("\n");
}

const projectSlug = (pair: AliasPair) => pair.project;
const orgProject = (pair: AliasPair) => `${pair.org}/${pair.project}`;
const inOrg = (org: string, projects: string[]): AliasPair[] =>
  projects.map((project) => ({ org, project }));

// ---------------------------------------------------------------------------
// Section: sdk.run() Examples (library-usage.md)
// ---------------------------------------------------------------------------

/** The command at `path` in the route tree, e.g. `["issue", "list"]`. */
function commandAt(path: string[]): Command {
  let target: unknown = routeMap;
  for (const name of path) {
    target = isRouteMap(target)
      ? target.getAllEntries().find((e) => e.name.original === name)?.target
      : undefined;
  }
  if (!isCommand(target)) {
    throw new Error(
      `sdk-run-examples: no command \`sentry ${path.join(" ")}\``,
    );
  }
  return target;
}

/**
 * Translate the first single-step example of `path` that passes a flag into
 * an `sdk.run(…)` statement, so the library docs show an invocation the CLI
 * already documents and checks.
 */
function sdkRunStatement(path: string[], variable: string): string {
  for (const example of commandAt(path).__examples ?? []) {
    const steps = exampleSteps(example, "sentry");
    const commands = steps.length === 1 ? shellCommands(steps[0] ?? "") : [];
    const words = commands.length === 1 ? (commands[0] ?? []) : [];
    if (words[0] === "sentry" && words.some((w) => w.startsWith("-"))) {
      const argv = words.slice(1).map((w) => JSON.stringify(w));
      return [
        `// ${example.description}`,
        `const ${variable} = await sdk.run(${argv.join(", ")});`,
      ].join("\n");
    }
  }
  throw new Error(
    `sdk-run-examples: \`sentry ${path.join(" ")}\` has no single-step example with a flag`,
  );
}

function generateSdkRunExamples(): string {
  return [
    "```typescript",
    "// Run any CLI command — returns parsed JSON by default",
    'const version = await sdk.run("--version");',
    sdkRunStatement(["issue", "list"], "issues"),
    "// Help text for a command group",
    'const help = await sdk.run("help", "issue");',
    "```",
  ].join("\n");
}

// ---------------------------------------------------------------------------
// Section Definitions
// ---------------------------------------------------------------------------

type SectionDef = {
  filePath: string;
  sectionName: string;
  generate: () => string;
  /** Marker comment style. Defaults to `"html"`. */
  markerStyle?: MarkerStyle;
};

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

/**
 * Regenerate every marker section. With `check`, write nothing and set a
 * failing exit code when any section is stale.
 */
export async function emit({ check }: { check: boolean }): Promise<void> {
  const routeInfos = extractAllRoutes(routeMap);

  const sections: SectionDef[] = [
    // -- Existing sections --
    {
      filePath: `${DOCS_CONTENT}/contributing.md`,
      sectionName: "project-structure",
      generate: () => generateProjectStructure(routeInfos),
    },
    {
      filePath: "DEVELOPMENT.md",
      sectionName: "oauth-scopes",
      generate: () => generateScopesBulletList(OAUTH_SCOPES),
    },
    {
      filePath: `${DOCS_CONTENT}/self-hosted.md`,
      sectionName: "oauth-scopes",
      generate: () => generateScopesInline(OAUTH_SCOPES),
    },
    // -- Prerequisites (version numbers from package.json) --
    {
      filePath: "README.md",
      sectionName: "dev-prereq",
      generate: generateDevPrereq,
    },
    {
      filePath: "README.md",
      sectionName: "library-prereq",
      generate: generateLibraryPrereq,
    },
    {
      filePath: `${DOCS_CONTENT}/contributing.md`,
      sectionName: "dev-prereq",
      generate: generateDevPrereqContributing,
    },
    {
      filePath: "DEVELOPMENT.md",
      sectionName: "dev-prereq",
      generate: generateDevPrereqDevelopment,
    },
    {
      filePath: "DEVELOPMENT.md",
      sectionName: "build-toolchain",
      generate: generateBuildToolchain,
    },
    {
      filePath: `${DOCS_CONTENT}/contributing.md`,
      sectionName: "build-commands",
      generate: generateBuildCommands,
    },
    // -- Dev scripts (README.md) --
    {
      filePath: "README.md",
      sectionName: "dev-scripts",
      generate: generateDevScripts,
    },
    // -- Env var tables --
    {
      filePath: "DEVELOPMENT.md",
      sectionName: "dev-env-vars",
      generate: generateDevEnvVarsTable,
    },
    {
      filePath: `${DOCS_CONTENT}/self-hosted.md`,
      sectionName: "self-hosted-env-vars",
      generate: generateSelfHostedEnvVarsTable,
    },
    // -- Platform support (getting-started.mdx) --
    {
      filePath: `${DOCS_CONTENT}/getting-started.mdx`,
      sectionName: "platform-support",
      generate: generatePlatformSupport,
      markerStyle: "mdx",
    },
    // -- Lists that mirror code --
    {
      filePath: `${DOCS_CONTENT}/agent-guidance.md`,
      sectionName: "destructive-commands",
      generate: () => generateDestructiveCommands(routeInfos),
    },
    {
      filePath: `${DOCS_CONTENT}/agentic-usage.md`,
      sectionName: "detected-agents",
      generate: generateDetectedAgents,
    },
    {
      filePath: `${DOCS_FRAGMENTS}/commands/index.md`,
      sectionName: "target-syntax",
      generate: generateTargetSyntax,
    },
    {
      filePath: `${DOCS_FRAGMENTS}/commands/wizard.md`,
      sectionName: "wizard-questions",
      generate: generateWizardQuestions,
    },
    {
      filePath: "CONTRIBUTING.md",
      sectionName: "target-syntax",
      generate: generateTargetSyntax,
    },
    {
      filePath: "plugins/README.md",
      sectionName: "skill-layout",
      generate: generateSkillLayout,
    },
    {
      filePath: `${DOCS_CONTENT}/features.md`,
      sectionName: "dsn-extensions",
      generate: generateDsnExtensions,
    },
    {
      filePath: `${DOCS_CONTENT}/features.md`,
      sectionName: "alias-unique-prefix",
      generate: () =>
        generateAliasTable(
          "Project Slug",
          inOrg("acme", ["frontend", "functions", "backend"]),
          projectSlug,
        ),
    },
    {
      filePath: `${DOCS_CONTENT}/features.md`,
      sectionName: "alias-common-prefix",
      generate: () =>
        generateAliasTable(
          "Project Slug",
          inOrg("acme", [
            "spotlight-electron",
            "spotlight-website",
            "spotlight-backend",
          ]),
          projectSlug,
        ),
    },
    {
      filePath: `${DOCS_CONTENT}/features.md`,
      sectionName: "alias-cross-org",
      generate: () =>
        generateAliasTable(
          "Org/Project",
          [
            { org: "acme", project: "api" },
            { org: "globex", project: "api" },
          ],
          orgProject,
        ),
    },
    {
      filePath: `${DOCS_CONTENT}/features.md`,
      sectionName: "issue-id-formats",
      generate: generateIssueIdFormats,
    },
    {
      filePath: `${DOCS_CONTENT}/library-usage.md`,
      sectionName: "sdk-run-examples",
      generate: generateSdkRunExamples,
    },
  ];

  let staleCount = 0;

  for (const section of sections) {
    // oxlint-disable-next-line no-await-in-loop -- several sections live in one file, so each read-modify-write must finish before the next
    const original = await readFile(section.filePath, "utf-8");
    const generated = section.generate();
    const updated = replaceMarkerSection(
      original,
      section.sectionName,
      generated,
      section.markerStyle ?? "html",
    );

    if (updated !== original) {
      if (check) {
        logger.error(`STALE: ${section.filePath} [${section.sectionName}]`);
        staleCount += 1;
      } else {
        // oxlint-disable-next-line no-await-in-loop -- several sections live in one file, so each read-modify-write must finish before the next
        await writeFile(section.filePath, updated);
        logger.info(`Updated: ${section.filePath} [${section.sectionName}]`);
      }
    } else {
      logger.info(`Up to date: ${section.filePath} [${section.sectionName}]`);
    }
  }

  if (check && staleCount > 0) {
    logger.error(
      `${staleCount} section(s) are stale. Run: pnpm run generate:docs`,
    );
    process.exitCode = 1;
    return;
  }

  if (!check) {
    logger.success("All docs sections generated.");
  }
}
