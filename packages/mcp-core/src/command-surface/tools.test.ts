import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it, vi } from "vitest";
import { type CommandCatalogEntry, commandCatalog } from "../command-catalog";
import { buildServer } from "../server";
import { createTestContext } from "../test-utils/context";
import type { Constraints, Distribution, ServerContext } from "../types";
import { toCommandArgs } from "./args";
import { type CommandSurfaceOptions, createCommandTools } from "./tools";
import type { CommandCall } from "./types";

vi.mock("@sentry/core/server", () => ({
  wrapMcpServerWithSentry: vi.fn((server) => server),
}));

/** Tools over the generated catalog, with a runner that records each call. */
function setup(
  options: Partial<CommandSurfaceOptions> = {},
  output: unknown = { data: [] },
) {
  const calls: CommandCall[] = [];
  const tools = createCommandTools({
    runtime: "stdio",
    run: async (call) => {
      calls.push(call);
      return output;
    },
    ...options,
  });
  // The registry's handlers are typed per tool; tests call them loosely.
  const call = async (
    command: string,
    params: Record<string, unknown> = {},
    context: ServerContext = createTestContext(),
  ): Promise<Record<string, unknown>> => {
    const tool = tools[toolName(command)];
    if (!tool) {
      throw new Error(`no tool for ${command}`);
    }
    return JSON.parse((await tool.handler(params, context)) as string);
  };
  return { tools, calls, call };
}

/** `issue list` → `sentry_issue_list`. */
function toolName(command: string): string {
  return `sentry ${command}`.replace(/[ -]/g, "_");
}

/** Runs a build script with the server's stdio, so it is never a tool. */
const XCODE = "sentry sourcemap react-native xcode";

/** The catalog's commands with JSON output, as tool names. */
function toolNames(include: (entry: CommandCatalogEntry) => boolean) {
  return commandCatalog.commands
    .filter(
      (entry) =>
        entry.parameters.properties?.["flags"]?.properties?.["json"] &&
        entry.path !== XCODE &&
        include(entry),
    )
    .map((entry) => entry.path.replace(/[ -]/g, "_"))
    .sort();
}

const every = () => true;
const exposed = (entry: CommandCatalogEntry) => entry.exposure === "exposed";
const reads = (entry: CommandCatalogEntry) =>
  entry.permission === "read" || entry.permission === "method";

function constrained(constraints: Constraints): ServerContext {
  return createTestContext({ constraints });
}

