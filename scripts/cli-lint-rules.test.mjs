import { describe, it } from "node:test";
import { RuleTester } from "oxlint/plugins-dev";
import plugin from "../packages/cli/lint-rules/cli-oxlint-plugin.js";

// node:test tracks the promises its suite functions return; RuleTester only
// needs void callbacks.
RuleTester.describe = (text, fn) => {
  void describe(text, fn);
};
RuleTester.it = (text, fn) => {
  void it(text, fn);
};

const tester = new RuleTester({
  languageOptions: { parserOptions: { lang: "ts" } },
});
const source = "/repo/packages/cli/src/lib/example.ts";
const commands = "/repo/packages/cli/src/commands/example.ts";
const release = "/repo/packages/cli/src/commands/release/example.ts";
const api = "/repo/packages/cli/src/lib/api/example.ts";

for (const [name, filename, valid, invalid] of [
  [
    "no-silent-catch",
    source,
    "try { work(); } catch (error) { log.warn(error); }",
    "try { work(); } catch (error) { return null; }",
  ],
  [
    "no-stdout-write-in-commands",
    commands,
    "async function* run() { yield new CommandOutput(value); }",
    "stdout.write(value);",
  ],
  [
    "no-help-argument-checks-in-commands",
    commands,
    "throwIfHelpMatchedNothing(filter, matches.length);",
    'if (filter === "help") showHelp();',
  ],
  [
    "no-process-stdout-in-commands",
    commands,
    "async function* run() { yield new CommandOutput(value); }",
    "process.stdout.write(value);",
  ],
  [
    "no-stderr-write-in-commands",
    commands,
    "log.warn(value);",
    "stderr.write(value);",
  ],
  [
    "no-raw-metadata-queries",
    source,
    "getMetadata(db, key);",
    "db.query('SELECT value FROM metadata WHERE key = ?');",
  ],
  [
    "no-manual-transactions",
    source,
    "db.transaction(fn)();",
    "db.exec('BEGIN');",
  ],
  [
    "no-inline-touch-cache",
    source,
    "touchCacheEntry(db, key);",
    "db.query('UPDATE entries SET last_accessed = ?').run(now);",
  ],
  [
    "no-args-join-in-release",
    release,
    "resolveReleaseTarget(args);",
    "args.join(' ');",
  ],
  [
    "no-direct-target-resolution",
    commands,
    "resolveProjectTarget(args);",
    "findProjectsBySlug(args);",
  ],
  [
    "no-generic-is-record",
    source,
    "function hasFileMap(value) { return true; }",
    "function isRecord(value) { return true; }",
  ],
  [
    "prefer-paginate-helper",
    api,
    "paginate(fetcher, limit);",
    "autoPaginate(fetcher, limit);",
  ],
  [
    "no-namespace-import",
    source,
    "import { spyOn } from 'vitest';",
    "import * as utilities from './utilities.js';",
  ],
  [
    "no-ad-hoc-timestamp-parse",
    commands,
    "const started = parseTimestamp(raw);",
    "const started = Date.parse(raw);",
  ],
  [
    "no-ad-hoc-timestamp-parse",
    commands,
    "const now = new Date(Date.now() - 1000);",
    "const started = new Date(flags.started);",
  ],
  [
    "no-skipped-tests",
    "/repo/packages/cli/test/example.test.ts",
    "it('works', () => {});",
    "it.skip('works', () => {});",
  ],
]) {
  tester.run(name, plugin.rules[name], {
    valid: [{ filename, code: valid }],
    invalid: [{ filename, code: invalid, errors: 1 }],
  });
}

