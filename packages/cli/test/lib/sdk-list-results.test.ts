/**
 * Result types of the typed SDK's list methods.
 *
 * The generator used to type a list method's result as one item of the list
 * (its `--fields` schema), so `(await sdk.issue.list()).data` failed to
 * type-check while `.shortId` type-checked and was `undefined`. A list is now
 * typed as the JSON the command writes: a `ListEnvelope` page, a flat array,
 * or either one, depending on the list shape the command's schema is
 * wrapped in (`listOf`, `arrayOf`, `listOrArrayOf`).
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type InferOutput, object, string } from "valibot";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import createSentrySDK from "../../src/index.js";
import { closeDatabase } from "../../src/lib/db/index.js";
import {
  arrayOf,
  listOf,
  type OutputConfig,
  type OutputSchemaFields,
} from "../../src/lib/formatters/output.js";
import type {
  IssueListItem,
  IssueListResult,
  ListEnvelope,
  OrgListResult,
  TeamListItem,
  TeamListResult,
} from "../../src/sdk.generated.js";
import { mockFetch } from "../helpers.js";

/** The short IDs of an `issue.list` result, a page or a flat array. */
function issueShortIds(result: IssueListResult): string[] {
  // @ts-expect-error -- a list result is a page or an array, not one issue
  expect(result.shortId).toBeUndefined();
  if (Array.isArray(result)) {
    return result.map((issue) => issue.shortId);
  }
  const { hasMore }: { hasMore: boolean } = result;
  expect(typeof hasMore).toBe("boolean");
  return result.data.map((issue) => issue.shortId);
}

const JSON_HEADERS = { "Content-Type": "application/json" };

const TEAMS_LINK =
  '<https://sentry.io/api/0/organizations/acme/teams/?cursor=0:1:0>; rel="next"; results="true"; cursor="0:1:0"';

function json(body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { ...JSON_HEADERS, ...headers },
  });
}

/** Answers the team endpoints of the `acme` org. */
function sentryApi(): typeof fetch {
  return mockFetch(async (input, init) => {
    const url = new URL(new Request(input, init).url);
    if (url.pathname === "/api/0/organizations/acme/teams/") {
      return json([{ id: "3", slug: "web", name: "Web", memberCount: 1 }], {
        Link: TEAMS_LINK,
      });
    }
    if (url.pathname === "/api/0/projects/acme/frontend/teams/") {
      return json([{ id: "3", slug: "web", name: "Web", memberCount: 1 }]);
    }
    return new Response(JSON.stringify({ detail: "Not found" }), {
      status: 404,
      headers: JSON_HEADERS,
    });
  });
}

describe("typed SDK list results", () => {
  test("issue.list is typed as a page or an array of issues", () => {
    const issue = { id: "100", shortId: "FRONTEND-1", title: "Error" };
    const page: ListEnvelope<IssueListItem> = {
      data: [issue],
      hasMore: false,
      hasPrev: false,
    };
    expect(issueShortIds(page)).toEqual(["FRONTEND-1"]);
    expect(issueShortIds([issue])).toEqual(["FRONTEND-1"]);
  });

  test("a flat-array command is typed as an array", () => {
    const orgs: OrgListResult = [{ id: "1", slug: "acme", name: "Acme" }];
    // @ts-expect-error -- an array result has no item fields
    expect(orgs.slug).toBeUndefined();
    expect(orgs.map((org) => org.slug)).toEqual(["acme"]);
  });

  let root: string;
  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "sdk-list-results-"));
    originalFetch = globalThis.fetch;
    globalThis.fetch = sentryApi();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    closeDatabase();
    rmSync(root, { recursive: true, force: true });
  });

  function sdk() {
    return createSentrySDK({
      token: "sntrys_list-results-test",
      cwd: root,
      env: {
        SENTRY_CONFIG_DIR: join(root, "config"),
        SENTRY_CLI_NO_TELEMETRY: "1",
      },
    });
  }

  test("an org-wide target resolves to the envelope the type declares", async () => {
    const result: TeamListResult = await sdk().team.list({
      orgProject: "acme/",
      limit: 1,
    });

    expect(result).toEqual({
      data: [expect.objectContaining({ slug: "web", orgSlug: "acme" })],
      hasMore: true,
      hasPrev: false,
      nextCursor: "0:1:0",
    } satisfies ListEnvelope<Partial<TeamListItem>>);
  });

  test("a project target resolves to the flat array the type declares", async () => {
    const result: TeamListResult = await sdk().team.list({
      orgProject: "acme/frontend",
    });

    expect(result).toEqual([
      expect.objectContaining({ slug: "web", orgSlug: "acme" }),
    ]);
  });
});

describe("list shape of an output schema", () => {
  const ItemSchema = object({ id: string() });
  type Item = InferOutput<typeof ItemSchema>;
  const item: OutputSchemaFields<typeof ItemSchema> = {
    fields: [{ name: "id", type: "string", optional: false }],
    paths: ["id"],
  };
  const human = (items: Item[]) => items.map((i) => i.id).join("\n");
  const toPage = (items: Item[]) => ({ data: items, hasMore: false });
  type Page = ReturnType<typeof toPage>;

  test("the compiler checks the wrapper against the JSON the command writes", () => {
    const page: OutputConfig<Item[], typeof ItemSchema, Page> = {
      human,
      jsonTransform: toPage,
      schema: listOf(item),
    };
    const array: OutputConfig<Item[], typeof ItemSchema> = {
      human,
      schema: arrayOf(item),
    };
    const unwrapped: OutputConfig<Item[], typeof ItemSchema, Page> = {
      human,
      jsonTransform: toPage,
      // @ts-expect-error -- an envelope's item schema must be wrapped in listOf
      schema: item,
    };
    // @ts-expect-error -- arrayOf does not describe an envelope
    const wrongShape: OutputConfig<Item[], typeof ItemSchema, Page> = {
      human,
      jsonTransform: toPage,
      schema: arrayOf(item),
    };
    const oneItem: OutputConfig<Item, typeof ItemSchema> = {
      human: (i) => i.id,
      // @ts-expect-error -- one item is not a list
      schema: listOf(item),
    };
    expect([unwrapped, wrongShape, oneItem]).toHaveLength(3);

    expect(page.schema).toEqual({ ...item, shape: "list" });
    expect(array.schema).toEqual({ ...item, shape: "array" });
  });
});