describe("command tools: listing", () => {
  it("lists one tool per command with JSON output", () => {
    expect(Object.keys(setup().tools).sort()).toEqual(toolNames(every));
  });

  it("lists only read tools and sentry api when read-only", () => {
    expect(Object.keys(setup({ readOnly: true }).tools).sort()).toEqual(
      toolNames(reads),
    );
  });

  it("serves stdio-only commands only to sentry mcp", () => {
    const { tools } = setup();
    expect(tools["sentry_sourcemap_upload"]?.distributions).toEqual(["cli"]);
    expect(tools["sentry_auth_status"]?.distributions).toEqual(["cli"]);
    expect(tools["sentry_issue_list"]?.distributions).toBeUndefined();
  });

  it("grants writes only to the skill that covers them", () => {
    const { tools } = setup();
    expect(tools["sentry_issue_list"]?.skills).toContain("inspect");
    expect(tools["sentry_issue_resolve"]?.skills).toEqual(["triage"]);
    expect(tools["sentry_issue_plan"]?.skills).toEqual(["seer"]);
    expect(tools["sentry_project_delete"]?.skills).toEqual([
      "project-management",
    ]);
    expect(tools["sentry_api"]?.skills).toContain("inspect");
  });

  it("refuses sentry api writes without a write skill", async () => {
    const { call, calls } = setup();
    const inspectOnly = createTestContext({
      grantedSkills: new Set(["inspect"]),
    });
    await call("api", { positional: ["organizations/"] }, inspectOnly);
    await expect(
      call(
        "api",
        { positional: ["projects/acme/web/"], flags: { method: "DELETE" } },
        inspectOnly,
      ),
    ).rejects.toThrow("needs the triage or project-management skill");
    expect(calls).toHaveLength(1);
  });

  it("names tools from the command path", () => {
    const { tools } = setup();
    expect(tools["sentry_issue_list"]).toBeDefined();
    expect(tools["sentry_agent_conversation_list"]).toBeDefined();
    expect(tools["sentry_sourcemap_upload"]).toBeDefined();
    expect(tools["sentry_status_show"]).toBeDefined();
    // Hidden commands are not in the catalog, so they are never tools.
    expect(commandCatalog.commands.map((entry) => entry.path)).not.toContain(
      "sentry log tail",
    );
    expect(tools["sentry_log_tail"]).toBeUndefined();
    expect(tools["sentry_auth_login"]).toBeUndefined();
    // The wizard has no JSON output.
    expect(tools["sentry_wizard"]).toBeUndefined();
    expect(tools["sentry_sourcemap_react_native_xcode"]).toBeUndefined();
  });

  it("titles each tool from its command path", () => {
    const { tools } = setup();
    expect(tools["sentry_issue_list"]?.title).toBe("Issue List");
    expect(tools["sentry_agent_conversation_list"]?.title).toBe(
      "Agent Conversation List",
    );
    const titles = Object.values(tools).map((tool) => tool.title);
    expect(new Set(titles).size).toBe(titles.length);
  });

  it("describes a command with its brief and usable examples", () => {
    const description = setup().tools["sentry_issue_view"]?.description;
    expect(description).toMatch(/^View details of/);
    expect(description).toContain("sentry issue view FRONT-ABC");
    // Examples that pipe output elsewhere are dropped.
    expect(description).not.toContain("| jq");
  });

  it("leaves out examples that page with a cursor keyword", () => {
    const description = setup().tools["sentry_api"]?.description;
    expect(description).toContain("Examples, in CLI form:");
    expect(description).not.toMatch(/--cursor (next|prev)\b/);
  });

  it("gives sentry api the hints of its session", () => {
    expect(setup().tools["sentry_api"]?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
    });
    expect(
      setup({ readOnly: true }).tools["sentry_api"]?.annotations,
    ).toMatchObject({ readOnlyHint: true, destructiveHint: false });
  });
});