tester.run("keep-api-error-reason", plugin.rules["keep-api-error-reason"], {
  valid: [
    {
      filename: commands,
      code: 'throw explainApiError(error, "Not allowed to delete this", advice);',
    },
    {
      filename: commands,
      code: "function f(error) { const detail = withHint(error.detail); return new ApiError(summary, 403, detail, error.endpoint); }",
    },
    // The branch knows the reason, so it can put it in its own words.
    {
      filename: commands,
      code: 'if (error.detail?.includes("health data")) throw new ApiError(summary, 400, advice, error.endpoint);',
    },
    // Not another error's failure.
    {
      filename: commands,
      code: "throw new ApiError(`Issue ${id} not found`, 404);",
    },
  ],
  invalid: [
    {
      filename: commands,
      code: "function f(error) { if (error.status !== 403) return error; return new ApiError(summary, 403, advice, error.endpoint); }",
      errors: 1,
    },
    {
      filename: commands,
      code: "async function f(orgSlug) { return new ApiError(`Permission denied: ${orgSlug}`, 403); }",
      errors: 1,
    },
    // A sibling branch that keeps the reason doesn't excuse this one.
    {
      filename: commands,
      code: "function f(error) { if (error.status === 400) return new ValidationError(error.detail); if (error.status === 404) return new ApiError(summary, 404, advice, error.endpoint); }",
      errors: 1,
    },
  ],
});

tester.run("no-dependent-flags", plugin.rules["no-dependent-flags"], {
  valid: [
    {
      filename: commands,
      code: 'const flags = { strip: { kind: "boolean", brief: "Strip names too (implies --strip)" } };',
    },
    {
      filename: commands,
      code: 'throw new ValidationError("--branch cannot be used with --snapshot-id", "branch");',
    },
    {
      filename: commands,
      code: 'throw new ValidationError("Specify --integration <id>.", "integration");',
    },
    {
      filename: commands,
      code: 'const flags = { url: { kind: "parsed", brief: "Required for self-hosted; defaults to SaaS" } };',
    },
    {
      filename: commands,
      code: 'const positional = { brief: "Trace ID (required)", kind: TRACE_TARGET, parse };',
    },
    {
      filename: commands,
      code: 'throw new ContextError("Team", `${usageHint} --team <team-slug>`, []);',
    },
  ],
  invalid: [
    {
      filename: commands,
      code: 'const flags = { dist: { kind: "parsed", brief: "Distribution (requires --release)" } };',
      errors: 1,
    },
    {
      filename: commands,
      code: 'throw new ValidationError("--title is required", "title");',
      errors: 1,
    },
    {
      filename: commands,
      code: 'throw new ValidationError("Specify --index or --title to pick a widget.", "index");',
      errors: 1,
    },
    {
      filename: commands,
      code: 'const flags = { "github-org": { kind: "parsed", optional: true, brief: "Required: GitHub organization to connect" } };',
      errors: 1,
    },
    {
      filename: commands,
      code: 'const FLAG = { kind: "parsed" as const, parse, brief: "Required: build to compare" as const };',
      errors: 1,
    },
    {
      filename: commands,
      code: 'throw new ContextError("GitHub account (--github-org)", usageHint(), []);',
      errors: 1,
    },
  ],
});

const words = (count) => "word ".repeat(count);
tester.run("short-full-description", plugin.rules["short-full-description"], {
  valid: [
    {
      filename: commands,
      code: `const docs = { fullDescription: "${words(100)}" + "${words(100)}" };`,
    },
    {
      filename: "/repo/packages/cli/src/commands/monitor/run.ts",
      code: `const docs = { fullDescription: "${words(275)}" };`,
    },
  ],
  invalid: [
    {
      filename: commands,
      code: `const docs = { fullDescription: "${words(100)}" + "${words(101)}" };`,
      errors: 1,
    },
  ],
});

tester.run("no-git-host-regex", plugin.rules["no-git-host-regex"], {
  valid: [
    {
      filename: commands,
      code: 'const onGitHub = getRemoteHost(url) === "github.com";',
    },
    {
      filename: commands,
      code: 'const docs = "https://github.com/getsentry";',
    },
  ],
  invalid: [
    {
      filename: commands,
      code: "const REMOTE_RE = /(?:^|\\/\\/|@)github\\.com[:/]/i;",
      errors: 1,
    },
    {
      filename: source,
      code: 'const re = new RegExp("gitlab\\\\.com/(.+)");',
      errors: 1,
    },
  ],
});

