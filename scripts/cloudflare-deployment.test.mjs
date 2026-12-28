import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertOwnedCandidate,
  capturePrevious,
  restorePreviousVersion,
  parseUploadedVersion,
  verifyCandidate,
  verifyStagedCandidate,
  verifyPromotedCandidate,
  recoverManualSnapshot,
  listSettled,
  recoverUnverifiedStage,
  deployVersions,
  isVersionReadable,
  waitUntilServed,
} from "./cloudflare-deployment.mjs";

const previousVersion = "11111111-1111-4111-8111-111111111111";
const candidateVersion = "22222222-2222-4222-8222-222222222222";
const priorId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const candidateId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const marker = "toolkit-mcp:123:1:0123456789abcdef0123456789abcdef01234567";

const previous = {
  id: priorId,
  versions: [{ version_id: previousVersion, percentage: 100 }],
};
const candidate = {
  id: candidateId,
  versions: [{ version_id: candidateVersion, percentage: 100 }],
  annotations: { "workers/message": marker },
};

const stagedId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const staged = {
  id: stagedId,
  versions: [
    { version_id: previousVersion, percentage: 100 },
    { version_id: candidateVersion, percentage: 0 },
  ],
  annotations: { "workers/message": `${marker}:stage` },
};
const promoted = {
  ...candidate,
  annotations: { "workers/message": `${marker}:promote` },
};
const recovered = {
  id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
  versions: [{ version_id: previousVersion, percentage: 100 }],
  annotations: { "workers/message": "Toolkit recovery 123" },
};
const noSleep = async () => {};
const readable = async () => true;

test("extracts only a confirmed upload of the production Worker", () => {
  const session = {
    type: "wrangler-session",
    command_line_args: [
      "versions",
      "upload",
      "--experimental-auto-create=false",
      "--config",
      "wrangler.jsonc",
    ],
  };
  const success = {
    type: "version-upload",
    worker_name: "sentry-mcp",
    worker_name_overridden: false,
    version_id: candidateVersion,
  };
  assert.equal(
    parseUploadedVersion(
      `${JSON.stringify(session)}\n${JSON.stringify(success)}\n`,
    ),
    candidateVersion,
  );
  const docsUpload = `${JSON.stringify(session)}\n${JSON.stringify({ ...success, worker_name: "docs-mcp" })}\n`;
  assert.equal(parseUploadedVersion(docsUpload, "docs-mcp"), candidateVersion);
  assert.throws(() => parseUploadedVersion(docsUpload), /production Worker/);
  assert.throws(
    () => parseUploadedVersion(docsUpload, "sentry-mcp-canary"),
    /production Worker/,
  );
  assert.throws(
    () =>
      parseUploadedVersion(
        `${JSON.stringify(session)}\n${JSON.stringify({ ...success, worker_name: "sentry-mcp-canary" })}\n`,
      ),
    /production Worker/,
  );
  assert.throws(
    () =>
      parseUploadedVersion(
        `${JSON.stringify(session)}\n${JSON.stringify(success)}\n{}\n`,
      ),
    /Incomplete/,
  );
});

test("stages the uploaded candidate at zero percent and promotes that exact version", () => {
  const uploaded = {
    ...capturePrevious([previous], marker),
    candidateVersion,
  };
  const journal = verifyStagedCandidate([staged, previous], uploaded);
  assert.equal(journal.staged.id, stagedId);
  assert.equal(journal.candidateVersion, candidateVersion);
  const complete = verifyPromotedCandidate(
    [promoted, staged, previous],
    journal,
  );
  assert.equal(complete.candidate.version, candidateVersion);
});

test("rejects a different version, ownership marker, or earlier deployment", () => {
  const uploaded = {
    ...capturePrevious([previous], marker),
    candidateVersion,
  };
  const journal = verifyStagedCandidate([staged, previous], uploaded);
  assert.throws(
    () =>
      verifyStagedCandidate(
        [
          {
            ...staged,
            versions: [{ version_id: candidateVersion, percentage: 100 }],
          },
          previous,
        ],
        uploaded,
      ),
    /stage|traffic|ownership/i,
  );
  assert.throws(
    () => verifyPromotedCandidate([candidate, staged, previous], journal),
    /ownership|marker/i,
  );
  assert.throws(
    () =>
      verifyPromotedCandidate(
        [promoted, staged, { ...previous, id: candidateId }],
        journal,
      ),
    /prior|ownership/i,
  );
  assert.throws(
    () =>
      verifyPromotedCandidate(
        [promoted, { ...staged, id: priorId }, previous],
        journal,
      ),
    /stage|ownership/i,
  );
});

