import assert from "node:assert/strict";
import { test } from "node:test";
import {
  enforceOutsidePrLimit,
  MAX_OPEN_PULL_REQUESTS,
} from "./outside-pr-limit.mjs";

const AUTHOR = "outsider";

function pr(number, { author = AUTHOR, draft = false } = {}) {
  return { number, draft, user: { login: author } };
}

/** Runs the limit for `current` against `open`, and records the writes. */
async function run({ current, open, permission = "read" }) {
  const calls = { comments: [], updates: [] };
  const github = {
    paginate: async () => open,
    rest: {
      pulls: {
        list: () => {
          throw new Error("call through paginate");
        },
        update: async (params) => calls.updates.push(params),
      },
      repos: {
        getCollaboratorPermissionLevel: async () => ({ data: { permission } }),
      },
      issues: {
        createComment: async (params) => calls.comments.push(params),
      },
    },
  };
  const context = {
    serverUrl: "https://github.com",
    repo: { owner: "getsentry", repo: "toolkit" },
    payload: { pull_request: current },
  };
  await enforceOutsidePrLimit({ github, context, core: { info() {} } });
  return calls;
}

/** `count` open non-draft pull requests by AUTHOR, numbered from 1. */
function older(count) {
  return Array.from({ length: count }, (_, index) => pr(index + 1));
}

test("leaves a pull request open under the limit", async () => {
  const current = pr(100);
  const calls = await run({
    current,
    open: [...older(MAX_OPEN_PULL_REQUESTS - 1), current],
  });
  assert.deepEqual(calls, { comments: [], updates: [] });
});

test("closes a pull request past the limit with a comment", async () => {
  const current = pr(100);
  const calls = await run({
    current,
    open: [...older(MAX_OPEN_PULL_REQUESTS), current],
  });
  assert.equal(calls.comments.length, 1);
  assert.equal(calls.comments[0].issue_number, 100);
  assert.match(
    calls.comments[0].body,
    /https:\/\/github\.com\/getsentry\/toolkit\/blob\/HEAD\/CONTRIBUTING\.md/,
  );
  assert.deepEqual(calls.updates, [
    { owner: "getsentry", repo: "toolkit", pull_number: 100, state: "closed" },
  ]);
});

test("ignores drafts, other authors, and newer pull requests", async () => {
  const current = pr(100);
  const calls = await run({
    current,
    open: [
      ...older(MAX_OPEN_PULL_REQUESTS - 1),
      pr(50, { draft: true }),
      pr(51, { author: "someone-else" }),
      pr(101),
      current,
    ],
  });
  assert.deepEqual(calls, { comments: [], updates: [] });
});

test("skips authors with write access", async () => {
  for (const permission of ["admin", "maintain", "write"]) {
    const current = pr(100);
    const calls = await run({
      current,
      permission,
      open: [...older(MAX_OPEN_PULL_REQUESTS + 5), current],
    });
    assert.deepEqual(calls, { comments: [], updates: [] }, permission);
  }
});