tester.run("use-poll-helper", plugin.rules["use-poll-helper"], {
  valid: [
    {
      filename: commands,
      code: "await poll({ fetchState, shouldStop, getProgressMessage });",
    },
    // A bounded retry.
    {
      filename: commands,
      code: "for (let i = 1; i <= 3; i++) { await attempt(); await sleep(i * 100); }",
    },
    // Streams until Ctrl+C.
    {
      filename: commands,
      code: "while (!signal.aborted) { await next(); await abortableSleep(ms, signal); }",
    },
    {
      filename: "/repo/packages/cli/src/commands/local/daemon.ts",
      code: "while (!ready()) { await sleep(125); }",
    },
    {
      filename: "/repo/packages/cli/src/lib/api/proguard.ts",
      code: "while (true) { await sleep(1000); }",
    },
  ],
  invalid: [
    {
      filename: commands,
      code: "for (;;) { await sleep(Math.min(delay, remaining)); try { await getSession(); } catch {} }",
      errors: 1,
    },
    {
      filename: api,
      code: "while (Date.now() < deadline) { await new Promise((r) => setTimeout(r, 1000)); }",
      errors: 1,
    },
    // One more loop than the file's exception covers.
    {
      filename: "/repo/packages/cli/src/lib/api/proguard.ts",
      code: "while (true) { await sleep(1000); } while (true) { await sleep(1000); }",
      errors: 1,
    },
  ],
});

tester.run("use-shared-upload-flags", plugin.rules["use-shared-upload-flags"], {
  valid: [
    { filename: commands, code: "const flags = { wait: WAIT_FLAG };" },
    {
      filename: commands,
      code: 'const flags = { "ignore-file": IGNORE_FILE_FLAG };',
    },
    {
      filename: commands,
      code: 'const flags = { wait: { ...WAIT_FLAG, brief: "Wait (on in CI)" } };',
    },
    { filename: commands, code: "upload({ wait, maxWaitMs });" },
    {
      filename: source,
      code: 'export const WAIT_FLAG = { kind: "parsed", parse };',
    },
  ],
  invalid: [
    {
      filename: commands,
      code: 'const flags = { wait: { kind: "boolean", brief: "Wait" } };',
      errors: 1,
    },
    {
      filename: commands,
      code: 'const flags = { "no-wait": { kind: "boolean", brief: "No wait" } };',
      errors: 1,
    },
    {
      filename: commands,
      code: 'const flags = { "ignore-file": { kind: "parsed", parse: parseFilePath } };',
      errors: 1,
    },
    {
      filename: commands,
      code: "const flags = { wait: { ...WAIT_FLAG, variadic: true } };",
      errors: 1,
    },
    {
      filename: commands,
      code: 'const flags = { "ignore-file": { ...WAIT_FLAG } };',
      errors: 1,
    },
  ],
});

tester.run("no-silent-catch", plugin.rules["no-silent-catch"], {
  valid: [
    {
      filename: source,
      code: "try { work(); } catch (error: unknown) { throw error; }",
    },
    {
      filename: source,
      code: "request.catch((error) => { return handle(error); });",
    },
  ],
  invalid: [
    {
      filename: source,
      code: "try { work(); } catch (error: unknown) { return null; }",
      errors: 1,
    },
    {
      filename: source,
      code: "request.catch((error) => { return null; });",
      errors: 1,
    },
  ],
});

tester.run("no-manual-api-request", plugin.rules["no-manual-api-request"], {
  valid: [
    {
      filename: api,
      code: "import { apiRequestToRegion } from '../api-client.js'; await listOrganizationReplays(options);",
    },
    {
      filename: "/repo/packages/cli/src/lib/api/users.ts",
      code: "export async function getCurrentUser() { return await apiRequestToRegion(url, '/auth/'); }",
    },
    {
      filename: "/repo/packages/cli/src/lib/api/infrastructure.ts",
      code: "export async function apiRequest(path) { return await apiRequestToRegion(url, path); }",
    },
    {
      filename: source,
      code: "const sourceFetch: typeof customFetch = fetchImpl;",
    },
    {
      filename: "/repo/packages/cli/test/lib/api/example.test.ts",
      code: "await apiRequestToRegion(url, '/projects/');",
    },
  ],
  invalid: [
    {
      filename: api,
      code: "await apiRequestToRegion(url, '/projects/');",
      errors: 1,
    },
    {
      filename: api,
      code: "await apiRequest('/organizations/');",
      errors: 1,
    },
    {
      filename: source,
      code: "const options = { fetch: customFetch };",
      errors: 1,
    },
    {
      filename: "/repo/packages/cli/src/lib/api/users.ts",
      code: "export async function listUsers() { return await apiRequestToRegion(url, '/users/'); }",
      errors: 1,
    },
  ],
});