test("manual recovery derives the prior version only from contiguous owned history", () => {
  const journal = recoverManualSnapshot([promoted, staged, previous], marker);
  assert.equal(journal.previous.version, previousVersion);
  assert.equal(journal.candidateVersion, candidateVersion);
  assert.equal(journal.candidate.id, candidateId);
  assert.throws(
    () =>
      recoverManualSnapshot(
        [promoted, staged, previous],
        marker.replace(":123:", ":124:"),
      ),
    /ownership|marker/i,
  );
  assert.throws(
    () =>
      recoverManualSnapshot(
        [promoted, { ...staged, annotations: {} }, previous],
        marker,
      ),
    /ownership|marker/i,
  );
});

test("captures the live version before mutation and restores only the owned candidate", () => {
  const captured = capturePrevious([previous], marker);
  assert.deepEqual(captured.previous, {
    id: priorId,
    version: previousVersion,
  });
  const journal = verifyCandidate([candidate, previous], captured);
  assert.deepEqual(journal.candidate, {
    id: candidateId,
    version: candidateVersion,
  });
  assert.equal(
    assertOwnedCandidate([candidate, previous], journal),
    previousVersion,
  );
});

test("refuses restoration after external mutation at any lifecycle boundary", () => {
  const journal = verifyCandidate(
    [candidate, previous],
    capturePrevious([previous], marker),
  );
  const external = { ...candidate, id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" };
  assert.throws(
    () => verifyCandidate([candidate, external, previous], journal),
    /ownership or prior version changed/,
  );
  assert.throws(
    () => assertOwnedCandidate([external, candidate, previous], journal),
    /ownership or prior version changed/,
  );
  assert.throws(
    () =>
      assertOwnedCandidate(
        [
          {
            ...candidate,
            versions: [{ version_id: previousVersion, percentage: 100 }],
          },
          previous,
        ],
        journal,
      ),
    /no longer runs this job's candidate/,
  );
  assert.throws(
    () =>
      assertOwnedCandidate(
        [
          { ...candidate, annotations: { "workers/message": "external" } },
          previous,
        ],
        journal,
      ),
    /ownership or prior version changed/,
  );
});

test("rejects ambiguous or malformed traffic allocations", () => {
  assert.throws(
    () => capturePrevious([], marker),
    /single active Worker version/,
  );
  assert.throws(
    () =>
      capturePrevious(
        [
          {
            ...previous,
            versions: [{ version_id: previousVersion, percentage: 99 }],
          },
        ],
        marker,
      ),
    /single active Worker version/,
  );
  assert.throws(
    () =>
      capturePrevious(
        [
          {
            ...previous,
            versions: [{ version_id: "../other", percentage: 100 }],
          },
        ],
        marker,
      ),
    /single active Worker version/,
  );
  assert.throws(
    () => verifyCandidate([candidate], capturePrevious([previous], marker)),
    /ownership or prior version changed/,
  );
  assert.throws(
    () =>
      verifyCandidate([candidate, previous], {
        ...capturePrevious([previous], marker),
        previous: { id: priorId, version: candidateVersion },
      }),
    /ownership or prior version changed/,
  );
});

test("restores only the captured version and checks Cloudflare's resulting state", async () => {
  const journal = verifyCandidate(
    [candidate, previous],
    capturePrevious([previous], marker),
  );
  const env = { GITHUB_RUN_ID: "123" };
  const calls = [];
  await restorePreviousVersion([candidate, previous], journal, env, {
    spawn: (...args) => {
      calls.push(args);
      return { status: 0 };
    },
    list: async () => [recovered, candidate, previous],
    sleep: noSleep,
    readVersion: readable,
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "pnpm");
  assert.deepEqual(calls[0][1], [
    "exec",
    "wrangler",
    "versions",
    "deploy",
    `${previousVersion}@100`,
    "--yes",
    "--message",
    "Toolkit recovery 123",
  ]);
  assert.equal(calls[0][2].env, env);
});

test("never restores when ownership changed or the journal is malformed", async () => {
  const journal = verifyCandidate(
    [candidate, previous],
    capturePrevious([previous], marker),
  );
  const calls = [];
  const spawn = (...args) => {
    calls.push(args);
    return { status: 0 };
  };
  const env = { GITHUB_RUN_ID: "123" };
  await assert.rejects(
    restorePreviousVersion(
      [
        { ...candidate, annotations: { "workers/message": "external" } },
        previous,
      ],
      journal,
      env,
      { spawn },
    ),
    /ownership or prior version changed/,
  );
  await assert.rejects(
    restorePreviousVersion(
      [candidate, previous],
      { ...journal, previous: { ...journal.previous, version: "../other" } },
      env,
      { spawn },
    ),
    /ownership or prior version changed/,
  );
  assert.equal(calls.length, 0);
});

test("a leftover stage counts as its 100% version so later deployments proceed", () => {
  const captured = capturePrevious([staged, previous], marker);
  assert.deepEqual(captured.previous, {
    id: stagedId,
    version: previousVersion,
  });
  const nextCandidate = "33333333-3333-4333-8333-333333333333";
  const nextMarker = marker.replace(":123:", ":124:");
  const nextStage = {
    id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    versions: [
      { version_id: previousVersion, percentage: 100 },
      { version_id: nextCandidate, percentage: 0 },
    ],
    annotations: { "workers/message": `${nextMarker}:stage` },
  };
  const journal = verifyStagedCandidate([nextStage, staged, previous], {
    ...capturePrevious([staged, previous], nextMarker),
    candidateVersion: nextCandidate,
  });
  assert.equal(journal.previous.version, previousVersion);
  for (const versions of [
    [
      { version_id: previousVersion, percentage: 100 },
      { version_id: candidateVersion, percentage: 100 },
    ],
    [
      { version_id: previousVersion, percentage: 50 },
      { version_id: candidateVersion, percentage: 50 },
    ],
    [
      { version_id: previousVersion, percentage: 100 },
      { version_id: "../other", percentage: 0 },
    ],
  ]) {
    assert.throws(
      () => capturePrevious([{ ...staged, versions }], marker),
      /single active Worker version/,
    );
  }
});

test("re-reads deployments until Cloudflare lists the expected one", async () => {
  const reads = [[previous], [previous], [staged, previous]];
  let sleeps = 0;
  const listed = await listSettled(
    {},
    (deployments) => deployments[0].id === stagedId,
    {
      list: async () => reads.shift(),
      sleep: async () => {
        sleeps++;
      },
    },
  );
  assert.equal(listed[0].id, stagedId);
  assert.equal(sleeps, 2);

  let attempts = 0;
  const stale = await listSettled({}, () => false, {
    list: async () => {
      attempts++;
      return [previous];
    },
    sleep: noSleep,
  });
  assert.equal(stale[0].id, priorId);
  assert.equal(attempts, 15);
});

test("recovery rolls back a stage that Cloudflare lists late", async () => {
  const journal = {
    ...capturePrevious([previous], marker),
    candidateVersion,
    stageDeployed: true,
  };
  const reads = [[previous], [staged, previous], [recovered, staged, previous]];
  const calls = [];
  await recoverUnverifiedStage(
    journal,
    { GITHUB_RUN_ID: "123" },
    {
      list: async () => reads.shift(),
      sleep: noSleep,
      readVersion: readable,
      spawn: (...args) => {
        calls.push(args);
        return { status: 0 };
      },
    },
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1][4], `${previousVersion}@100`);
});

test("recovery fails instead of passing when a deployed stage never appears", async () => {
  const journal = {
    ...capturePrevious([previous], marker),
    candidateVersion,
  };
  const options = {
    list: async () => [previous],
    sleep: noSleep,
    spawn: () => assert.fail("must not deploy"),
  };
  await recoverUnverifiedStage(journal, {}, options);
  await assert.rejects(
    recoverUnverifiedStage({ ...journal, stageDeployed: true }, {}, options),
    /does not list the staged candidate/,
  );
});

// Run 44604518080: `versions upload` created the candidate, then
// `wrangler versions deploy` read it by ID about 3s later and got 404 (code
// 100146), so the stage failed and prod stayed on the old version.
test("deploys only after Cloudflare serves every version by ID", async () => {
  const events = [];
  const reads = { [previousVersion]: 0, [candidateVersion]: 0 };
  await deployVersions(
    {},
    { [previousVersion]: 100, [candidateVersion]: 0 },
    `${marker}:stage`,
    {
      readVersion: async (_env, versionId) => {
        reads[versionId]++;
        events.push("read");
        return versionId === previousVersion || reads[versionId] > 2;
      },
      sleep: noSleep,
      spawn: (...args) => {
        events.push(args[1]);
        return { status: 0 };
      },
    },
  );
  assert.equal(events.length, 11);
  assert.ok(events.slice(0, 10).every((event) => event === "read"));
  assert.deepEqual(events[10], [
    "exec",
    "wrangler",
    "versions",
    "deploy",
    `${previousVersion}@100`,
    `${candidateVersion}@0`,
    "--yes",
    "--message",
    `${marker}:stage`,
  ]);
});

test("a version that reads once and then 404s again is not ready", async () => {
  const answers = [true, false, true, true, true];
  let spawned = 0;
  await deployVersions({}, { [candidateVersion]: 100 }, `${marker}:promote`, {
    readVersion: async () => answers.shift(),
    sleep: noSleep,
    spawn: () => {
      assert.equal(answers.length, 0);
      spawned++;
      return { status: 0 };
    },
  });
  assert.equal(spawned, 1);
});

test("never deploys a version Cloudflare does not serve", async () => {
  let clock = 0;
  await assert.rejects(
    deployVersions({}, { [candidateVersion]: 100 }, `${marker}:promote`, {
      readVersion: async () => false,
      sleep: async (ms) => {
        clock += ms;
      },
      now: () => clock,
      spawn: () => assert.fail("must not deploy"),
    }),
    /did not serve the Worker version within 60 seconds/,
  );
  // Gives up at the deadline instead of holding the deploy queue.
  assert.equal(clock, 60_000);
  await assert.rejects(
    deployVersions({}, { "../other": 100 }, "message", {
      readVersion: readable,
      spawn: () => assert.fail("must not deploy"),
    }),
    /Invalid Worker versions/,
  );
});

test("treats 404, 429, and 5xx as not ready and fails fast on auth errors", async (t) => {
  const env = {
    CLOUDFLARE_ACCOUNT_ID: "0123456789abcdef0123456789abcdef",
    CLOUDFLARE_API_TOKEN: "token",
  };
  const responses = [
    new Response(
      JSON.stringify({
        success: false,
        errors: [{ code: 100146, message: "not found" }],
      }),
      { status: 404 },
    ),
    new Response(
      JSON.stringify({ success: true, result: { id: candidateVersion } }),
    ),
    new Response("{}", { status: 503 }),
    new Response("{}", { status: 429 }),
    new Response("{}", { status: 403 }),
  ];
  const urls = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    urls.push(url);
    return responses.shift();
  });
  assert.equal(await isVersionReadable(env, candidateVersion), false);
  assert.equal(await isVersionReadable(env, candidateVersion), true);
  assert.equal(await isVersionReadable(env, candidateVersion), false);
  assert.equal(await isVersionReadable(env, candidateVersion), false);
  await assert.rejects(
    isVersionReadable(env, candidateVersion),
    /version lookup failed/,
  );
  assert.equal(
    urls[0],
    `https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/workers/scripts/sentry-mcp/versions/${candidateVersion}`,
  );
});

