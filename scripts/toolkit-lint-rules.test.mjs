import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, it, test } from "node:test";
import { fileURLToPath } from "node:url";
import { RuleTester } from "oxlint/plugins-dev";
import plugin from "../lint-rules/toolkit-oxlint-plugin.js";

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
const client = "/repo/packages/mcp-core/src/api-client/client.ts";
const tool = "/repo/packages/mcp-core/src/tools/catalog/example.ts";
const cli = "/repo/packages/cli/src/lib/example.ts";

const testFile = "/repo/packages/cli/test/commands/example.test.ts";
tester.run("no-fake-clock-race", plugin.rules["no-fake-clock-race"], {
  valid: [
    {
      filename: testFile,
      code: "await vi.waitFor(() => expect(stderr).toContain(url)); await vi.advanceTimersByTimeAsync(3000);",
    },
    {
      filename: testFile,
      code: "for (let i = 0; i < 10; i++) await vi.advanceTimersByTimeAsync(30_000);",
    },
    {
      filename: testFile,
      code: "while (!state.settled) { await realSleep(1); await vi.advanceTimersByTimeAsync(20); }",
    },
  ],
  invalid: [
    {
      filename: testFile,
      code: "for (let i = 0; i < 3000 && !progress.ended; i++) { await vi.advanceTimersByTimeAsync(1000); }",
      errors: 1,
    },
    {
      filename: testFile,
      code: "while (!done) await vi.runOnlyPendingTimersAsync();",
      errors: 1,
    },
  ],
});

tester.run("no-manual-pagination", plugin.rules["no-manual-pagination"], {
  valid: [
    { filename: client, code: "const page = await paginate(fetchPage);" },
    {
      filename: "/repo/packages/cli/src/lib/api/infrastructure.ts",
      code: "while (nextCursor && items.length < limit) fetchMore();",
    },
  ],
  invalid: [
    {
      filename: client,
      code: "while (nextCursor && items.length < limit) fetchMore();",
      errors: 1,
    },
    {
      filename: cli,
      code: "for (let page = 0; page < MAX_PAGINATION_PAGES && items.length < limit; page++) fetchMore();",
      errors: 1,
    },
  ],
});

tester.run("use-generated-operation", plugin.rules["use-generated-operation"], {
  valid: [
    // Through the operation.
    {
      filename: client,
      code: "listOrganizationInbox({ client: this.sdkClient(apiPath`/organizations/${org}/inbox/`) });",
    },
    // Writes may build their path by hand.
    {
      filename: client,
      code: "this.requestJSON(apiPath`/organizations/${org}/inbox/`, { method: 'PUT' });",
    },
    // A computed method is not known to be a GET.
    {
      filename: client,
      code: "function save(id) { const path = apiPath`/organizations/${org}/explore/saved/`; return this.requestJSON(path, { method: id ? 'PUT' : 'POST' }); }",
    },
    // No generated operation for the route.
    {
      filename: client,
      code: "this.requestJSON(apiPath`/organizations/${org}/not-a-sentry-route/`);",
    },
  ],
  invalid: [
    {
      filename: client,
      code: "this.request(apiPath`/organizations/${org}/inbox/` + `?${query}`);",
      errors: [
        {
          message:
            "GET /organizations/{organization_id_or_slug}/inbox/ has the generated `listOrganizationInbox` operation. Call it through this.sdkClient() instead of building the request by hand (docs/contributing/api-patterns.md).",
        },
      ],
    },
    // A path held in a variable is a GET when nothing sets a method.
    {
      filename: client,
      code: "async function events(org, id) { const path = apiPath`/organizations/${org}/inbox/${id}/events/`; return this.request(path); }",
      errors: 1,
    },
  ],
});