tester.run("no-process-exit", plugin.rules["no-process-exit"], {
  valid: [
    { filename: source, code: "process.exitCode = 1;" },
    { filename: source, code: "this.process.exitCode = code;" },
    {
      // Tests may stub process.exit
      filename: "/repo/packages/cli/test/example.test.ts",
      code: "vi.spyOn(process, 'exit'); process.exit(1);",
    },
  ],
  invalid: [
    { filename: source, code: "process.exit(1);", errors: 1 },
    { filename: commands, code: "this.process.exit(0);", errors: 1 },
    {
      // A forced-exit timer is still a forced exit
      filename: source,
      code: "setTimeout(() => process.exit(process.exitCode ?? 0), 1000).unref();",
      errors: 1,
    },
    { filename: source, code: "setTimeout(process.exit, 100);", errors: 1 },
  ],
});

tester.run("no-ad-hoc-id-arguments", plugin.rules["no-ad-hoc-id-arguments"], {
  valid: [
    {
      filename: commands,
      code: "import { HEX_ID_RE } from './hex-id.js'; parseIdArguments(args, ID_KINDS.trace, options);",
    },
    {
      filename: "/repo/packages/cli/src/lib/id-arguments.ts",
      code: "parseIdArguments(args, kind, options);",
    },
  ],
  invalid: [
    {
      filename: commands,
      code: "parseSlashSeparatedArg(arg, label, hint);",
      errors: 1,
    },
    {
      // No command is exempt, not even `event view`, which also takes issues
      filename: "/repo/packages/cli/src/commands/event/view.ts",
      code: "parseSlashSeparatedArg(arg, label, hint);",
      errors: 1,
    },
    {
      filename: commands,
      code: "const swapped = detectSwappedViewArgs(first, second);",
      errors: 1,
    },
    { filename: commands, code: "HEX_ID_RE.test(value);", errors: 1 },
    {
      filename: source,
      code: "parseIdArguments(args, { label: 'Thing ID', isId }, options);",
      errors: 1,
    },
  ],
});

tester.run(
  "require-target-resolution",
  plugin.rules["require-target-resolution"],
  {
    valid: [
      {
        filename: commands,
        code: "async function* run(flags, target: ReleaseTarget) { const { org } = await target.resolved; }",
      },
      {
        filename: commands,
        code: "import { parseOrgProjectArg } from './arg-parsing.js'; type Parsed = ReturnType<typeof parseOrgProjectArg>;",
      },
      {
        // Libraries implement the bound positionals
        filename: source,
        code: "const parsed = parseOrgProjectArg(target);",
      },
    ],
    invalid: [
      {
        filename: commands,
        code: "async function* run(flags, target: ReleaseTarget) { return target.parsed; }",
        errors: 1,
      },
      {
        filename: commands,
        code: "async function* run(flags, issues: IssuesArguments) { return issues.parsed; }",
        errors: 1,
      },
      {
        // Tagging a raw parser leaves the target for func to parse
        filename: commands,
        code: "const org = { parse: withCompletionTarget(ORG_TARGET, String) };",
        errors: 1,
      },
      {
        filename: commands,
        code: "async function* run(flags, arg) { const parsed = parseOrgProjectArg(arg); }",
        errors: 1,
      },
      {
        filename: commands,
        code: "const org = await resolveOrgOnlyFromArg(arg, cwd, 'alert metrics view');",
        errors: 1,
      },
    ],
  },
);