test("a network error while reading a version means not ready yet", async (t) => {
  t.mock.method(globalThis, "fetch", async () => {
    throw new TypeError("fetch failed");
  });
  assert.equal(
    await isVersionReadable(
      {
        CLOUDFLARE_ACCOUNT_ID: "0123456789abcdef0123456789abcdef",
        CLOUDFLARE_API_TOKEN: "token",
      },
      candidateVersion,
    ),
    false,
  );
  await assert.rejects(
    isVersionReadable({}, candidateVersion),
    /account ID and API token are required/,
  );
});

test("waits until every probe serves the candidate three rounds in a row", async () => {
  // One stale or unreadable probe among ten restarts the streak.
  const strays = [previousVersion, candidateVersion, undefined];
  const overrides = [];
  let rounds = 0;
  await waitUntilServed(candidateVersion, {
    staged: true,
    readServed: async (override) => {
      const probe = overrides.push(override) - 1;
      return probe % 10 === 9 && rounds < strays.length
        ? strays[rounds]
        : candidateVersion;
    },
    sleep: async () => {
      rounds++;
    },
  });
  assert.equal(rounds, 5);
  assert.deepEqual(overrides, Array(60).fill(candidateVersion));
});

test("fails when the edge keeps serving the previous version", async () => {
  let clock = 0;
  await assert.rejects(
    waitUntilServed(candidateVersion, {
      readServed: async () => previousVersion,
      sleep: async (ms) => {
        clock += ms;
      },
      now: () => clock,
    }),
    /did not serve the candidate version within 3 minutes/,
  );
  assert.equal(clock, 180_000);
});

test("sends the version override only while the candidate is staged", async (t) => {
  const headers = [];
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    headers.push(init.headers["Cloudflare-Workers-Version-Overrides"]);
    return Response.json({ id: candidateVersion });
  });
  await waitUntilServed(candidateVersion, { staged: true, sleep: noSleep });
  await waitUntilServed(candidateVersion, { sleep: noSleep });
  assert.deepEqual(headers, [
    ...Array(30).fill(`sentry-mcp="${candidateVersion}"`),
    ...Array(30).fill(undefined),
  ]);
});