tester.run(
  "one-wrapper-per-operation",
  plugin.rules["one-wrapper-per-operation"],
  {
    valid: [
      {
        filename: client,
        code: `class Api {
          list() { return listOrganizationInbox({ client: this.sdkClient(apiPath\`/organizations/\${org}/inbox/\`) }); }
          update() { return this.requestJSON(apiPath\`/organizations/\${org}/inbox/\`, { method: "PUT" }); }
        }`,
      },
    ],
    invalid: [
      {
        filename: client,
        code: `class Api {
          listInboxItems() { return listOrganizationInbox({ client: this.sdkClient(apiPath\`/organizations/\${org}/inbox/\`) }); }
          getInbox() { return this.request(apiPath\`/organizations/\${org}/inbox/\`); }
        }`,
        errors: [
          {
            message:
              "`listInboxItems` already wraps GET /organizations/{organization_id_or_slug}/inbox/. Reuse it instead of wrapping the operation again in `getInbox`.",
          },
        ],
      },
    ],
  },
);

tester.run(
  "no-user-input-error-in-api-client",
  plugin.rules["no-user-input-error-in-api-client"],
  {
    valid: [
      { filename: tool, code: "throw new UserInputError('Pass itemIds.');" },
      {
        filename: "/repo/packages/mcp-core/src/api-client/client.test.ts",
        code: "throw new UserInputError('fixture');",
      },
    ],
    invalid: [
      {
        filename: client,
        code: "throw new UserInputError('Select at least one item.');",
        errors: 1,
      },
    ],
  },
);

tester.run("no-handler-input-checks", plugin.rules["no-handler-input-checks"], {
  valid: [
    // After the first await, the check depends on what Sentry returned.
    {
      filename: tool,
      code: "defineTool({ async handler(params) { const items = await api.list(); if (!items.length) throw new UserInputError('Nothing matched.'); } });",
    },
    // Inside a callback, not the handler's own flow.
    {
      filename: tool,
      code: "defineTool({ async handler(params) { const check = () => { throw new UserInputError('x'); }; await api.list(check); } });",
    },
    // Not a tool handler.
    {
      filename: tool,
      code: "const options = { handler(params) { if (!params.id) throw new UserInputError('Pass id.'); } };",
    },
  ],
  invalid: [
    {
      filename: tool,
      code: "defineTool({ async handler(params) { if (params.all === Boolean(params.itemIds)) throw new UserInputError('Pass itemIds or all.'); await api.update(params); } });",
      errors: 1,
    },
    {
      filename: tool,
      code: "defineTool({ handler: async (params) => { if (!params.id) { throw new UserInputError('Pass id.'); } return api.get(params.id); } });",
      errors: 1,
    },
  ],
});

tester.run(
  "no-not-found-rewrap-in-tools",
  plugin.rules["no-not-found-rewrap-in-tools"],
  {
    valid: [
      {
        filename: client,
        code: "throw new ApiNotFoundError('Inbox is off.');",
      },
      {
        filename: tool,
        code: "if (error instanceof ApiNotFoundError) throw error;",
      },
    ],
    invalid: [
      {
        filename: tool,
        code: "throw new ApiNotFoundError('Item is gone.');",
        errors: 1,
      },
    ],
  },
);

test("every toolkit rule suppression says why", () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const output = execFileSync(
    "git",
    ["grep", "-n", "-E", "oxlint-disable[a-z-]* .*toolkit/", "--", "packages"],
    { cwd: root, encoding: "utf8" },
  );
  const missing = output
    .split("\n")
    .filter((line) => line && !/toolkit\/[a-z-]+ -- \S/.test(line));
  assert.deepEqual(missing, []);
});

test("every toolkit rule is turned on", () => {
  const config = JSON.parse(
    readFileSync(new URL("../.oxlintrc.json", import.meta.url), "utf8"),
  );
  const enabled = new Set(
    config.overrides.flatMap(({ rules = {} }) =>
      Object.keys(rules).filter((key) => key.startsWith("toolkit/")),
    ),
  );
  assert.deepEqual(
    Object.keys(plugin.rules)
      .map((rule) => `toolkit/${rule}`)
      .filter((rule) => !enabled.has(rule)),
    [],
  );
});