tester.run(
  "require-completion-parser",
  plugin.rules["require-completion-parser"],
  {
    valid: [
      {
        filename: commands,
        code: "const flags = { limit: { kind: 'parsed', parse: textParser(Number), brief: 'Limit' } };",
      },
      {
        filename: commands,
        code: "const flags = { query: { kind: 'parsed', parse: parseText, brief: 'Query' }, sort: { kind: 'parsed', parse: choiceParser(SORTS, parseSort), brief: 'Sort' } };",
      },
      {
        // boundArguments declares its completion kind next to its parser
        filename: commands,
        code: "boundArguments({ placeholder: 'issue', brief: 'Issue', kind: ISSUE_TARGET, parse: (raw) => parseIssues(raw), resolve });",
      },
      {
        // Not a command parameter
        filename: commands,
        code: "const schema = { parse: (value) => value };",
      },
      {
        // Outside command definitions and their helpers
        filename: "/repo/packages/cli/script/example.ts",
        code: "const flags = { port: { kind: 'parsed', parse: Number, brief: 'Port' } };",
      },
      {
        filename: commands,
        code: "const flags = { port: { kind: 'parsed', parse: Number, brief: 'Port' } };",
        options: [
          {
            exemptions: [
              {
                file: "src/commands/example.ts",
                command: "example",
                parameter: "--port",
                reason: "test",
              },
            ],
          },
        ],
      },
      {
        filename: commands,
        code: "const positional = { kind: 'tuple', parameters: [{ placeholder: 'when', brief: 'When', parse: Date }] };",
        options: [
          {
            exemptions: [
              {
                file: "src/commands/example.ts",
                command: "example",
                parameter: "<when>",
                reason: "test",
              },
            ],
          },
        ],
      },
      {
        // A flag with a placeholder is still named by its flag name
        filename: commands,
        code: "const flags = { method: { kind: 'parsed', parse: String, brief: 'Method', placeholder: 'method' } };",
        options: [
          {
            exemptions: [
              {
                file: "src/commands/example.ts",
                command: "example",
                parameter: "--method",
                reason: "test",
              },
            ],
          },
        ],
      },
      {
        filename: commands,
        code: "const positional = { kind: 'array', parameter: { placeholder: 'path', brief: 'Path', parse: String } };",
        options: [
          {
            exemptions: [
              {
                file: "src/commands/example.ts",
                command: "example",
                parameter: "<path>",
                reason: "test",
              },
            ],
          },
        ],
      },
    ],
    invalid: [
      {
        filename: commands,
        code: "const flags = { port: { kind: 'parsed', parse: Number, brief: 'Port' } };",
        errors: 1,
      },
      {
        filename: commands,
        code: "const flags = { name: { kind: 'parsed', parse: String, brief: 'Name' } };",
        errors: 1,
      },
      {
        filename: commands,
        code: "const flags = { data: { kind: 'parsed', parse: JSON.parse, brief: 'Data' } };",
        errors: 1,
      },
      {
        filename: commands,
        code: "const flags = { port: { kind: 'parsed', parse: (value) => Number(value), brief: 'Port' } };",
        errors: 1,
      },
      {
        filename: commands,
        code: "const flags = { port: { kind: 'parsed', parse(value) { return Number(value); }, brief: 'Port' } };",
        errors: 1,
      },
      {
        // Positionals too, and lib helpers that build parameters
        filename: source,
        code: "const positional = { kind: 'tuple', parameters: [{ placeholder: 'count', brief: 'Count', parse: parseInt }] };",
        errors: 1,
      },
      {
        filename: commands,
        code: "boundArguments({ placeholder: 'issue', brief: 'Issue', parse: (raw) => parseIssues(raw), resolve });",
        errors: 1,
      },
      {
        // An exemption covers only the parameter it names
        filename: commands,
        code: "const flags = { port: { kind: 'parsed', parse: Number, brief: 'Port' } };",
        options: [
          {
            exemptions: [
              {
                file: "src/commands/example.ts",
                command: "example",
                parameter: "--limit",
                reason: "test",
              },
            ],
          },
        ],
        errors: 1,
      },
    ],
  },
);

tester.run("no-raw-metadata-queries", plugin.rules["no-raw-metadata-queries"], {
  valid: [
    {
      filename: source,
      code: "db.query(); const unrelated = 'SELECT value FROM metadata';",
    },
    {
      filename: "/repo/packages/cli/src/lib/db/utils.ts",
      code: "db.query('SELECT value FROM metadata');",
    },
  ],
  invalid: [
    {
      filename: source,
      code: "runUpsert(db, 'metadata', data, keys);",
      errors: 1,
    },
    {
      filename: source,
      code: "runUpsert(db, 'cache_metadata', data, keys);",
      errors: 1,
    },
    {
      filename: source,
      code: "db.query('DELETE FROM cache_metadata WHERE key = ?');",
      errors: 1,
    },
  ],
});