describe("command tools: permission classes", () => {
  it("marks read, write, and destructive commands", () => {
    const { tools } = setup();
    expect(
      [
        tools["sentry_issue_list"],
        tools["sentry_issue_resolve"],
        tools["sentry_project_delete"],
      ].map((tool) => tool?.annotations),
    ).toEqual([
      { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
      { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
      { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    ]);
  });

  it("runs a read command", async () => {
    const { call, calls } = setup();
    await call("issue list", {
      positional: ["acme/web"],
      flags: { limit: 5, query: "is:unresolved" },
    });
    expect(calls).toEqual([
      {
        path: ["issue", "list"],
        positional: ["acme/web"],
        flags: { limit: 5, query: "is:unresolved" },
      },
    ]);
  });

  it("runs write and destructive commands", async () => {
    const { call, calls } = setup();
    await call("issue resolve", { positional: ["WEB-1"] });
    await call("project delete", {
      positional: ["acme/web"],
      flags: { yes: true },
    });
    expect(calls.map((c) => c.path.join(" "))).toEqual([
      "issue resolve",
      "project delete",
    ]);
  });

  it("runs sentry api with any method", async () => {
    const { call, calls } = setup();
    await call("api", { positional: ["organizations/"] });
    await call("api", {
      positional: ["projects/acme/web/"],
      flags: { method: "delete" },
    });
    expect(calls.map((c) => c.flags["method"])).toEqual([undefined, "delete"]);
  });

  it("refuses sentry api writes when read-only", async () => {
    const { call, calls } = setup({ readOnly: true });
    await call("api", { positional: ["organizations/"] });
    await expect(
      call("api", {
        positional: ["organizations/acme/releases/"],
        flags: { method: "PUT" },
      }),
    ).rejects.toThrow(
      "this session is read-only, and this call is a write call",
    );
    expect(calls).toHaveLength(1);
  });
});

describe("command tools: arguments", () => {
  it("rejects invalid arguments with what to pass instead", async () => {
    const { call, calls } = setup();
    const error = await call("agent-conversation list", {
      flags: { limit: "ten", sort: "oldest", colour: "red" },
    }).catch((e: Error) => e);

    expect(error).toBeInstanceOf(Error);
    const message = (error as Error).message;
    expect(message).toContain("flags.limit: expected number, got string");
    expect(message).toMatch(
      /flags\.sort: "oldest" is not allowed \(expected one of: /,
    );
    expect(message).toMatch(
      /flags\.colour: unknown \(expected one of: .*query/,
    );
    expect(calls).toEqual([]);
  });

  it("requires positionals the command needs", async () => {
    const { call } = setup();
    await expect(call("api")).rejects.toThrow("positional: required");
  });

  it("refuses more positionals than the command takes", async () => {
    const { call, calls } = setup();
    await expect(
      call("agent-conversation list", { positional: ["acme/", "extra"] }),
    ).rejects.toThrow("positional: expected at most 1 value(s), got 2");
    expect(calls).toEqual([]);
  });

  it("passes local paths to stdio-only commands as given", async () => {
    const { tools, call, calls } = setup();
    const tool = tools["sentry_debug_files_find"];
    expect(tool?.description).toContain(
      "relative ones resolve against its working directory",
    );
    await call("debug-files find", {
      positional: ["76030f1c-2e68-573e-87fc-2b96898fdff3"],
      flags: { path: ["maps"] },
    });
    expect(calls[0]?.flags).toEqual({ path: ["maps"] });
  });

  it("ignores json, which is always on", async () => {
    const { call, calls } = setup();
    await call("org list", { flags: { json: true } });
    expect(calls[0]?.flags).toEqual({});
  });

  it.each([
    ["issue view", "web", true, "it opens a browser"],
    ["log list", "follow", "5", "it streams output with no end"],
    ["dashboard view", "refresh", 10, "it streams output with no end"],
    [
      "api",
      "input",
      "body.json",
      "it reads or writes a path on the local machine",
    ],
  ])("refuses %s --%s", async (command, flag, value, reason) => {
    const { call } = setup();
    await expect(
      call(command, { positional: ["x"], flags: { [flag]: value } }),
    ).rejects.toThrow(
      `\`--${flag}\` is not available to agents, because ${reason}`,
    );
  });

  it.each([
    "https://evil.example/api/0/organizations/acme/issues/",
    " HTTP://169.254.169.254/latest/",
    "ht\ntps://evil.example/organizations/acme/",
  ])("refuses sentry api with the absolute URL %j", async (endpoint) => {
    const { call, calls } = setup();
    await expect(call("api", { positional: [endpoint] })).rejects.toThrow(
      "an absolute URL fetches a host the caller picks",
    );
    expect(calls).toEqual([]);
  });

  it.each(
    ["next", "prev", "last", "previous"].flatMap((cursor) =>
      (["stdio", "hosted"] as const).map(
        (runtime) => [cursor, runtime] as const,
      ),
    ),
  )("refuses the stored-cursor keyword %s on %s", async (cursor, runtime) => {
    const { call, calls } = setup({ runtime });
    await expect(call("issue list", { flags: { cursor } })).rejects.toThrow(
      "Pass the nextCursor value",
    );
    expect(calls).toEqual([]);
  });

  it("treats null flags and positionals as none", async () => {
    const { call, calls } = setup();
    await call("org list", { positional: null, flags: null });
    expect(calls[0]).toMatchObject({ positional: [], flags: {} });
    await expect(call("org list", { flags: "limit=5" })).rejects.toThrow(
      "flags: must be an object",
    );
  });
});

describe("command tools: session target", () => {
  // The CLI SDK enforces the session's scope (`limitToTarget`); see the CLI's
  // command-surface tests.
  it("passes the session's target and the call's targets as given", async () => {
    const { call, calls } = setup();
    const project = constrained({
      organizationSlug: "acme",
      projectSlug: "web",
    });
    await call("issue list", {}, project);
    await call("issue list", { positional: ["acme/api"] }, project);
    expect(calls).toMatchObject([
      { org: "acme", project: "web", positional: [] },
      { org: "acme", project: "web", positional: ["acme/api"] },
    ]);
  });
});

describe("command tools: results", () => {
  it("lifts nextCursor out of a list envelope", async () => {
    const { call } = setup(
      {},
      { data: [{ id: "1" }], hasMore: true, nextCursor: "0:25:0" },
    );
    expect(await call("issue list", {})).toEqual({
      command: "issue list",
      nextCursor: "0:25:0",
      result: { data: [{ id: "1" }], hasMore: true },
    });
  });

  it("returns several yields as one result", async () => {
    const { call } = setup({}, [{ a: 1 }, { b: 2 }]);
    expect(await call("org list", {})).toEqual({
      command: "org list",
      result: [{ a: 1 }, { b: 2 }],
    });
  });

  it("caps a large list at the items that fit", async () => {
    const data = Array.from({ length: 100 }, (_, id) => ({
      id,
      title: "x".repeat(100),
    }));
    const { tools } = setup(
      { maxResultChars: 2_000 },
      { data, hasMore: false },
    );
    const text = (await tools["sentry_issue_list"]?.handler(
      {},
      createTestContext(),
    )) as string;
    const result = JSON.parse(text);

    expect(text.length).toBeLessThanOrEqual(2_000);
    expect(result.truncated).toMatchObject({ total: 100 });
    expect(result.result.data).toHaveLength(result.truncated.returned);
  });

  it("drops nextCursor when a page is cut, since it would skip items", async () => {
    const data = Array.from({ length: 100 }, (_, id) => ({
      id,
      title: "x".repeat(100),
    }));
    const { tools } = setup(
      { maxResultChars: 2_000 },
      { data, hasMore: true, nextCursor: "0:100:0" },
    );
    const result = JSON.parse(
      (await tools["sentry_issue_list"]?.handler(
        {},
        createTestContext(),
      )) as string,
    );

    expect(result.truncated.returned).toBeLessThan(100);
    expect(result).not.toHaveProperty("nextCursor");
    expect(result.truncated.hint).toContain("lower limit");
  });

  it("cuts a large single value to valid JSON within the cap", async () => {
    const { tools } = setup(
      { maxResultChars: 500 },
      { body: "x".repeat(2_000) },
    );
    const text = (await tools["sentry_org_list"]?.handler(
      {},
      createTestContext(),
    )) as string;
    const parsed = JSON.parse(text);

    expect(text.length).toBeLessThanOrEqual(500);
    expect(parsed.truncated.characters).toBe(2_011);
    expect(parsed.result).toMatch(/^\{"body":"x+$/);
  });
});

describe("toCommandArgs", () => {
  it("passes flags joined, --json, and positionals after --", () => {
    expect(
      toCommandArgs({
        path: ["issue", "list"],
        positional: ["-acme/"],
        flags: {
          sort: "-date",
          limit: 5,
          fresh: true,
          field: ["a=1", "b=2"],
          query: "",
        },
      }),
    ).toEqual([
      "issue",
      "list",
      "--sort=-date",
      "--limit=5",
      "--fresh=true",
      "--field=a=1",
      "--field=b=2",
      "--query",
      "",
      "--json",
      "--",
      "-acme/",
    ]);
  });
});

describe("buildServer with the command tools", () => {
  /** Connect a client to a server of `distribution`; `sentry mcp` is `cli`. */
  async function withClient<T>(
    options: Partial<CommandSurfaceOptions>,
    distribution: Distribution | undefined,
    use: (client: Client) => Promise<T>,
  ): Promise<T> {
    const server = buildServer({
      context: createTestContext(distribution ? { distribution } : {}),
      tools: setup(options).tools,
    });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    const client = new Client({
      name: "command-surface-test",
      version: "1.0.0",
    });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    try {
      return await use(client);
    } finally {
      await client.close();
      await server.close();
    }
  }

  async function listTools(
    options: Partial<CommandSurfaceOptions>,
    distribution: Distribution | undefined,
  ) {
    return await withClient(
      options,
      distribution,
      async (client) => (await client.listTools()).tools,
    );
  }

  it("lists every command tool with the catalog's schema and hints", async () => {
    const tools = await listTools({}, "cli");
    expect(tools.map((tool) => tool.name).sort()).toEqual(toolNames(every));

    const issueList = tools.find((tool) => tool.name === "sentry_issue_list");
    if (!issueList) {
      throw new Error("sentry_issue_list is not listed");
    }
    expect(issueList.annotations).toMatchObject({ readOnlyHint: true });
    const flags = (
      issueList.inputSchema.properties as {
        flags: { properties: Record<string, { default?: unknown }> };
      }
    ).flags.properties;
    expect(flags["query"]).toBeDefined();
    expect(flags["limit"]?.default).toBe(25);
    expect(flags["json"]).toBeUndefined();

    const api = tools.find((tool) => tool.name === "sentry_api");
    expect(api?.annotations?.destructiveHint).toBe(true);
    expect(api?.inputSchema.required).toEqual(["positional"]);

    // Local paths are taken only by stdio-only commands.
    const flagsOf = (name: string) => {
      const properties = tools.find((tool) => tool.name === name)?.inputSchema
        .properties as
        | { flags: { properties: Record<string, unknown> } }
        | undefined;
      if (!properties) {
        throw new Error(`${name} is not listed`);
      }
      return properties.flags.properties;
    };
    expect(flagsOf("sentry_debug_files_find")["path"]).toBeDefined();
    expect(flagsOf("sentry_api")["input"]).toBeUndefined();
  });

  it("lists no write tools when read-only", async () => {
    const names = (await listTools({ readOnly: true }, "cli")).map(
      (tool) => tool.name,
    );
    expect(names.sort()).toEqual(toolNames(reads));
    expect(names).not.toContain("sentry_sourcemap_upload");
    expect(names).toContain("sentry_debug_files_find");
  });

  it.each([
    ["cloud", "cloud"],
    ["stdio", "stdio"],
    ["no", undefined],
  ] as const)(
    "lists only exposed commands with %s distribution",
    async (_, distribution) => {
      const names = (await listTools({}, distribution)).map(
        (tool) => tool.name,
      );
      expect(names.sort()).toEqual(toolNames(exposed));
    },
  );

  it("runs a stdio-only command only for sentry mcp", async () => {
    const calls: CommandCall[] = [];
    const options: Partial<CommandSurfaceOptions> = {
      run: async (call) => {
        calls.push(call);
        return { matches: [] };
      },
    };
    const params = {
      name: "sentry_debug_files_find",
      arguments: { positional: ["76030f1c-2e68-573e-87fc-2b96898fdff3"] },
    };
    const served = await withClient(options, "cli", (client) =>
      client.callTool(params),
    );
    expect(served.isError).toBeFalsy();
    expect(calls.map((call) => call.path)).toEqual([["debug-files", "find"]]);

    await expect(
      withClient(options, "cloud", (client) => client.callTool(params)),
    ).rejects.toThrow("Tool sentry_debug_files_find not found");
    expect(calls).toHaveLength(1);
  });
});