tester.run(
  "no-examples-in-full-description",
  plugin.rules["no-examples-in-full-description"],
  {
    valid: [
      {
        filename: commands,
        code: "buildCommand({ docs: { fullDescription: 'Lists items.', examples: [{ description: 'List', run: 'list' }] } });",
      },
      {
        filename: commands,
        code: "buildCommand({ docs: { fullDescription: 'Format: count()\\n  Example: p50(value)' } });",
      },
      {
        filename: commands,
        code: "buildCommand({ docs: { fullDescription: 'Lists items.\\n\\nRun `sentry item view` for details.' } });",
      },
      {
        filename: commands,
        code: "throw new ContextError('Item', 'sentry item view <id>\\n  sentry item list');",
      },
      {
        filename: commands,
        code: "throw new ValidationError('Bad input.\\n\\nExamples:\\n  sentry list');",
      },
      {
        filename: source,
        code: "const docs = { fullDescription: `${base}\\n\\nExamples:\\n${rendered}` };",
      },
    ],
    invalid: [
      {
        filename: commands,
        code: "buildCommand({ docs: { fullDescription: 'Lists items.\\n\\n' + 'Examples:\\n' + '  sentry list\\n' } });",
        errors: 1,
      },
      {
        filename: commands,
        code: "buildRouteMap({ docs: { fullDescription: `Manage items.\\n\\nExample:\\n  sentry item view 1` } });",
        errors: 1,
      },
      {
        filename: commands,
        code: "buildCommand({ docs: { fullDescription: 'Manage items.\\n\\n' + '## Examples\\n\\n' + 'sentry item list\\n' } });",
        errors: 1,
      },
      {
        filename: commands,
        code: "buildCommand({ docs: { fullDescription: 'Lists items.\\n\\n' + 'Target patterns:\\n' + '  sentry item list <org>/  # all items in org\\n' } });",
        errors: 1,
      },
      {
        filename: commands,
        code: "buildCommand({ docs: { fullDescription: `Lists items.\\n\\n  sentry item list -c next\\n\\n${note}` } });",
        errors: 1,
      },
    ],
  },
);

tester.run(
  "no-regex-markdown-parsing",
  plugin.rules["no-regex-markdown-parsing"],
  {
    valid: [
      { filename: source, code: "const query = /[^/?#\\s]+/;" },
      { filename: source, code: "const issue = /#(\\d+)/;" },
      {
        filename: "/repo/packages/cli/test/example.test.ts",
        code: "expect(output).toMatch(/^## Usage/m);",
      },
    ],
    invalid: [
      {
        filename: "/repo/packages/cli/script/example.ts",
        code: "const fence = /^(`{3,}|~{3,}).*\\n[\\s\\S]*?\\n\\1\\s*$/gm;",
        errors: 1,
      },
      {
        filename: source,
        code: "const heading = /^#{1,6}\\s+examples?/im;",
        errors: 1,
      },
      {
        filename: "/repo/packages/cli/script/example.ts",
        code: "const heading = new RegExp(`^#{1,4}\\\\s+${name}`, 'im');",
        errors: 1,
      },
    ],
  },
);

tester.run(
  "json-transform-uses-fields",
  plugin.rules["json-transform-uses-fields"],
  {
    valid: [
      {
        filename: commands,
        code: "buildCommand({ output: { jsonTransform: (r, fields) => filterFieldsIfSet(r.items, fields) } });",
      },
      {
        filename: commands,
        code: "function toJson(r, fields) { return filterFieldsIfSet(r, fields); }\nbuildCommand({ output: { jsonTransform: toJson } });",
      },
      {
        filename: commands,
        code: "export function jsonTransformList(r, fields = []) { return filterFields(r, fields); }",
      },
      {
        filename: commands,
        code: "import { toJson } from './shared.js';\nbuildCommand({ output: { jsonTransform: toJson } });",
      },
    ],
    invalid: [
      {
        filename: commands,
        code: "buildCommand({ output: { jsonTransform: (r) => r } });",
        errors: 1,
      },
      {
        filename: commands,
        code: "buildCommand({ output: { jsonTransform: (r, fields) => ({ id: r.id }) } });",
        errors: 1,
      },
      {
        filename: commands,
        code: "function toJson(r) { return { id: r.id }; }\nbuildCommand({ output: { jsonTransform: toJson } });",
        errors: 1,
      },
      {
        filename: commands,
        code: "function jsonTransform(r) { return { id: r.id }; }\nbuildCommand({ output: { jsonTransform } });",
        errors: 1,
      },
    ],
  },
);

tester.run(
  "no-hardcoded-sentry-command",
  plugin.rules["no-hardcoded-sentry-command"],
  {
    valid: [
      {
        filename: source,
        code: "function hint() { return `Run '${sentry`auth login`}' first.`; }",
      },
      {
        filename: source,
        code: "function hint(org) { return sentry`project list ${org}/`; }",
      },
      // A command kept in a constant or table is built when it is shown.
      {
        filename: commands,
        code: "const usageHint = () => sentry`issue list <org>/<project>`;",
      },
      {
        filename: source,
        code: "const SUGGESTIONS = new Map([['issue/get', { command: () => sentry`issue view <id>` }]]);",
      },
      {
        filename: commands,
        code: "buildCommand({ docs: { fullDescription: 'Run `sentry auth status` to check.', examples: [{ run: 'auth login' }, { run: ['auth login', { prefix: 'sudo ', args: 'cli fix' }] }] } });",
      },
      {
        filename: source,
        code: "const message = 'Sentry CLI could not reach sentry.io';",
      },
      // Only `sentry <route>` is a command; the binary's name in prose is not.
      {
        filename: commands,
        code: "function label(file, version) { return [`sentry entries in ${file}`, 'sentry binary', `Installed sentry v${version}`]; }",
      },
      {
        filename: commands,
        code: "const docs = { examples: [{ run: 'issue list' }] };",
      },
    ],
    invalid: [
      {
        filename: source,
        code: "function hint() { return \"Run 'sentry auth login' first.\"; }",
        errors: 1,
      },
      {
        filename: commands,
        code: "function hint(org) { return `Try: sentry project list ${org}/`; }",
        errors: 1,
      },
      // An interpolated subcommand, a <command> placeholder, or a flag is
      // still a command.
      {
        filename: commands,
        code: "function hint(name) { return `Run sentry ${name} <org>/`; }",
        errors: 1,
      },
      {
        filename: commands,
        code: "function hint() { return '  sentry <command> <org>/<project>'; }",
        errors: 1,
      },
      {
        filename: commands,
        code: "function hint() { return '  sentry --help   See all commands'; }",
        errors: 1,
      },
      // Every command runs under npx or another name, not only sentry-mcp.
      {
        filename: commands,
        code: "function hint() { return 'Run sentry issue list'; }",
        errors: 1,
      },
      {
        filename: commands,
        code: "const MESSAGE = 'Usage: sentry local run -- <command>';",
        errors: 1,
      },
      // A usage line in a constant is shown as written, so it needs the tag.
      {
        filename: commands,
        code: "const USAGE_HINT = 'sentry issue list <org>/<project>';",
        errors: 1,
      },
      // Example steps leave out the program name; each renderer adds it.
      {
        filename: commands,
        code: "buildCommand({ docs: { examples: [{ run: 'sentry issue list' }] } });",
        errors: 1,
      },
      {
        filename: commands,
        code: "buildCommand({ docs: { examples: [{ run: ['issue list', { prefix: 'sudo ', args: 'sentry cli fix' }] }] } });",
        errors: 1,
      },
      // The tag adds the program name itself.
      {
        filename: source,
        code: "function hint() { return sentry`sentry auth login`; }",
        errors: 1,
      },
      // At module load the running program is not known yet.
      {
        filename: source,
        code: "const HINT = sentry`auth login`;",
        errors: 1,
      },
      {
        filename: source,
        code: "const config = { commandPrefix: sentry`team list` };",
        errors: 1,
      },
    ],
  },
);
